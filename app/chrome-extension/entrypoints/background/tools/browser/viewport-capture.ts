import { cdpSessionManager } from '@/utils/cdp-session-manager';
import {
  readViewport,
  readViewportFromPage,
  sameViewport,
  settleViewport,
  type Viewport,
} from '@/utils/viewport';

const MAX_ATTEMPTS = 3;
const EMULATION_RELAYOUT_MS = 150;
const OWNER = 'screenshot';

export interface ViewportCapture {
  dataUrl: string;
  /**
   * Size the page had while the image was taken. `null` when the page did not report it or
   * was being resized: coordinates from this image cannot be placed on the page.
   */
  viewport: Viewport | null;
}

async function capturePng(tabId: number): Promise<string> {
  const shot = await cdpSessionManager.sendCommand<{ data?: unknown }>(
    tabId,
    'Page.captureScreenshot',
    { format: 'png' },
  );
  if (typeof shot?.data !== 'string' || !shot.data) {
    throw new Error('CDP Page.captureScreenshot returned empty data');
  }
  return `data:image/png;base64,${shot.data}`;
}

/** Take the image and the viewport size of the same moment; retry if the page was resized meanwhile. */
async function captureSteady(tabId: number): Promise<ViewportCapture> {
  for (let attempt = 1; ; attempt += 1) {
    const before = await settleViewport(tabId);
    const dataUrl = await capturePng(tabId);
    const after = before && (await readViewport(tabId));
    if (!before || !after) return { dataUrl, viewport: null };
    if (sameViewport(before, after)) return { dataUrl, viewport: before };
    // Never resting, for example while the user drags the window border
    if (attempt >= MAX_ATTEMPTS) return { dataUrl, viewport: null };
  }
}

async function withEmulatedSize<T>(
  tabId: number,
  size: { width?: number; height?: number },
  fn: () => Promise<T>,
): Promise<T> {
  if (!size.width && !size.height) return fn();
  await cdpSessionManager.sendAs(OWNER, tabId, 'Emulation.setDeviceMetricsOverride', {
    width: Math.round(size.width || size.height! * (16 / 9)),
    height: Math.round(size.height || size.width! * (9 / 16)),
    deviceScaleFactor: 0,
    mobile: false,
  });
  try {
    // Allow the page to re-layout at the new viewport size
    await new Promise((resolve) => setTimeout(resolve, EMULATION_RELAYOUT_MS));
    return await fn();
  } finally {
    await cdpSessionManager
      .sendAs(OWNER, tabId, 'Emulation.clearDeviceMetricsOverride', {})
      // The page would keep this size for as long as the tab stays attached
      .catch(() => cdpSessionManager.closeWhenFree(tabId));
  }
}

const lastCapture = new Map<number, Promise<unknown>>();

/**
 * One capture of a tab at a time. A capture may give the page another size: an overlapping one
 * would be taken at that size, and Chrome could put the size back after it was cleared.
 */
async function inTurn<T>(tabId: number, capture: () => Promise<T>): Promise<T> {
  const turn = (lastCapture.get(tabId) ?? Promise.resolve()).then(capture, capture);
  lastCapture.set(tabId, turn);
  try {
    return await turn;
  } finally {
    if (lastCapture.get(tabId) === turn) lastCapture.delete(tabId);
  }
}

/** Screenshot of the visible page area through the debugger. Works for unfocused windows. */
export async function captureViewport(
  tabId: number,
  size: { width?: number; height?: number } = {},
): Promise<ViewportCapture> {
  return inTurn(tabId, () =>
    cdpSessionManager.withSession(tabId, OWNER, () =>
      withEmulatedSize(tabId, size, () => captureSteady(tabId)),
    ),
  );
}

async function windowShowing(tabId: number): Promise<number> {
  const tab = await chrome.tabs.get(tabId);
  if (tab.active) return tab.windowId;
  throw new Error(
    `Tab ${tabId} is in the background, and this kind of screenshot shows only the tab in front. ` +
      'Switch to the tab, then take the screenshot again.',
  );
}

/**
 * Screenshot without the debugger. Chrome photographs whichever tab its window shows, so a
 * background tab is an error: the image would be of another page.
 */
export async function captureVisiblePage(tabId: number): Promise<ViewportCapture> {
  const windowId = await windowShowing(tabId);
  const before = await readViewportFromPage(tabId);
  const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
  const after = await readViewportFromPage(tabId);
  if ((await windowShowing(tabId)) !== windowId)
    throw new Error(`Tab ${tabId} moved to another window. Take the screenshot again.`);
  const steady = before && after && sameViewport(before, after);
  return { dataUrl, viewport: steady ? before : null };
}
