import { createErrorResponse, type ToolResult } from '@/common/tool-handler';
import { cdpSessionManager } from '@/utils/cdp-session-manager';
import { screenshotContextManager } from '@/utils/screenshot-context';
import {
  readViewportFromPage,
  sameViewport,
  settleViewport,
  type Viewport,
} from '@/utils/viewport';

const OWNER = 'coordinate-guard';

interface CoordinateArgs {
  action: string;
  ref?: string;
  startRef?: string;
  selector?: string;
  coordinates?: unknown;
  startCoordinates?: unknown;
  region?: unknown;
}

/** Coordinates are used even next to a ref: the action falls back to them when the ref is stale. */
const anyPoint = (args: CoordinateArgs) => Boolean(args.coordinates || args.startCoordinates);
const pointOnly = (args: CoordinateArgs) =>
  Boolean(args.coordinates) && !args.ref && !args.selector;
const pointWithoutRef = (args: CoordinateArgs) => Boolean(args.coordinates) && !args.ref;

const READS_COORDINATES: Record<string, (args: CoordinateArgs) => boolean> = {
  left_click: pointOnly,
  right_click: pointOnly,
  double_click: anyPoint,
  triple_click: anyPoint,
  hover: pointOnly,
  scroll: anyPoint,
  type: pointWithoutRef,
  left_click_drag: anyPoint,
  zoom: (args) => Boolean(args.region),
};

/** Whether the action will hit a point the caller read off a screenshot. */
export function usesScreenshotCoordinates(args: CoordinateArgs): boolean {
  return READS_COORDINATES[args.action]?.(args) ?? false;
}

function hostnameOf(url: string | undefined): string {
  try {
    return new URL(url || '').hostname;
  } catch {
    return '';
  }
}

/** Error when the tab shows another site than on the last screenshot, otherwise `null`. */
export function domainChangedError(
  tab: chrome.tabs.Tab,
  action: string,
  advice = 'Capture a new screenshot or use ref/selector.',
): ToolResult | null {
  const before = screenshotContextManager.getContext(tab.id!)?.hostname;
  const now = hostnameOf(tab.url);
  if (!before || before === now) return null;
  return createErrorResponse(
    `Security check failed: Domain changed since last screenshot (from ${before} to ${now}) during ${action}. ${advice}`,
  );
}

function refuse(action: string, reason: string): ToolResult {
  return createErrorResponse(
    `${reason} ${action} was not performed. Take a new screenshot without width/height and use ` +
      'coordinates from it, or use ref/selector without coordinates.',
  );
}

const viewportChanged = (before: Viewport, now: Viewport) =>
  `The visible page area changed since the last screenshot (from ${before.width}x${before.height} to ${now.width}x${now.height}), ` +
  'so its coordinates may now point at something else.';
const SIZE_UNKNOWN =
  'The page did not report a steady size while the last screenshot was taken, so its coordinates cannot be placed on the page.';
const PAGE_SILENT =
  'The page does not report a steady size now (it is being resized, a dialog is open, or debugging was cancelled), so the screenshot coordinates cannot be checked.';
const SCREENSHOT_REPLACED =
  'The screenshot of this tab was replaced or expired while the action was being prepared, so the coordinates may belong to another image.';

/**
 * Run a coordinate action only while the page has the size it had on the screenshot. When
 * that cannot be checked the action is refused: a click in a wrong place looks like success.
 *
 * The debugger is attached first and stays attached during the action: Chrome's debugger bar
 * was on screen when the screenshot was taken, so this brings the page back to the same size
 * and keeps the bar from appearing or leaving half-way.
 */
export async function withScreenshotViewport(
  tab: chrome.tabs.Tab,
  args: CoordinateArgs,
  run: (tab: chrome.tabs.Tab) => Promise<ToolResult>,
): Promise<ToolResult> {
  const tabId = tab.id!;
  const context = screenshotContextManager.getContext(tabId);
  if (!context || !usesScreenshotCoordinates(args)) return run(tab);
  if (!context.viewportMeasured) return refuse(args.action, SIZE_UNKNOWN);

  const expected = { width: context.viewportWidth, height: context.viewportHeight };
  const attached = await cdpSessionManager.attach(tabId, OWNER).then(
    () => true,
    () => false,
  );
  try {
    const now = attached ? await settleViewport(tabId) : await readViewportFromPage(tabId);
    if (!now) return refuse(args.action, PAGE_SILENT);
    if (!sameViewport(expected, now)) return refuse(args.action, viewportChanged(expected, now));
    // The tab may have navigated or closed since the caller looked it up
    const current = await chrome.tabs.get(tabId).catch(() => null);
    if (!current)
      return createErrorResponse(`Tab ${tabId} was closed. ${args.action} was not performed.`);
    // Last check before the action reads the same context to scale the coordinates
    if (screenshotContextManager.getContext(tabId) !== context)
      return refuse(args.action, SCREENSHOT_REPLACED);
    return await run(current);
  } finally {
    if (attached) await cdpSessionManager.detach(tabId, OWNER);
  }
}
