/**
 * Find every browser (Chrome profile) whose native host is running.
 *
 * Sources, in order:
 * 1. the instance registry written by current native hosts;
 * 2. the configured URL (stdio-config.json), for hosts that predate the
 *    registry and therefore never registered.
 * Every candidate is confirmed over HTTP, so stale or reused ports are skipped.
 */
import { readProfileName } from '../../instances/profile';
import { readInstanceRecords, type InstanceRecord } from '../../instances/registry';

export interface BrowserTarget {
  /** Full instance id (or `port-<n>` for a host without a registry record). */
  id: string;
  /** Short id shown to the agent. */
  shortId: string;
  name: string;
  profileDir?: string;
  port: number;
  url: string;
  legacy: boolean;
  /** Registered by a live host that did not answer the identity probe in time. */
  unconfirmed?: boolean;
}

export interface DiscoveryDeps {
  readRecords: () => InstanceRecord[];
  profileName: (record: InstanceRecord) => string | undefined;
  /** GET a JSON endpoint; resolves null on any network or HTTP error. */
  getJson: (url: string) => Promise<unknown>;
}

const PROBE_TIMEOUT_MS = 1500;

async function getJsonWithTimeout(url: string): Promise<unknown> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

export const DEFAULT_DISCOVERY_DEPS: DiscoveryDeps = {
  readRecords: () => readInstanceRecords(),
  profileName: (record) => (record.profile ? readProfileName(record.profile) : undefined),
  getJson: getJsonWithTimeout,
};

function baseUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

function instanceIdOf(body: unknown): string | undefined {
  const id = (body as { instanceId?: unknown } | null)?.instanceId;
  return typeof id === 'string' ? id : undefined;
}

/** Where a host's HTTP routes live: its MCP URL without the trailing `/mcp`. */
function hostBase(url: URL): string {
  return url.origin + url.pathname.replace(/\/mcp\/?$/, '').replace(/\/$/, '');
}

/** Instance id of the host serving `mcpUrl`, or null when none answers. */
export async function instanceIdAt(
  mcpUrl: string,
  deps: Pick<DiscoveryDeps, 'getJson'> = DEFAULT_DISCOVERY_DEPS,
): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(mcpUrl);
  } catch {
    return null;
  }
  return instanceIdOf(await deps.getJson(`${hostBase(url)}/instance`)) ?? null;
}

function fromRecord(record: InstanceRecord, name: string | undefined): BrowserTarget {
  const shortId = record.instanceId.slice(0, 8);
  return {
    id: record.instanceId,
    shortId,
    name: name ?? `Chrome ${shortId}`,
    profileDir: record.profile?.profileDir,
    port: record.port,
    url: `${baseUrl(record.port)}/mcp`,
    legacy: false,
  };
}

async function confirmRecords(deps: DiscoveryDeps): Promise<BrowserTarget[]> {
  const records = deps.readRecords();
  const probes = await Promise.all(records.map((r) => deps.getJson(`${baseUrl(r.port)}/instance`)));
  return records.flatMap((record, i) => {
    const id = instanceIdOf(probes[i]);
    if (id && id !== record.instanceId) return []; // another host has this port now
    const target = fromRecord(record, deps.profileName(record));
    // A busy host stays listed, so a call without "browser" cannot fall through to another one.
    return [id ? target : { ...target, unconfirmed: true }];
  });
}

/** Liveness at the host's base path, else at the origin, where some proxies keep /ping. */
async function answersPing(url: URL, base: string, deps: DiscoveryDeps): Promise<boolean> {
  if (await deps.getJson(`${base}/ping`)) return true;
  return base !== url.origin && Boolean(await deps.getJson(`${url.origin}/ping`));
}

/** A host listening on the configured URL that did not register itself. */
async function probeConfiguredUrl(
  configuredUrl: string,
  known: BrowserTarget[],
  deps: DiscoveryDeps,
): Promise<BrowserTarget | null> {
  let url: URL;
  try {
    url = new URL(configuredUrl);
  } catch {
    return null;
  }
  // Known hosts are matched by id: a port number alone may belong to another machine.
  const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
  const base = hostBase(url);
  const id = instanceIdOf(await deps.getJson(`${base}/instance`));
  if (id && known.some((t) => t.id === id)) return null;
  // Identity is read only under the MCP path; the origin may serve another host.
  if (!id && !(await answersPing(url, base, deps))) return null;
  const legacyId = id ?? `port-${port}`;
  return {
    id: legacyId,
    shortId: id ? id.slice(0, 8) : legacyId,
    name: `Chrome (port ${port})`,
    port,
    url: url.toString(),
    legacy: !id,
  };
}

export async function discoverBrowsers(
  configuredUrl: string | undefined,
  deps: DiscoveryDeps = DEFAULT_DISCOVERY_DEPS,
): Promise<BrowserTarget[]> {
  const targets = await confirmRecords(deps);
  if (configuredUrl) {
    const extra = await probeConfiguredUrl(configuredUrl, targets, deps);
    if (extra) targets.push(extra);
  }
  return targets;
}
