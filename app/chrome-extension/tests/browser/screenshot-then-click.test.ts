import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDebuggerBrowser, WIDTH } from './fake-debugger-browser';

vi.mock('@/utils/image-utils', () => ({
  compressImage: vi.fn(async () => ({
    dataUrl: 'data:image/jpeg;base64,x',
    mimeType: 'image/jpeg',
  })),
  createImageBitmapFromUrl: vi.fn(async () => ({ width: 1200, height: 517 })),
}));

vi.mock('@/entrypoints/background/tools/browser/interaction', () => ({
  clickTool: { execute: vi.fn(async () => ({ content: [], isError: false })) },
  fillTool: { execute: vi.fn() },
}));

const TAB = { id: 7, windowId: 1, url: 'https://example.com/' } as chrome.tabs.Tab;

/** The two tools as the server calls them, on a fresh browser model. */
async function loadTools(browser: FakeDebuggerBrowser) {
  vi.resetModules();
  browser.install();
  const { screenshotTool } = await import('@/entrypoints/background/tools/browser/screenshot');
  const { computerTool } = await import('@/entrypoints/background/tools/browser/computer');
  const { clickTool } = await import('@/entrypoints/background/tools/browser/interaction');
  for (const tool of [screenshotTool, computerTool]) {
    vi.spyOn(tool as never, 'tryGetTab' as never).mockResolvedValue(TAB as never);
  }
  return { screenshotTool, computerTool, clickTool };
}

/** Drive fake time until the promise settles. */
async function run<T>(promise: Promise<T>): Promise<T> {
  let settled = false;
  const tracked = promise.finally(() => {
    settled = true;
  });
  tracked.catch(() => {});
  for (let i = 0; i < 1_000 && !settled; i += 1) await vi.advanceTimersByTimeAsync(10);
  return tracked;
}

// Value: protects=a screenshot taken by one tool makes the other refuse a click once the page has another size
// Value: fails_when=the screenshot is stored without its measured size, or computer.ts skips the check
// Value: why_new=other tests call the guard directly with a hand-made context; seam=none
// Value: no_claim=real Chrome, real image sizes (mocked CDP and image decoding)
describe('click by coordinates after a screenshot', () => {
  let browser: FakeDebuggerBrowser;
  let tools: Awaited<ReturnType<typeof loadTools>>;

  const click = () =>
    run(
      tools.computerTool.execute({
        action: 'left_click',
        tabId: TAB.id,
        coordinates: { x: 600, y: 258 },
      }),
    );

  beforeEach(async () => {
    vi.useFakeTimers();
    browser = new FakeDebuggerBrowser();
    tools = await loadTools(browser);
    const shot = await run(tools.screenshotTool.execute({ tabId: TAB.id } as never));
    expect(shot.isError).toBe(false);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('clicks while the page keeps its size', async () => {
    const result = await click();

    expect(result.isError).toBe(false);
    expect(tools.clickTool.execute).toHaveBeenCalledTimes(1);
  });

  it('does not click after the page was resized', async () => {
    browser.resizeTo(500);

    const result = await click();

    expect(tools.clickTool.execute).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect((result.content[0] as { text: string }).text).toContain(`to ${WIDTH}x500`);
  });
});
