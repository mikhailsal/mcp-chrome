import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeDebuggerBrowser } from './fake-debugger-browser';

const TAB = 7;

let browser: FakeDebuggerBrowser;
let tools: typeof import('@/entrypoints/background/tools/browser/performance');

const startTrace = () => tools.performanceStartTraceTool.execute({ tabId: TAB });
const stopTrace = () =>
  tools.performanceStopTraceTool.execute({ tabId: TAB, saveToDownloads: false });
const textOf = (result: unknown) => JSON.stringify(result);
const requestsToEnd = () =>
  vi
    .mocked(chrome.debugger.sendCommand)
    .mock.calls.filter(([, method]) => method === 'Tracing.end');

beforeEach(async () => {
  vi.useFakeTimers();
  vi.resetModules();
  browser = new FakeDebuggerBrowser();
  browser.install();
  tools = await import('@/entrypoints/background/tools/browser/performance');
  expect(textOf(await startTrace())).toContain('is recording');
});

afterEach(() => {
  vi.useRealTimers();
});

// Value: protects=two stops of one trace both end, and the trace started after them keeps its events
// Value: fails_when=the second stop fails at Chrome and removes the listener the first one waits for
// Value: why_new=no test stops a trace twice at once; seam=none; no_claim=real trace data (mocked CDP)
it('answers both calls when a trace is stopped twice at once', async () => {
  const both = Promise.all([stopTrace(), stopTrace()]);
  await vi.advanceTimersByTimeAsync(0);
  browser.emit(TAB, 'Tracing.tracingComplete');

  const answers = await both;

  expect(requestsToEnd()).toHaveLength(1);
  for (const answer of answers) expect(textOf(answer)).toContain('tracingCompleted');
  expect(textOf(await startTrace())).toContain('is recording');
});

// Value: protects=Cancel while a trace is being saved ends the stop call and frees the tab
// Value: fails_when=the stop call waits for an end of the trace that Chrome no longer reports
// Value: why_new=the other cancel test presses Cancel before the stop; seam=none; no_claim=real Chrome (mocked)
it('ends the stop call when debugging is cancelled before the trace is complete', async () => {
  const stopped = stopTrace();
  await vi.advanceTimersByTimeAsync(0);
  expect(requestsToEnd()).toHaveLength(1);

  browser.cancel();

  expect(textOf(await stopped)).toContain('cancelled');
  expect(textOf(await startTrace())).toContain('is recording');
});
