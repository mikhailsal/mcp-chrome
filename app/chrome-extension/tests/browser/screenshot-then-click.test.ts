import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolResult } from '@/common/tool-handler';
import { FakeDebuggerBrowser, run, WIDTH } from './fake-debugger-browser';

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

const textOf = (result: ToolResult) => (result.content[0] as { text: string }).text;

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

  it('does not click on another site that opened while the page settled', async () => {
    vi.mocked(chrome.tabs.get).mockResolvedValueOnce({ ...TAB, url: 'https://other.test/' });

    const result = await click();

    expect(tools.clickTool.execute).not.toHaveBeenCalled();
    expect(textOf(result)).toContain('Domain changed since last screenshot');
  });

  it('asks for a screenshot without width/height after one with a requested size', async () => {
    await run(tools.screenshotTool.execute({ tabId: TAB.id, width: 800, height: 600 } as never));

    const result = await click();

    expect(tools.clickTool.execute).not.toHaveBeenCalled();
    expect(textOf(result)).toContain('Take a new screenshot without width/height');
  });

  it('does not click after the page was resized', async () => {
    browser.resizeTo(500);

    const result = await click();

    expect(tools.clickTool.execute).not.toHaveBeenCalled();
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(`to ${WIDTH}x500`);
  });
});
