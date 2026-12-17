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

const pointOnly = (args: CoordinateArgs) =>
  Boolean(args.coordinates) && !args.ref && !args.selector;
const pointWithoutRef = (args: CoordinateArgs) => Boolean(args.coordinates) && !args.ref;

const READS_COORDINATES: Record<string, (args: CoordinateArgs) => boolean> = {
  left_click: pointOnly,
  right_click: pointOnly,
  double_click: pointOnly,
  triple_click: pointOnly,
  hover: pointOnly,
  scroll: pointWithoutRef,
  type: pointWithoutRef,
  left_click_drag: (args) =>
    pointWithoutRef(args) || (Boolean(args.startCoordinates) && !args.startRef),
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

function viewportChangedError(action: string, before: Viewport, now: Viewport): ToolResult {
  return createErrorResponse(
    `The visible page area changed since the last screenshot (from ${before.width}x${before.height} to ${now.width}x${now.height}), ` +
      `so its coordinates may now point at something else. ${action} was not performed. ` +
      'Take a new screenshot and use coordinates from it, or use ref/selector.',
  );
}

/**
 * Run a coordinate action only while the page has the size it had on the screenshot.
 *
 * The debugger is attached first and stays attached during the action: Chrome's debugger bar
 * was on screen when the screenshot was taken, so this brings the page back to the same size
 * and keeps the bar from appearing or leaving half-way.
 */
export async function withScreenshotViewport(
  tabId: number,
  args: CoordinateArgs,
  run: () => Promise<ToolResult>,
): Promise<ToolResult> {
  const context = screenshotContextManager.getContext(tabId);
  if (!context?.viewportMeasured || !usesScreenshotCoordinates(args)) return run();

  const expected = { width: context.viewportWidth, height: context.viewportHeight };
  const attached = await cdpSessionManager.attach(tabId, OWNER).then(
    () => true,
    () => false,
  );
  try {
    const now = attached ? await settleViewport(tabId) : await readViewportFromPage(tabId);
    if (now && !sameViewport(expected, now))
      return viewportChangedError(args.action, expected, now);
    return await run();
  } finally {
    if (attached) await cdpSessionManager.detach(tabId, OWNER);
  }
}
