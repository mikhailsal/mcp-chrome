/**
 * Reconnect timing for the native host connection.
 */

export { normalizePort } from '@/common/server-port';

const RECONNECT_BASE_DELAY_MS = 500;
const RECONNECT_MAX_DELAY_MS = 60_000;
const RECONNECT_MAX_FAST_ATTEMPTS = 8;
const RECONNECT_COOLDOWN_DELAY_MS = 5 * 60_000;

/**
 * Add jitter to a delay value to avoid thundering herd.
 */
function withJitter(ms: number): number {
  const ratio = 0.7 + Math.random() * 0.6;
  return Math.max(0, Math.round(ms * ratio));
}

/**
 * Calculate reconnect delay based on attempt number.
 * Uses exponential backoff with jitter, then switches to cooldown interval.
 */
export function getReconnectDelayMs(attempt: number): number {
  if (attempt >= RECONNECT_MAX_FAST_ATTEMPTS) {
    return withJitter(RECONNECT_COOLDOWN_DELAY_MS);
  }
  const delay = Math.min(RECONNECT_BASE_DELAY_MS * Math.pow(2, attempt), RECONNECT_MAX_DELAY_MS);
  return withJitter(delay);
}

/**
 * Server status once the stored one has loaded at service worker start. The
 * host of an earlier worker has exited (it stops when its port closes), so a
 * stored "running" is stale; the port stays known for reconnecting. A
 * SERVER_STARTED that arrived before the load wins.
 */
export function statusAfterLoad<T extends { isRunning: boolean }>(stored: T, current: T): T {
  return current.isRunning ? current : { ...stored, isRunning: false };
}
