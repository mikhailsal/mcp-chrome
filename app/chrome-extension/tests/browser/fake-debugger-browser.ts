import { vi } from 'vitest';

export const FULL_HEIGHT = 796;
export const BAR_HEIGHT = 57;
export const WIDTH = 1714;
const BAR_APPEARS_MS = 130;
const BAR_LEAVES_MS = 5_000;

/** Drive fake time until the promise settles. */
export async function run<T>(promise: Promise<T>): Promise<T> {
  let settled = false;
  const tracked = promise.finally(() => {
    settled = true;
  });
  tracked.catch(() => {});
  for (let i = 0; i < 1_000 && !settled; i += 1) await vi.advanceTimersByTimeAsync(10);
  return tracked;
}

type DetachListener = (source: { tabId?: number; sessionId?: string }, reason: string) => void;
type EventListener = (source: { tabId?: number }, method: string, params?: object) => void;

/**
 * Model of Chrome around `chrome.debugger`: attaching returns at once and shrinks the page
 * a moment later, the bar leaves 5 s after the last detach. Timings measured in Chrome 160.
 */
export class FakeDebuggerBrowser {
  height = FULL_HEIGHT;
  attached = new Set<number>();
  resizes = 0;
  /** Height of the page at the moment of each Page.captureScreenshot. */
  capturedHeights: number[] = [];
  barEnabled = true;
  attachError: Error | null = null;
  /** Size set by Emulation.setDeviceMetricsOverride, until it is cleared or the tab is detached. */
  emulated: { width: number; height: number } | null = null;
  onCapture: (() => void) | null = null;
  /** The page's own `innerHeight` variable, which hides the real one from code in the page. */
  pageInnerHeight: number | null = null;
  /** Protocol methods that fail, as on a page that has just navigated. */
  failing = new Set<string>();
  private listeners: DetachListener[] = [];
  private eventListeners = new Set<EventListener>();
  private closing: ReturnType<typeof setTimeout> | undefined;

  resizeTo(height: number): void {
    if (height === this.height) return;
    this.height = height;
    this.resizes += 1;
  }

  private attach(tabId: number): void {
    if (this.attachError) throw this.attachError;
    if (this.attached.has(tabId)) throw new Error('Another debugger is already attached');
    this.attached.add(tabId);
    clearTimeout(this.closing);
    if (this.barEnabled) {
      setTimeout(() => this.resizeTo(FULL_HEIGHT - BAR_HEIGHT), BAR_APPEARS_MS);
    }
  }

  private detach(tabId: number): void {
    if (!this.attached.delete(tabId)) throw new Error('Debugger is not attached');
    this.emulated = null;
    if (this.attached.size > 0) return;
    this.closing = setTimeout(() => this.resizeTo(FULL_HEIGHT), BAR_LEAVES_MS);
  }

  private send(tabId: number, method: string, params?: object): unknown {
    if (!this.attached.has(tabId)) throw new Error('Debugger is not attached');
    if (this.failing.has(method)) throw new Error(`${method} failed`);
    if (method === 'Emulation.setDeviceMetricsOverride') {
      this.emulated = params as { width: number; height: number };
    }
    if (method === 'Emulation.clearDeviceMetricsOverride') this.emulated = null;
    const { width, height } = this.emulated ?? { width: WIDTH, height: this.height };
    if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 2 };
    if (method === 'Runtime.evaluate') {
      const isolated = (params as { contextId?: number }).contextId === 2;
      const seen = isolated ? height : (this.pageInnerHeight ?? height);
      return { result: { value: [width, seen, 1] } };
    }
    if (method === 'Page.getLayoutMetrics') {
      return { cssLayoutViewport: { clientWidth: width, clientHeight: height } };
    }
    if (method === 'Page.captureScreenshot') {
      this.capturedHeights.push(this.height);
      this.onCapture?.();
      return { data: 'png' };
    }
    return {};
  }

  /** Deliver a protocol event of the tab. */
  emit(tabId: number, method: string, params: object = {}): void {
    for (const listener of [...this.eventListeners]) listener({ tabId }, method, params);
  }

  /** The user presses "Cancel" on the bar. */
  cancel(): void {
    const tabs = [...this.attached];
    this.attached.clear();
    this.resizeTo(FULL_HEIGHT);
    for (const tabId of tabs) this.listeners.forEach((l) => l({ tabId }, 'canceled_by_user'));
  }

  install(): void {
    const chromeApi = globalThis.chrome as unknown as Record<string, unknown>;
    chromeApi.debugger = {
      getTargets: vi.fn(async () => [...this.attached].map((tabId) => ({ tabId, attached: true }))),
      attach: vi.fn(async ({ tabId }: { tabId: number }) => this.attach(tabId)),
      detach: vi.fn(async ({ tabId }: { tabId: number }) => this.detach(tabId)),
      sendCommand: vi.fn(async ({ tabId }: { tabId: number }, method: string, params?: object) =>
        this.send(tabId, method, params),
      ),
      onDetach: { addListener: (listener: DetachListener) => this.listeners.push(listener) },
      onEvent: {
        addListener: vi.fn((listener: EventListener) => this.eventListeners.add(listener)),
        removeListener: vi.fn((listener: EventListener) => this.eventListeners.delete(listener)),
      },
    };
    (chromeApi.tabs as Record<string, unknown>).get = vi.fn(async (id: number) => ({
      id,
      windowId: 1,
      active: true,
      url: 'https://example.com/',
    }));
    chromeApi.scripting = {
      executeScript: vi.fn(async () => [{ result: [WIDTH, this.height, 1] }]),
    };
  }
}
