import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolResult } from '@/common/tool-handler';
import { BAR_HEIGHT, FakeDebuggerBrowser, FULL_HEIGHT, run, WIDTH } from './fake-debugger-browser';

const tab = { id: 7, windowId: 1, active: true, url: 'https://example.com/' } as chrome.tabs.Tab;
const click = { action: 'left_click', coordinates: { x: 1, y: 2 } };
const done: ToolResult = { content: [{ type: 'text', text: 'done' }], isError: false };
const textOf = (result: ToolResult) => (result.content[0] as { text: string }).text;

async function load(browser: FakeDebuggerBrowser) {
  vi.resetModules();
  browser.install();
  return {
    ...(await import('@/entrypoints/background/tools/browser/coordinate-guard')),
    ...(await import('@/entrypoints/background/tools/browser/viewport-capture')),
    ...(await import('@/utils/screenshot-context')),
  };
}

let browser: FakeDebuggerBrowser;
let m: Awaited<ReturnType<typeof load>>;

function rememberScreenshot(viewportMeasured = true): void {
  m.screenshotContextManager.setContext(tab.id!, {
    screenshotWidth: 1200,
    screenshotHeight: 517,
    viewportWidth: WIDTH,
    viewportHeight: FULL_HEIGHT - BAR_HEIGHT,
    viewportMeasured,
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

// Value: protects=no click by coordinates nobody could check against the page
// Value: fails_when=the guard lets the action run on an unknown size, a cancelled session or a replaced screenshot
// Value: why_new=existing guard tests always have a size on both sides; seam=none
// Value: no_claim=real Chrome (mocked chrome.debugger)
describe('coordinates that cannot be checked', () => {
  const act = async (during?: () => void) => {
    const action = vi.fn().mockResolvedValue(done);
    const pending = run(m.withScreenshotViewport(tab, click, action));
    during?.();
    return { result: await pending, action };
  };

  it('refuses when the size was unknown during the screenshot', async () => {
    rememberScreenshot(false);

    const { result, action } = await act();

    expect(action).not.toHaveBeenCalled();
    expect(textOf(result)).toContain('did not report a steady size');
  });

  it('refuses when the page does not answer now', async () => {
    rememberScreenshot();
    browser.failing.add('Runtime.evaluate').add('Page.getLayoutMetrics');

    const { result, action } = await act();

    expect(action).not.toHaveBeenCalled();
    expect(textOf(result)).toContain('does not report a steady size now');
  });

  it('refuses while the page never stops changing its size', async () => {
    rememberScreenshot();
    let reads = 0;
    vi.mocked(chrome.debugger.sendCommand).mockImplementation((async () => {
      reads += 1;
      return { result: { value: [WIDTH, FULL_HEIGHT - BAR_HEIGHT + (reads % 2) * 10, 1] } };
    }) as never);

    const { result, action } = await act();

    expect(action).not.toHaveBeenCalled();
    expect(textOf(result)).toContain('does not report a steady size now');
  });

  it('refuses when the tab was closed meanwhile', async () => {
    rememberScreenshot();
    vi.mocked(chrome.tabs.get).mockRejectedValue(new Error('No tab with id'));

    const { result, action } = await act();

    expect(action).not.toHaveBeenCalled();
    expect(textOf(result)).toContain('was closed');
  });

  it('refuses, and stays detached, when the user cancels debugging meanwhile', async () => {
    rememberScreenshot();

    const { result, action } = await act(() => setTimeout(() => browser.cancel(), 200));

    expect(action).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(browser.attached.size).toBe(0);
  });

  it('refuses when another screenshot replaced the one the coordinates come from', async () => {
    rememberScreenshot();

    const { result, action } = await act(() => setTimeout(() => rememberScreenshot(), 200));

    expect(action).not.toHaveBeenCalled();
    expect(textOf(result)).toContain('was replaced or expired');
  });

  it('still acts when only Runtime.evaluate fails', async () => {
    rememberScreenshot();
    browser.failing.add('Runtime.evaluate');

    expect((await act()).result).toBe(done);
  });
});

// Value: protects=a screenshot without the debugger shows the requested tab, with a size of that moment
// Value: fails_when=the picture of another tab is returned, or a size from before a resize is trusted
// Value: why_new=no test covered the path without the debugger; seam=none
// Value: no_claim=what real captureVisibleTab returns (mocked)
describe('screenshot without the debugger', () => {
  const shoot = () => run(m.captureVisiblePage(tab.id!));
  const tabs = (...states: Partial<chrome.tabs.Tab>[]) => {
    const get = vi.mocked(chrome.tabs.get).mockReset();
    for (const state of states) get.mockResolvedValueOnce({ ...tab, ...state } as never);
  };
  const capture = vi.fn();

  beforeEach(() => {
    capture.mockReset().mockResolvedValue('data:image/png;base64,page');
    chrome.tabs.captureVisibleTab = capture as never;
  });

  it('photographs the window that shows the tab', async () => {
    tabs({ windowId: 5 }, { windowId: 5 });

    await expect(shoot()).resolves.toMatchObject({
      dataUrl: 'data:image/png;base64,page',
      viewport: { width: WIDTH, height: FULL_HEIGHT },
    });
    expect(capture).toHaveBeenCalledWith(5, { format: 'png' });
  });

  it('refuses a background tab without taking a picture', async () => {
    tabs({ active: false });

    await expect(shoot()).rejects.toThrow('in the background');
    expect(capture).not.toHaveBeenCalled();
  });

  it('drops the picture when another tab came to the front meanwhile', async () => {
    tabs({}, { active: false });

    await expect(shoot()).rejects.toThrow('in the background');
  });

  it('drops the picture when the tab moved to another window meanwhile', async () => {
    tabs({ windowId: 1 }, { windowId: 2 });

    await expect(shoot()).rejects.toThrow('moved to another window');
  });

  it('reports no size when the page was resized meanwhile', async () => {
    tabs({}, {});
    capture.mockImplementation(async () => {
      browser.resizeTo(600);
      return 'data:image/png;base64,page';
    });

    expect((await shoot()).viewport).toBeNull();
  });
});

// Value: protects=full-page and element screenshots never show the tab in front instead of the requested one
// Value: fails_when=they photograph the focused window again, whichever tab it shows
// Value: why_new=the existing full-page test replaces the capture itself; seam=private capture methods
// Value: no_claim=what real captureVisibleTab returns (mocked)
it.each(['_captureFullPage', '_captureElement'])('%s refuses a background tab', async (method) => {
  const { screenshotTool } = await import('@/entrypoints/background/tools/browser/screenshot');
  vi.spyOn(screenshotTool as never, 'sendMessageToTab' as never).mockResolvedValue({
    rect: { x: 0, y: 0, width: 10, height: 10 },
    devicePixelRatio: 1,
  } as never);
  const photo = vi.fn().mockResolvedValue('data:image/png;base64,other');
  chrome.tabs.captureVisibleTab = photo as never;
  vi.mocked(chrome.tabs.get).mockResolvedValue({ ...tab, active: false } as never);
  const page = { totalHeight: 900, viewportHeight: 900, totalWidth: 10, devicePixelRatio: 1 };
  const capture = (
    screenshotTool as unknown as Record<string, (...a: unknown[]) => Promise<string>>
  )[method];

  await expect(run(capture.call(screenshotTool, tab.id, {}, page))).rejects.toThrow(
    'in the background',
  );
  expect(photo).not.toHaveBeenCalled();
});
