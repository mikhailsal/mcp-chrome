import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolResult } from '@/common/tool-handler';
import { BAR_HEIGHT, FakeDebuggerBrowser, FULL_HEIGHT, run, WIDTH } from './fake-debugger-browser';

const TAB = 7;
const tab = { id: TAB, url: 'https://example.com/' } as chrome.tabs.Tab;
const WITH_BAR = FULL_HEIGHT - BAR_HEIGHT;
const done: ToolResult = { content: [{ type: 'text', text: 'done' }], isError: false };

/** Fresh module instances on top of a fresh browser model. */
async function load(browser: FakeDebuggerBrowser) {
  vi.resetModules();
  browser.install();
  const { cdpSessionManager, DEBUGGER_LINGER_MS } = await import('@/utils/cdp-session-manager');
  const { captureViewport } =
    await import('@/entrypoints/background/tools/browser/viewport-capture');
  const guard = await import('@/entrypoints/background/tools/browser/coordinate-guard');
  const { screenshotContextManager } = await import('@/utils/screenshot-context');
  return {
    cdpSessionManager,
    DEBUGGER_LINGER_MS,
    captureViewport,
    ...guard,
    screenshotContextManager,
  };
}

let browser: FakeDebuggerBrowser;
let m: Awaited<ReturnType<typeof load>>;

const click = { action: 'left_click', coordinates: { x: 1, y: 2 } };

function rememberScreenshot(height: number): void {
  m.screenshotContextManager.setContext(TAB, {
    screenshotWidth: 1200,
    screenshotHeight: 517,
    viewportWidth: WIDTH,
    viewportHeight: height,
    viewportMeasured: true,
    hostname: 'example.com',
  });
}

