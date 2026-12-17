import { cdpSessionManager } from '@/utils/cdp-session-manager';
import { readViewport, sameViewport, settleViewport, type Viewport } from '@/utils/viewport';

const MAX_ATTEMPTS = 3;
const EMULATION_RELAYOUT_MS = 150;

export interface ViewportCapture {
  dataUrl: string;
  /** Size the page had while the image was taken; `null` when the page did not report it. */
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
    if (!before || !after || sameViewport(before, after)) return { dataUrl, viewport: before };
    // Never resting (for example the user drags the window border): the click guard
    // compares sizes again before it trusts coordinates from this image.
    if (attempt >= MAX_ATTEMPTS) return { dataUrl, viewport: before };
  }
}

async function withEmulatedSize<T>(
  tabId: number,
  size: { width?: number; height?: number },
  fn: () => Promise<T>,
): Promise<T> {
  if (!size.width && !size.height) return fn();
  await cdpSessionManager.sendCommand(tabId, 'Emulation.setDeviceMetricsOverride', {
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
      .sendCommand(tabId, 'Emulation.clearDeviceMetricsOverride', {})
      .catch(() => {});
  }
}

/** Screenshot of the visible page area through the debugger. Works for unfocused windows. */
export async function captureViewport(
  tabId: number,
  size: { width?: number; height?: number } = {},
): Promise<ViewportCapture> {
  return cdpSessionManager.withSession(tabId, 'screenshot', () =>
    withEmulatedSize(tabId, size, () => captureSteady(tabId)),
  );
}
