import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDebuggerBrowser } from './fake-debugger-browser';

const TAB = 7;

let browser: FakeDebuggerBrowser;

/** A service worker that has just started: no memory of earlier sessions. */
async function startWorker() {
  vi.resetModules();
  browser.install();
  return import('@/utils/cdp-session-manager');
}

beforeEach(() => {
  vi.useFakeTimers();
  browser = new FakeDebuggerBrowser();
});

afterEach(() => {
  vi.useRealTimers();
});

// Value: protects=Cancel on the debugger bar stops the work in progress and nothing else
// Value: fails_when=a command of the interrupted work attaches again, or its late release ends a newer session
// Value: why_new=the existing cancel test starts after the work has ended; seam=none
// Value: no_claim=order of real Chrome events (mocked chrome.debugger)
describe('the user cancels debugging while a tool works', () => {
  it('fails the next command of that tool instead of attaching again', async () => {
    const { cdpSessionManager } = await startWorker();
    await cdpSessionManager.attach(TAB, 'a');
    await cdpSessionManager.attach(TAB, 'a');
    browser.cancel();

    await cdpSessionManager.detach(TAB, 'a');
    await expect(cdpSessionManager.sendCommand(TAB, 'Page.enable')).rejects.toThrow('cancelled');
    await expect(cdpSessionManager.attach(TAB, 'a')).rejects.toThrow('has not ended yet');
    expect(browser.attached.has(TAB)).toBe(false);

    await cdpSessionManager.detach(TAB, 'a');
    await expect(cdpSessionManager.attach(TAB, 'a')).resolves.toBeUndefined();
  });

  it('does not finish a double click through the session of a newer call', async () => {
    const { cdpSessionManager } = await startWorker();
    const { computerTool } = await import('@/entrypoints/background/tools/browser/computer');
    const sent: string[] = [];
    vi.mocked(chrome.debugger.sendCommand).mockImplementation((async (
      _target: object,
      _method: string,
      params: { type: string },
    ) => {
      sent.push(params.type);
      if (sent.length > 1) return;
      browser.cancel();
      await cdpSessionManager.attach(TAB, 'network-capture');
    }) as never);

    const result = await computerTool.execute({
      action: 'double_click',
      tabId: TAB,
      coordinates: { x: 5, y: 5 },
    });

    expect(sent).toEqual(['mouseMoved']);
    expect(result.isError).toBe(true);
  });

  it('keeps a newer session when the interrupted tool lets go', async () => {
    const { cdpSessionManager } = await startWorker();
    await cdpSessionManager.attach(TAB, 'computer');
    browser.cancel();
    await cdpSessionManager.attach(TAB, 'network-capture');

    await cdpSessionManager.detach(TAB, 'computer', { immediate: true });

    expect(browser.attached.has(TAB)).toBe(true);
  });
});

// Value: protects=a long recording ended by Cancel does not lock the tab for later calls
// Value: fails_when=a capture or trace keeps its hold after Cancel, so it cannot start again
// Value: why_new=the tests above release by hand; seam=none; no_claim=real traces (mocked chrome.debugger)
describe('the user cancels debugging during a recording', () => {
  it('frees the tab for later calls when it ends a network capture', async () => {
    const { cdpSessionManager } = await startWorker();
    const { networkDebuggerStartTool } =
      await import('@/entrypoints/background/tools/browser/network-capture-debugger');
    const capture = networkDebuggerStartTool as unknown as { captureData: Map<number, object> };
    await cdpSessionManager.attach(TAB, 'network-capture');
    capture.captureData.set(TAB, {});

    browser.cancel();
    await vi.advanceTimersByTimeAsync(0);

    await expect(cdpSessionManager.attach(TAB, 'network-capture')).resolves.toBeUndefined();
  });

  it('leaves the tab usable after a cancelled performance trace', async () => {
    await startWorker();
    const { performanceStartTraceTool: start, performanceStopTraceTool: stop } =
      await import('@/entrypoints/background/tools/browser/performance');
    const { keyboardTool } = await import('@/entrypoints/background/tools/browser/keyboard');
    const textOf = (result: unknown) => JSON.stringify(result);
    expect(textOf(await start.execute({ tabId: TAB }))).toContain('is recording');

    browser.cancel();

    const typed = await keyboardTool.execute({ tabId: TAB, keys: 'hello', inputMode: 'text' });
    expect(typed.isError).toBe(false);
    expect(textOf(await stop.execute({ tabId: TAB }))).toContain('cancelled');
    expect(textOf(await start.execute({ tabId: TAB }))).toContain('is recording');
  });
});