beforeEach(async () => {
  vi.useFakeTimers();
  browser = new FakeDebuggerBrowser();
  m = await load(browser);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('screenshot and the debugger bar', () => {
  it('waits for the bar and reports the size the image was taken at', async () => {
    const shot = await run(m.captureViewport(TAB));

    expect(browser.capturedHeights).toEqual([WITH_BAR]);
    expect(shot.viewport).toMatchObject({ width: WIDTH, height: WITH_BAR });
  });

  it('takes the image again when the page was resized while it was taken', async () => {
    browser.onCapture = () => {
      browser.onCapture = null;
      browser.resizeTo(600);
    };

    const shot = await run(m.captureViewport(TAB));

    expect(browser.capturedHeights).toEqual([WITH_BAR, 600]);
    expect(shot.viewport?.height).toBe(600);
  });

  it('works when Chrome never shows the bar', async () => {
    browser.barEnabled = false;

    const shot = await run(m.captureViewport(TAB));

    expect(shot.viewport?.height).toBe(FULL_HEIGHT);
  });
});

describe('debugger session', () => {
  it('keeps the page still between calls and lets the bar go after the pause', async () => {
    await run(m.captureViewport(TAB));
    await vi.advanceTimersByTimeAsync(m.DEBUGGER_LINGER_MS - 5_000);
    await run(m.captureViewport(TAB));
    expect(browser.resizes).toBe(1);

    await vi.advanceTimersByTimeAsync(m.DEBUGGER_LINGER_MS - 1_000);
    expect(browser.attached.has(TAB)).toBe(true);
    await vi.advanceTimersByTimeAsync(7_000);
    expect(browser.attached.has(TAB)).toBe(false);
    expect(browser.height).toBe(FULL_HEIGHT);
  });

  it('detaches at once on request', async () => {
    await m.cdpSessionManager.attach(TAB, 'computer');
    await m.cdpSessionManager.detach(TAB, 'computer', { immediate: true });

    expect(browser.attached.has(TAB)).toBe(false);
  });

  it('does not lose a session that starts while the old one is closing', async () => {
    await m.cdpSessionManager.attach(TAB, 'a');
    const closing = m.cdpSessionManager.detach(TAB, 'a', { immediate: true });
    const opening = m.cdpSessionManager.attach(TAB, 'b');
    await Promise.all([closing, opening]);

    await expect(m.cdpSessionManager.sendCommand(TAB, 'Page.enable')).resolves.toEqual({});
    expect(browser.attached.has(TAB)).toBe(true);
  });

  it('attaches only once for two callers at the same time', async () => {
    await Promise.all([m.cdpSessionManager.attach(TAB, 'a'), m.cdpSessionManager.attach(TAB, 'b')]);

    expect(chrome.debugger.attach).toHaveBeenCalledTimes(1);
  });

  it('attaches anew after the user cancelled debugging, and waits for the new bar', async () => {
    await run(m.captureViewport(TAB));
    browser.cancel();

    const shot = await run(m.captureViewport(TAB));

    expect(shot.viewport?.height).toBe(WITH_BAR);
    expect(chrome.debugger.attach).toHaveBeenCalledTimes(2);
  });

  it('waits for the bar again after another tab brought it up a moment ago', async () => {
    await m.cdpSessionManager.attach(99, 'other-session');

    const shot = await run(m.captureViewport(TAB));

    expect(shot.viewport?.height).toBe(WITH_BAR);
  });
});

describe('action by screenshot coordinates', () => {
  it('brings the bar back first when it left after the screenshot', async () => {
    rememberScreenshot(WITH_BAR);
    const heights: number[] = [];

    const result = await run(
      m.withScreenshotViewport(tab, click, async () => {
        heights.push(browser.height);
        return done;
      }),
    );

    expect(result).toBe(done);
    expect(heights).toEqual([WITH_BAR]);
  });

  it('refuses to act when the page has another size than on the screenshot', async () => {
    rememberScreenshot(FULL_HEIGHT);
    const action = vi.fn().mockResolvedValue(done);

    const result = await run(m.withScreenshotViewport(tab, click, action));

    expect(action).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain(
      `from ${WIDTH}x${FULL_HEIGHT} to ${WIDTH}x${WITH_BAR}`,
    );
  });

  it('compares sizes without a debugger when the tab cannot be attached', async () => {
    browser.attachError = new Error('busy');
    rememberScreenshot(FULL_HEIGHT);
    expect(await run(m.withScreenshotViewport(tab, click, async () => done))).toBe(done);

    rememberScreenshot(WITH_BAR);
    const result = await run(m.withScreenshotViewport(tab, click, async () => done));
    expect(result.isError).toBe(true);
  });
});

describe('actions the viewport check leaves alone', () => {
  it.each([
    ['ref wins over coordinates', { ...click, ref: 'ref_1' }],
    ['no coordinates', { action: 'key' }],
    ['page size, not a point', { action: 'resize_page', coordinates: { x: 800, y: 600 } }],
  ])('does not interfere: %s', async (_name, args) => {
    rememberScreenshot(FULL_HEIGHT);

    expect(await run(m.withScreenshotViewport(tab, args, async () => done))).toBe(done);
    expect(chrome.debugger.attach).not.toHaveBeenCalled();
  });

  it('reports a changed domain', () => {
    rememberScreenshot(FULL_HEIGHT);
    const tabAt = (url: string) => ({ id: TAB, url }) as chrome.tabs.Tab;

    expect(m.domainChangedError(tabAt('https://example.com/a'), 'scroll')).toBeNull();
    const error = m.domainChangedError(tabAt('https://evil.test/'), 'scroll');
    expect((error?.content[0] as { text: string }).text).toContain(
      'Domain changed since last screenshot (from example.com to evil.test) during scroll.',
    );
  });
});

// Value: protects=which actions read a screenshot point (drag start, zoom, scroll, type) get the size check
// Value: fails_when=a READS_COORDINATES row is dropped, or a ref hides coordinates the action falls back to
// Value: why_new=existing tests cover only left_click, ref and resize_page; seam=none; no_claim=none beyond protects
describe('which actions use screenshot coordinates', () => {
  it.each([
    [{ action: 'left_click_drag', startCoordinates: { x: 1, y: 1 } }, true],
    [{ action: 'left_click_drag', startCoordinates: { x: 1, y: 1 }, startRef: 'r' }, true],
    [{ action: 'left_click_drag', startRef: 'a', ref: 'b' }, false],
    [{ action: 'double_click', coordinates: { x: 1, y: 1 }, ref: 'r' }, true],
    [{ action: 'left_click', coordinates: { x: 1, y: 1 }, ref: 'r' }, false],
    [{ action: 'zoom', region: { x0: 0, y0: 0, x1: 5, y1: 5 } }, true],
    [{ action: 'scroll', coordinates: { x: 1, y: 1 } }, true],
    [{ action: 'scroll', coordinates: { x: 1, y: 1 }, ref: 'r' }, true],
    [{ action: 'hover', coordinates: { x: 1, y: 1 }, selector: '#a' }, false],
    [{ action: 'screenshot' }, false],
  ])('%j -> %s', (args, expected) => {
    expect(m.usesScreenshotCoordinates(args)).toBe(expected);
  });
});

// Value: protects=the page keeps the debugger bar while one of several owners still uses the tab
// Value: fails_when=an immediate detach by one owner closes the session under the other one
// Value: why_new=existing tests never release one owner of two; seam=none; no_claim=none beyond protects
describe('debugger session owners', () => {
  it('stays attached until the last owner has left and the pause is over', async () => {
    await m.cdpSessionManager.attach(TAB, 'a');
    await m.cdpSessionManager.attach(TAB, 'b');
    await m.cdpSessionManager.detach(TAB, 'a', { immediate: true });

    await vi.advanceTimersByTimeAsync(m.DEBUGGER_LINGER_MS + 1_000);
    expect(browser.attached.has(TAB)).toBe(true);

    await m.cdpSessionManager.detach(TAB, 'b');
    await vi.advanceTimersByTimeAsync(m.DEBUGGER_LINGER_MS + 1_000);
    expect(browser.attached.has(TAB)).toBe(false);
  });
});

// Value: protects=a page that never stays still yields an image, but no size to place clicks with
// Value: fails_when=the retry loop becomes unbounded or throws after the last attempt
// Value: why_new=existing retry test resizes once only; seam=none; no_claim=none beyond protects
describe('screenshot of a page that keeps resizing', () => {
  it('gives up after three attempts and reports no size', async () => {
    let height = 600;
    browser.onCapture = () => browser.resizeTo((height += 10));

    const shot = await run(m.captureViewport(TAB));

    expect(browser.capturedHeights).toHaveLength(3);
    expect(shot.dataUrl).toBe('data:image/png;base64,png');
    expect(shot.viewport).toBeNull();
  });
});

// Value: protects=a click is refused after a resize also on a page that defines its own innerHeight
// Value: fails_when=the size is read among the page's own variables, so a stale copy hides the resize
// Value: why_new=other tests have no page variables; seam=none; no_claim=real script worlds (mocked CDP)
it('reads the real size when the page has its own innerHeight', async () => {
  browser.pageInnerHeight = FULL_HEIGHT;

  const shot = await run(m.captureViewport(TAB));

  expect(shot.viewport).toMatchObject({ width: WIDTH, height: WITH_BAR });
});

// Value: protects=viewport falls back to layout metrics, and an unanswering page yields null without hanging
// Value: fails_when=the fallback or the read timeout is removed, so capture throws or never ends
// Value: why_new=fake always answers Runtime.evaluate; seam=none; no_claim=real Chrome metrics (mocked CDP)
describe('viewport read fallbacks', () => {
  const answer = (handler: (method: string) => Promise<unknown>) =>
    vi
      .mocked(chrome.debugger.sendCommand)
      .mockImplementation((async (_t: unknown, method: string) => handler(method)) as never);

  it('uses layout metrics when Runtime.evaluate returns nothing', async () => {
    answer(async (method) =>
      method === 'Page.getLayoutMetrics'
        ? { cssLayoutViewport: { clientWidth: 900, clientHeight: 500 } }
        : method === 'Page.captureScreenshot'
          ? { data: 'png' }
          : {},
    );

    const shot = await run(m.captureViewport(TAB));

    expect(shot.viewport).toMatchObject({ width: 900, height: 500 });
  });

  it('returns no size when the page never answers', async () => {
    answer((method) =>
      method === 'Page.captureScreenshot'
        ? Promise.resolve({ data: 'png' })
        : new Promise(() => {}),
    );

    const shot = await run(m.captureViewport(TAB));

    expect(shot.viewport).toBeNull();
  });
});

// Value: protects=a screenshot with a requested size reports that size and never leaves the tab resized
// Value: fails_when=the emulation override is not cleared; the tab stays attached, so nothing else clears it
// Value: why_new=no test took a screenshot with width/height; seam=none; no_claim=real re-layout (mocked CDP)
describe('screenshot with a requested size', () => {
  it('reports the requested size and gives the page its own size back', async () => {
    const shot = await run(m.captureViewport(TAB, { width: 800, height: 600 }));

    expect(shot.viewport).toMatchObject({ width: 800, height: 600 });
    expect(browser.attached.has(TAB)).toBe(true);
    expect(browser.emulated).toBeNull();
  });

  // Value: protects=screenshots taken at once each show their own size, also after a failed one
  // Value: fails_when=captures of one tab overlap, so one is taken at the size another one asked for
  // Value: why_new=other tests take one at a time; seam=none; no_claim=Chrome putting a size back (mocked)
  it('takes screenshots of one tab in turn', async () => {
    browser.failing.add('Page.captureScreenshot');
    const failed = m.captureViewport(TAB, { width: 300, height: 300 }).catch(() => 'failed');
    const small = m.captureViewport(TAB, { width: 800, height: 600 });
    const own = m.captureViewport(TAB);

    expect(await run(failed)).toBe('failed');
    browser.failing.clear();

    expect((await run(small)).viewport).toMatchObject({ width: 800, height: 600 });
    expect((await run(own)).viewport).toMatchObject({ width: WIDTH, height: WITH_BAR });
    expect(browser.emulated).toBeNull();
  });

  it('lets go of the tab at once when the size cannot be given back', async () => {
    browser.failing.add('Emulation.clearDeviceMetricsOverride');

    await run(m.captureViewport(TAB, { width: 800, height: 600 }));

    expect(browser.attached.has(TAB)).toBe(false);
  });

  it('gives the page its own size back when the capture fails', async () => {
    browser.onCapture = () => {
      throw new Error('capture failed');
    };

    await expect(run(m.captureViewport(TAB, { width: 800 }))).rejects.toThrow('capture failed');
    expect(browser.emulated).toBeNull();
  });
});
