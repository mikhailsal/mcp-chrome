/**
 * Route MCP tool calls to one of several connected browsers.
 *
 * Rules, per call:
 * - an explicit `browser` argument wins;
 * - otherwise the browser chosen with select_browser in this session;
 * - otherwise the only connected browser;
 * - with several browsers and no choice, the call fails with the list, so a
 *   tool never runs in a profile the agent did not mean.
 */
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { ErrorCode, McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { BrowserTarget } from './discovery';

export class RoutingError extends Error {}

export interface RouterDeps {
  discover: () => Promise<BrowserTarget[]>;
  /** Open an MCP client session to a native host within `timeoutMs`. */
  connect: (url: string, timeoutMs: number) => Promise<Client>;
  /**
   * Instance id of the host answering at `url`, or null. Checked before and
   * after each new session opens, because another profile's host may have
   * taken the port.
   */
  instanceIdAt?: (url: string) => Promise<string | null>;
  now?: () => number;
}

const CACHE_MS = 2000;

/** `promise`, or a timeout error once `ms` pass; the caller stops waiting, the work goes on. */
function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new McpError(ErrorCode.RequestTimeout, 'Request timed out')),
      ms,
    );
  });
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer));
}

export function describeTargets(targets: BrowserTarget[]): string {
  return targets
    .map(
      (t) =>
        `[${t.shortId}] ${t.name}${t.profileDir ? ` (${t.profileDir})` : ''}, port ${t.port}${t.unconfirmed ? ', not responding' : ''}`,
    )
    .join('; ');
}

/** Find the browser a selector refers to: id, id prefix, name or profile dir. */
export function matchTarget(selector: string, targets: BrowserTarget[]): BrowserTarget {
  const s = selector.trim().toLowerCase();
  const exact = targets.find((t) => t.id.toLowerCase() === s);
  if (exact) return exact;
  // One browser's folder may be another's name: a match on any field counts.
  const matches = targets.filter(
    (t) =>
      t.shortId.toLowerCase() === s ||
      t.name.toLowerCase() === s ||
      (t.profileDir ?? '').toLowerCase() === s ||
      (s.length >= 4 && t.id.toLowerCase().startsWith(s)),
  );
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new RoutingError(
      `"${selector}" matches several browsers: ${describeTargets(matches)}. Use the full id: ${matches.map((t) => t.id).join(', ')}.`,
    );
  }
  const connected = targets.length ? describeTargets(targets) : 'none';
  throw new RoutingError(`No connected browser matches "${selector}". Connected: ${connected}.`);
}

export const NO_BROWSER_MESSAGE =
  'No browser is connected to the Chrome MCP bridge. Open Chrome with the Chrome MCP extension and check that it shows Connected in its popup.';

export class BrowserRouter {
  private selectedId: string | null = null;
  private cache: { at: number; targets: BrowserTarget[] } | null = null;
  private connections = new Map<string, { url: string; client: Client }>();
  /** Sessions being opened, so concurrent first calls share one. */
  private opening = new Map<string, Promise<Client>>();

  constructor(private readonly deps: RouterDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  async targets(fresh = false): Promise<BrowserTarget[]> {
    if (!fresh && this.cache && this.now() - this.cache.at < CACHE_MS) return this.cache.targets;
    const targets = await this.deps.discover();
    this.cache = { at: this.now(), targets };
    return targets;
  }

  selectedTargetId(): string | null {
    return this.selectedId;
  }

  async select(selector: string): Promise<BrowserTarget> {
    const target = matchTarget(selector, await this.targets(true));
    this.selectedId = target.id;
    return target;
  }

  /** Decide which browser a call goes to (see the rules at the top). */
  async resolve(selector?: string): Promise<BrowserTarget> {
    if (selector) return matchTarget(selector, await this.targets(true));
    if (this.selectedId) {
      const targets = await this.targets();
      const fresh = targets.find((t) => t.id === this.selectedId)
        ? targets
        : await this.targets(true);
      const selected = fresh.find((t) => t.id === this.selectedId);
      if (selected) return selected;
      const connected = fresh.length ? describeTargets(fresh) : 'none';
      throw new RoutingError(
        `The selected browser is no longer connected. Connected: ${connected}. Call select_browser again.`,
      );
    }
    // Fresh: a browser that connected a moment ago makes this call ambiguous.
    const current = await this.targets(true);
    if (current.length === 1) return current[0];
    if (current.length === 0) throw new RoutingError(NO_BROWSER_MESSAGE);
    throw new RoutingError(
      `Several browsers are connected: ${describeTargets(current)}. Call select_browser once for this session, or pass "browser" with the id or name. list_browsers shows their tabs.`,
    );
  }

  async callTool(
    target: BrowserTarget,
    name: string,
    args: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<CallToolResult> {
    // One deadline covers the ping, a reconnect and the call itself.
    const deadline = this.now() + timeoutMs;
    const left = () => Math.max(1, deadline - this.now());
    try {
      const client = await this.clientFor(target, left);
      // A call whose time ran out while connecting must not run late.
      if (this.now() >= deadline) throw new McpError(ErrorCode.RequestTimeout, 'Request timed out');
      return (await client.callTool({ name, arguments: args }, undefined, {
        timeout: left(),
      })) as CallToolResult;
    } catch (error) {
      if (error instanceof RoutingError) throw error;
      // The browser may have gone away: tell the agent so, rather than a socket error.
      const fresh = await this.targets(true).catch(() => null);
      if (fresh && !fresh.some((t) => t.id === target.id)) {
        const connected = fresh.length ? describeTargets(fresh) : 'none';
        const again = target.id === this.selectedId ? ' Call select_browser again.' : '';
        throw new RoutingError(
          `The browser [${target.shortId}] ${target.name} is no longer connected. Connected: ${connected}.${again}`,
        );
      }
      throw error;
    }
  }

  private async clientFor(target: BrowserTarget, left: () => number): Promise<Client> {
    const existing = this.connections.get(target.id);
    if (existing && existing.url === target.url) {
      try {
        await existing.client.ping({ timeout: left() });
        return existing.client;
      } catch {
        // reconnect below
      }
    }
    let opening = this.opening.get(target.id);
    if (!opening) {
      opening = this.open(target, left).finally(() => this.opening.delete(target.id));
      this.opening.set(target.id, opening);
    }
    // A caller that joined another call's attempt still keeps its own deadline.
    return withDeadline(opening, left());
  }

  private async open(target: BrowserTarget, left: () => number): Promise<Client> {
    await this.drop(target.id);
    await this.checkIdentity(target);
    const client = await this.deps.connect(target.url, left());
    try {
      // Again: the port may have changed hands while the session opened.
      await this.checkIdentity(target);
    } catch (error) {
      await client.close().catch(() => {});
      throw error;
    }
    this.connections.set(target.id, { url: target.url, client });
    return client;
  }

  private async checkIdentity(target: BrowserTarget): Promise<void> {
    if (target.legacy || !this.deps.instanceIdAt) return;
    const id = await this.deps.instanceIdAt(target.url);
    if (id !== target.id) throw new Error(`no browser [${target.shortId}] at ${target.url}`);
  }

  /** Close every open client session. */
  async close(): Promise<void> {
    await Promise.all([...this.connections.keys()].map((id) => this.drop(id)));
  }

  private async drop(id: string): Promise<void> {
    const existing = this.connections.get(id);
    this.connections.delete(id);
    try {
      await existing?.client.close();
    } catch {
      // ignore
    }
  }
}
