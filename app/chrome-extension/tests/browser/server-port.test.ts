import { describe, expect, it, vi, type Mock } from 'vitest';
import {
  getServerPort,
  normalizePort,
  pickServerPort,
  requireServerPort,
  SERVER_NOT_RUNNING,
} from '@/common/server-port';

/** chrome.storage.local.get as the setup mocks it (the typed overloads resolve to void). */
const storageGet = () =>
  vi.mocked(chrome.storage.local.get) as unknown as Mock<() => Promise<Record<string, unknown>>>;

describe('server port', () => {
  it('uses the port of the running server, not the saved preference', () => {
    expect(
      pickServerPort({ serverStatus: { isRunning: true, port: 12307 }, nativeServerPort: 12306 }),
    ).toBe(12307);
  });

  it('has no port while the server is not running', () => {
    // The preferred or last port may belong to another profile's server by now.
    expect(
      pickServerPort({ serverStatus: { isRunning: false, port: 12307 }, nativeServerPort: 12310 }),
    ).toBeNull();
    expect(pickServerPort({})).toBeNull();
    expect(pickServerPort(undefined)).toBeNull();
  });

  it('ignores invalid values', () => {
    expect(pickServerPort({ serverStatus: { isRunning: true, port: 'x' } })).toBeNull();
    expect(normalizePort('12308')).toBe(12308);
    expect(normalizePort(70000)).toBeNull();
  });

  it('reads chrome.storage.local', async () => {
    storageGet().mockResolvedValue({
      serverStatus: { isRunning: true, port: 12307 },
    });
    await expect(getServerPort()).resolves.toBe(12307);
    storageGet().mockRejectedValue(new Error('gone'));
    await expect(getServerPort()).resolves.toBeNull();
  });

  it('makes callers fail with a clear message while the server is not running', async () => {
    storageGet().mockResolvedValue({ serverStatus: { isRunning: true, port: 12307 } });
    await expect(requireServerPort()).resolves.toBe(12307);
    storageGet().mockResolvedValue({ serverStatus: { isRunning: false, port: 12307 } });
    await expect(requireServerPort()).rejects.toThrow(SERVER_NOT_RUNNING);
  });
});
