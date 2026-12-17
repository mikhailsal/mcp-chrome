type OwnerTag = string;
/** Who holds a session, and how many times each owner attached to it. */
type Owners = Map<OwnerTag, number>;

interface TabSessionState {
  owners: Owners;
  /** Set while nobody uses the session and it only waits to be reused or closed. */
  lingerTimer?: ReturnType<typeof setTimeout>;
  /** The session must not linger: it holds a state that only a detach drops. */
  closeWhenFree?: boolean;
}

function hold(owners: Owners, owner: OwnerTag, times = 1): void {
  owners.set(owner, (owners.get(owner) ?? 0) + times);
}

/** Returns false when the owner does not hold the session. */
function release(owners: Owners, owner: OwnerTag): boolean {
  const times = owners.get(owner);
  if (!times) return false;
  if (times === 1) owners.delete(owner);
  else owners.set(owner, times - 1);
  return true;
}

const notAttached = (tabId: number) =>
  new Error(
    `Debugger is not attached to tab ${tabId}: the call has ended, or debugging was cancelled in Chrome's debugger bar`,
  );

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
  /**
   * Owners that were still at work when the user pressed "Cancel" on the debugger bar. Until
   * such an owner lets go it cannot attach to the tab again, so a release is never ambiguous.
   */
  private cancelled = new Map<number, Owners>();
  private queues = new Map<number, Promise<void>>();
  private lastDetachAt = 0;
  private infobarRequestedAtMs = 0;

  constructor() {
    // Fires when Chrome ends the session: the bar's "Cancel" button, a closed tab, a crash.
    chrome.debugger?.onDetach?.addListener(
      (source: chrome.debugger.DebuggerSession, reason?: string) => {
        if (typeof source.tabId !== 'number' || source.sessionId) return;
        const owners = this.sessions.get(source.tabId)?.owners;
        this.forget(source.tabId);
        if (reason !== 'canceled_by_user') return;
        // "Cancel" removes the bar at once, without the usual 5 seconds
        this.lastDetachAt = 0;
        if (owners?.size) this.rememberCancelled(source.tabId, owners);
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

  private rememberCancelled(tabId: number, owners: Owners): void {
    const known: Owners = this.cancelled.get(tabId) ?? new Map();
    for (const [owner, times] of owners) hold(known, owner, times);
    this.cancelled.set(tabId, known);
  }

  /** Returns true when this release belongs to a session the user has cancelled. */
  private releaseCancelled(tabId: number, owner: OwnerTag): boolean {
    const owners = this.cancelled.get(tabId);
    if (!owners || !release(owners, owner)) return false;
    if (owners.size === 0) this.cancelled.delete(tabId);
    return true;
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
    if (this.cancelled.get(tabId)?.has(owner)) {
      throw new Error(
        `Debugging of tab ${tabId} was cancelled in Chrome's debugger bar, and the interrupted call (${owner}) has not ended yet`,
      );
    }
    const state = this.sessions.get(tabId);
    if (state) {
      clearTimeout(state.lingerTimer);
      state.lingerTimer = undefined;
      hold(state.owners, owner);
      return;
    }

    // Check existing attachments
    const targets = await chrome.debugger.getTargets();
    const attached = targets.some((t) => t.tabId === tabId && t.attached);
    if (attached && !(await this.endForgottenSession(tabId))) {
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
    this.sessions.set(tabId, { owners: new Map([[owner, 1]]) });
  }

  /**
   * A restarted service worker has forgotten its sessions, but Chrome still keeps them for
   * the extension. Chrome ends only our own session here: for a tab held by DevTools or
   * another extension the call fails.
   */
  private async endForgottenSession(tabId: number): Promise<boolean> {
    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      return false;
    }
    this.lastDetachAt = Date.now();
    return true;
  }

  /** The session holds a state that only a detach drops, so it must not linger. */
  closeWhenFree(tabId: number): void {
    const state = this.sessions.get(tabId);
    if (state) state.closeWhenFree = true;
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
      if (this.releaseCancelled(tabId, owner)) return;
      const state = this.sessions.get(tabId);
      if (!state || !release(state.owners, owner)) return; // Nothing to do
      if (options.immediate) state.closeWhenFree = true;
      if (state.owners.size > 0) return; // Still in use by other owners

      // We are the last owner
      clearTimeout(state.lingerTimer);
      if (state.closeWhenFree) {
        await this.closeSession(tabId);
        return;
      }
      state.lingerTimer = setTimeout(() => {
        void this.exclusive(tabId, async () => {
          // Attached again, or replaced, while the timer was firing
          if (this.sessions.get(tabId) !== state || state.owners.size > 0) return;
          await this.closeSession(tabId);
        });
      }, DEBUGGER_LINGER_MS);
    });
  }

  private async closeSession(tabId: number): Promise<void> {
    try {
      await chrome.debugger.detach({ tabId });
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
   * Send a CDP command to a tab this manager is attached to. It never attaches on demand: a
   * command left over from interrupted work would bring back the bar the user has dismissed.
   *
   * Pass `sessionId` to address a child protocol session of the tab (for example a
   * cross-origin iframe attached through `Target.setAutoAttach` with `flatten: true`).
   */
  async sendCommand<T = any>(
    tabId: number,
    method: string,
    params?: object,
    sessionId?: string,
  ): Promise<T> {
    if (!this.sessions.get(tabId)?.owners.size) throw notAttached(tabId);
    const target = sessionId ? { tabId, sessionId } : { tabId };
    return (await chrome.debugger.sendCommand(target, method, params)) as T;
  }

  /**
   * The same for a command that changes the page or its input. It fails once the session this
   * owner attached to is gone, even if another caller has attached to the tab since.
   */
  async sendAs<T = any>(
    owner: OwnerTag,
    tabId: number,
    method: string,
    params?: object,
  ): Promise<T> {
    if (!this.sessions.get(tabId)?.owners.has(owner)) throw notAttached(tabId);
    return this.sendCommand<T>(tabId, method, params);
  }
}

export const cdpSessionManager = new CDPSessionManager();
