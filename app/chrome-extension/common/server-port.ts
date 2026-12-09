/**
 * Port of this profile's native server.
 *
 * Every Chrome profile runs its own native host. When 12306 is taken (another
 * profile got there first) the host listens on the next free port and reports
 * it in SERVER_STARTED. Anything that talks to the server must use that port.
 * While this profile's server is not running there is no port to use: the
 * default or the port typed in the popup may belong to another profile.
 */
import { STORAGE_KEYS } from './constants';

/** Error text for callers when this profile's server is not running. */
export const SERVER_NOT_RUNNING =
  'The native server of this Chrome profile is not running. Connect it in the extension popup, then try again.';

/** A valid TCP port number, or null. */
export function normalizePort(value: unknown): number | null {
  const n =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  if (!Number.isFinite(n)) return null;
  const port = Math.floor(n);
  if (port <= 0 || port > 65535) return null;
  return port;
}

/** Port of this profile's running server, or null when it is not running. */
export function pickServerPort(stored: Record<string, unknown> | undefined): number | null {
  const status = stored?.[STORAGE_KEYS.SERVER_STATUS] as
    | { isRunning?: unknown; port?: unknown }
    | undefined;
  return status?.isRunning === true ? normalizePort(status.port) : null;
}

/** Port of this profile's running native server, or null (reads chrome.storage.local). */
export async function getServerPort(): Promise<number | null> {
  try {
    const stored = await chrome.storage.local.get([STORAGE_KEYS.SERVER_STATUS]);
    return pickServerPort(stored);
  } catch {
    return null;
  }
}

/** Port of this profile's running native server; throws SERVER_NOT_RUNNING otherwise. */
export async function requireServerPort(): Promise<number> {
  const port = await getServerPort();
  if (port === null) throw new Error(SERVER_NOT_RUNNING);
  return port;
}