// Value: protects=only an explicit attach brings the debugger bar back
// Value: fails_when=a command without a session attaches on demand, for example a late read of a finished call
// Value: why_new=on-demand attach was the old behaviour; seam=none; no_claim=none beyond protects
it('never attaches for a command alone, not even while the tab waits for the next call', async () => {
  const { cdpSessionManager } = await startWorker();
  await expect(cdpSessionManager.sendCommand(TAB, 'Page.enable')).rejects.toThrow('not attached');

  await cdpSessionManager.withSession(TAB, 'a', async () => undefined);
  await expect(cdpSessionManager.sendCommand(TAB, 'Page.enable')).rejects.toThrow('not attached');

  expect(chrome.debugger.attach).toHaveBeenCalledTimes(1);
});

// Value: protects=tools keep working on a tab that stayed attached across a service worker restart
// Value: fails_when=our own leftover session counts as another client, or a foreign one is taken over
// Value: why_new=no test restarts the worker; seam=none; no_claim=who owns a session in real Chrome (mocked)
describe('a tab that is already attached', () => {
  it('replaces the session an earlier service worker left behind', async () => {
    await (await startWorker()).cdpSessionManager.attach(TAB, 'a');

    const { cdpSessionManager, DEBUGGER_LINGER_MS } = await startWorker();
    await cdpSessionManager.withSession(TAB, 'b', async () => undefined);

    expect(browser.attached.has(TAB)).toBe(true);
    await vi.advanceTimersByTimeAsync(DEBUGGER_LINGER_MS);
    expect(browser.attached.has(TAB)).toBe(false);
  });

  it('refuses when DevTools or another extension holds the tab', async () => {
    const { cdpSessionManager } = await startWorker();
    vi.mocked(chrome.debugger.getTargets).mockResolvedValue([
      { tabId: TAB, attached: true },
    ] as never);

    await expect(cdpSessionManager.attach(TAB, 'a')).rejects.toThrow('another client');
    expect(chrome.debugger.attach).not.toHaveBeenCalled();
  });
});

// Value: protects=a tab with an override (page size) does not stay attached for the pause
// Value: fails_when=the wish of one owner to close at once is lost because another one left last
// Value: why_new=existing test checks only that the other owner is not disturbed; seam=none; no_claim=none
it('closes at once after the last owner when one of them asked for it', async () => {
  const { cdpSessionManager } = await startWorker();
  await cdpSessionManager.attach(TAB, 'a');
  await cdpSessionManager.attach(TAB, 'b');
  await cdpSessionManager.detach(TAB, 'a', { immediate: true });
  expect(browser.attached.has(TAB)).toBe(true);

  await cdpSessionManager.detach(TAB, 'b');

  expect(browser.attached.has(TAB)).toBe(false);
});

// Value: protects=new iframes do not stay paused while the tab waits attached for the next call
// Value: fails_when=a capture ends without turning auto-attach off and the tab stays attached
// Value: why_new=capture tests have a working command; seam=none; no_claim=real pausing (mocked CDP)
it('closes at once after a capture that cannot turn auto-attach off', async () => {
  await startWorker();
  const { networkDebuggerStartTool: start, networkDebuggerStopTool: stop } =
    await import('@/entrypoints/background/tools/browser/network-capture-debugger');
  vi.mocked(chrome.tabs.query).mockResolvedValue([
    { id: TAB, url: 'https://example.com/' },
  ] as never);
  expect((await start.execute({})).isError).toBe(false);
  expect(browser.attached.has(TAB)).toBe(true);
  browser.failing.add('Target.setAutoAttach');

  await stop.execute();

  expect(browser.attached.has(TAB)).toBe(false);
});
