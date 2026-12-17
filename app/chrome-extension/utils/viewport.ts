import { cdpSessionManager } from './cdp-session-manager';

/** Size of the visible page area in CSS pixels, scrollbars included (`innerWidth`/`innerHeight`). */
export interface Viewport {
  width: number;
  height: number;
  devicePixelRatio?: number;
}

/** Pages shrink about 130 ms after Chrome is asked to show the debugger bar; leave a reserve. */
const INFOBAR_SETTLE_MS = 500;
const POLL_MS = 50;
const SETTLE_TIMEOUT_MS = 1_500;
/** A page blocked by a dialog never answers. */
const READ_TIMEOUT_MS = 1_000;
const WORLD_NAME = 'chrome-mcp-viewport';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function sameViewport(a: Viewport, b: Viewport): boolean {
  return Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
}

function toViewport(width: unknown, height: unknown, dpr?: unknown): Viewport | null {
  if (typeof width !== 'number' || typeof height !== 'number') return null;
  if (!(width > 0) || !(height > 0)) return null;
  return {
    width: Math.round(width),
    height: Math.round(height),
    devicePixelRatio: typeof dpr === 'number' && dpr > 0 ? dpr : undefined,
  };
}

/**
 * Reads the size in a world of its own. A page may define `innerHeight` itself, for example
 * `var innerHeight = window.innerHeight`, and that copy does not follow a resize.
 */
async function evaluateViewport(tabId: number): Promise<Viewport | null> {
  const { frameTree } = await cdpSessionManager.sendCommand<{
    frameTree: { frame: { id: string } };
  }>(tabId, 'Page.getFrameTree');
  // Chrome returns the same world for the same name until the page navigates
  const { executionContextId } = await cdpSessionManager.sendCommand<{
    executionContextId: number;
  }>(tabId, 'Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: WORLD_NAME });
  const answer = await cdpSessionManager.sendCommand<{ result?: { value?: unknown[] } }>(
    tabId,
    'Runtime.evaluate',
    {
      expression: '[innerWidth, innerHeight, devicePixelRatio]',
      contextId: executionContextId,
      returnByValue: true,
    },
  );
  const value = answer?.result?.value;
  return Array.isArray(value) ? toViewport(value[0], value[1], value[2]) : null;
}

async function layoutViewport(tabId: number): Promise<Viewport | null> {
  type Box = { clientWidth?: number; clientHeight?: number };
  const metrics = await cdpSessionManager.sendCommand<{
    cssLayoutViewport?: Box;
    layoutViewport?: Box;
  }>(tabId, 'Page.getLayoutMetrics', {});
  const box = metrics?.cssLayoutViewport ?? metrics?.layoutViewport;
  return toViewport(box?.clientWidth, box?.clientHeight);
}

/** Read the viewport through the debugger. `null` when the page does not answer. */
export async function readViewport(tabId: number): Promise<Viewport | null> {
  const read = async () =>
    (await evaluateViewport(tabId).catch(() => null)) ?? (await layoutViewport(tabId));
  const timeout = sleep(READ_TIMEOUT_MS).then(() => null);
  return Promise.race([read().catch(() => null), timeout]);
}

/** Read the viewport without a debugger, for tabs that cannot be attached. */
export async function readViewportFromPage(tabId: number): Promise<Viewport | null> {
  const read = chrome.scripting
    .executeScript({
      target: { tabId },
      func: () => [window.innerWidth, window.innerHeight, window.devicePixelRatio],
    })
    .then(([frame]) => toViewport(frame?.result?.[0], frame?.result?.[1], frame?.result?.[2]));
  const timeout = sleep(READ_TIMEOUT_MS).then(() => null);
  return Promise.race([read.catch(() => null), timeout]);
}

/**
 * Wait until the viewport of an attached tab stops changing and return its size.
 * `attach()` resolves before the debugger bar appears, so right after it the page still has
 * its old size. `null` when the page does not answer or never stops changing.
 */
export async function settleViewport(tabId: number): Promise<Viewport | null> {
  const startedAt = Date.now();
  const infobarDeadline = cdpSessionManager.infobarRequestedAt + INFOBAR_SETTLE_MS;
  let current = await readViewport(tabId);
  let changed = false;
  while (current && Date.now() - startedAt < SETTLE_TIMEOUT_MS) {
    await sleep(POLL_MS);
    const next = await readViewport(tabId);
    if (!next) return null;
    const steady = sameViewport(current, next);
    current = next;
    if (!steady) changed = true;
    else if (changed || Date.now() >= infobarDeadline) return current;
  }
  return null;
}
