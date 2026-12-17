type OwnerTag = string;

interface TabSessionState {
  refCount: number;
  owners: Set<OwnerTag>;
  attachedByUs: boolean;
  /** Set while nobody uses the session and it only waits to be reused or closed. */
  lingerTimer?: ReturnType<typeof setTimeout>;
}

const DEBUGGER_PROTOCOL_VERSION = '1.3';

/**
 * How long a tab stays attached after the last tool is done with it.
 *
 * Attaching shows Chrome's "started debugging this browser" bar and detaching removes it
 * 5 seconds later. Both resize every page of the browser, so a detach after each tool call
 * would move the page between an agent's screenshot and its click (and close menus that
 * react to a resize). Staying attached for the length of a usual pause between two calls
 * keeps the page still.
 */
export const DEBUGGER_LINGER_MS = 60_000;

/** Chrome keeps the bar for 5 s after the last detach; a bit less, to stay on the safe side. */
const INFOBAR_SURVIVES_DETACH_MS = 4_500;

export class CDPSessionManager {
  private sessions = new Map<number, TabSessionState>();
  private queues = new Map<number, Promise<void>>();
  private lastDetachAt = 0;
  private infobarRequestedAtMs = 0;

  constructor() {
    // Fires when Chrome ends the session: the bar's "Cancel" button, a closed tab, a crash.
    chrome.debugger?.onDetach?.addListener(
      (source: chrome.debugger.DebuggerSession, reason?: string) => {
        if (typeof source.tabId !== 'number' || source.sessionId) return;
        this.forget(source.tabId);
        // "Cancel" removes the bar at once, without the usual 5 seconds
        if (reason === 'canceled_by_user') this.lastDetachAt = 0;
      },
    );
  }

  /**
   * When this manager last attached with no debugger bar on screen, i.e. when Chrome was
   * last asked to show it. The pages shrink a moment after that.
   */
  get infobarRequestedAt(): number {
    return this.infobarRequestedAtMs;
  }

  private getState(tabId: number): TabSessionState | undefined {
    return this.sessions.get(tabId);
  }

  private setState(tabId: number, state: TabSessionState) {
    this.sessions.set(tabId, state);
  }

  private forget(tabId: number): void {
    const state = this.sessions.get(tabId);
    if (!state) return;
    clearTimeout(state.lingerTimer);
    this.sessions.delete(tabId);
    this.lastDetachAt = Date.now();
  }

  /** Attach and detach of one tab never overlap: a late detach must not end a new session. */
  private exclusive<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(tabId) ?? Promise.resolve();
    const run = previous.then(fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(tabId, tail);
    void tail.then(() => {
      if (this.queues.get(tabId) === tail) this.queues.delete(tabId);
    });
    return run;
  }

  async attach(tabId: number, owner: OwnerTag = 'unknown'): Promise<void> {
    await this.exclusive(tabId, () => this.attachNow(tabId, owner));
  }

  private async attachNow(tabId: number, owner: OwnerTag): Promise<void> {
    const state = this.getState(tabId);
    if (state && state.attachedByUs) {
      clearTimeout(state.lingerTimer);
      state.lingerTimer = undefined;
      state.refCount += 1;
      state.owners.add(owner);
      return;
    }

    // Check existing attachments
    const targets = await chrome.debugger.getTargets();
    const existing = targets.find((t) => t.tabId === tabId && t.attached);
    if (existing) {
      if (existing.extensionId === chrome.runtime.id) {
        // Already attached by us (e.g., previous tool). Adopt and refcount.
        this.setState(tabId, {
          refCount: state ? state.refCount + 1 : 1,
          owners: new Set([...(state?.owners || []), owner]),
          attachedByUs: true,
        });
        return;
      }
      // Another client (DevTools/other extension) is attached
      throw new Error(
        `Debugger is already attached to tab ${tabId} by another client (e.g., DevTools/extension)`,
      );
    }

    // Attach freshly
    const infobarVisible =
      this.sessions.size > 0 || Date.now() - this.lastDetachAt < INFOBAR_SURVIVES_DETACH_MS;
    await chrome.debugger.attach({ tabId }, DEBUGGER_PROTOCOL_VERSION);
    if (!infobarVisible) this.infobarRequestedAtMs = Date.now();
    this.setState(tabId, { refCount: 1, owners: new Set([owner]), attachedByUs: true });
  }

  /**
   * Release the session. The last owner leaves the tab attached for DEBUGGER_LINGER_MS, so
   * that the next call finds the page unchanged. Pass `immediate` when the detach itself is
   * needed, for example to drop an emulation override.
   */
  async detach(
    tabId: number,
    owner: OwnerTag = 'unknown',
    options: { immediate?: boolean } = {},
  ): Promise<void> {
    await this.exclusive(tabId, async () => {
      const state = this.getState(tabId);
      if (!state) return; // Nothing to do

      // Update ownership/refcount
      state.owners.delete(owner);
      state.refCount = Math.max(0, state.refCount - 1);
      if (state.refCount > 0) return; // Still in use by other owners

      // We are the last owner
      clearTimeout(state.lingerTimer);
      if (options.immediate) {
        await this.closeSession(tabId, state);
        return;
      }
      state.lingerTimer = setTimeout(() => {
        void this.exclusive(tabId, async () => {
          // Attached again, or replaced, while the timer was firing
          if (this.getState(tabId) !== state || state.refCount > 0) return;
          await this.closeSession(tabId, state);
        });
      }, DEBUGGER_LINGER_MS);
    });
  }

  private async closeSession(tabId: number, state: TabSessionState): Promise<void> {
    try {
      if (state.attachedByUs) {
        await chrome.debugger.detach({ tabId });
      }
    } catch {
      // Best-effort detach; ignore
    } finally {
      this.forget(tabId);
    }
  }

  /**
   * Convenience wrapper: ensures attach before fn, and balanced detach after.
   */
  async withSession<T>(tabId: number, owner: OwnerTag, fn: () => Promise<T>): Promise<T> {
    await this.attach(tabId, owner);
    try {
      return await fn();
    } finally {
      await this.detach(tabId, owner);
    }
  }

  /**
   * Send a CDP command. Requires that this manager has attached to the tab.
   * If not attached by us, will attempt a one-shot attach around the call.
   *
   * Pass `sessionId` to address a child protocol session of the tab (for example a
   * cross-origin iframe attached through `Target.setAutoAttach` with `flatten: true`).
   * A child session only exists while the tab stays attached, so there is no
   * one-shot fallback for it.
   */
  async sendCommand<T = any>(
    tabId: number,
    method: string,
    params?: object,
    sessionId?: string,
  ): Promise<T> {
    const state = this.getState(tabId);
    if (sessionId) {
      if (!state || !state.attachedByUs) {
        throw new Error(`Debugger is not attached to tab ${tabId}; child session is gone`);
      }
      return (await chrome.debugger.sendCommand({ tabId, sessionId }, method, params)) as T;
    }
    if (state && state.attachedByUs && state.refCount > 0) {
      return (await chrome.debugger.sendCommand({ tabId }, method, params)) as T;
    }
    // Fallback: temporary session (reuses a lingering one)
    return await this.withSession<T>(tabId, `send:${method}`, async () => {
      return (await chrome.debugger.sendCommand({ tabId }, method, params)) as T;
    });
  }
}

export const cdpSessionManager = new CDPSessionManager();
