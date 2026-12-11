/*
 * Value: protects=discovery only returns hosts that confirm their registry id, and merges the configured URL once;
 * fails_when=a reused port or dead host is listed, or the same host shows up twice;
 * why_new=integration only runs live hosts; stale ids and bad URLs never ran; seam=none; no_claim=real HTTP
 */
import { describe, expect, test } from '@jest/globals';
import { discoverBrowsers, instanceIdAt, type DiscoveryDeps } from './discovery';
import type { InstanceRecord } from '../../instances/registry';

const ID_A = 'aaaa1111-0000-4000-8000-000000000001';
const ID_B = 'bbbb2222-0000-4000-8000-000000000002';

const record = (instanceId: string, port: number): InstanceRecord => ({
  instanceId,
  port,
  pid: 1,
  startedAt: '',
  version: '',
});

/** `answers` maps a URL to its JSON body; anything else is unreachable. */
function deps(records: InstanceRecord[], answers: Record<string, unknown>): DiscoveryDeps {
  return {
    readRecords: () => records,
    profileName: () => undefined,
    getJson: async (url) => answers[url] ?? null,
  };
}

describe('discoverBrowsers', () => {
  test('skips a record whose port now answers with another id', async () => {
    const found = await discoverBrowsers(
      undefined,
      deps([record(ID_A, 12306)], {
        'http://127.0.0.1:12306/instance': { instanceId: 'cccc3333-0000-4000-8000-000000000003' },
      }),
    );
    expect(found).toEqual([]);
  });

  test('names a host without a profile after its short id', async () => {
    const found = await discoverBrowsers(
      undefined,
      deps([record(ID_A, 12306)], { 'http://127.0.0.1:12306/instance': { instanceId: ID_A } }),
    );
    expect(found).toEqual([
      expect.objectContaining({
        id: ID_A,
        shortId: 'aaaa1111',
        name: 'Chrome aaaa1111',
        url: 'http://127.0.0.1:12306/mcp',
      }),
    ]);
  });

  test('does not list the configured host twice, and ignores bad or silent URLs', async () => {
    const answers = { 'http://127.0.0.1:12306/instance': { instanceId: ID_A } };
    const registered = deps([record(ID_A, 12306)], answers);
    expect(await discoverBrowsers('http://127.0.0.1:12306/mcp', registered)).toHaveLength(1);
    // same host reached through another address: matched by instance id
    const alias = deps([record(ID_A, 12306)], {
      ...answers,
      'http://localhost:9000/instance': { instanceId: ID_A },
    });
    expect(await discoverBrowsers('http://localhost:9000/mcp', alias)).toHaveLength(1);
    expect(await discoverBrowsers('not a url', registered)).toHaveLength(1);
    expect(await discoverBrowsers('http://127.0.0.1:9/mcp', deps([], {}))).toEqual([]);
  });

  test('keeps a configured host elsewhere that shares a local port number', async () => {
    const found = await discoverBrowsers(
      'http://10.0.0.5:12306/mcp',
      deps([record(ID_A, 12306)], {
        'http://127.0.0.1:12306/instance': { instanceId: ID_A },
        'http://10.0.0.5:12306/instance': { instanceId: ID_B },
      }),
    );
    expect(found.map((t) => t.id)).toEqual([ID_A, ID_B]);
  });

  test('probes a configured host at its base path and default https port', async () => {
    const found = await discoverBrowsers(
      'https://proxy.test/chrome/mcp',
      deps([], { 'https://proxy.test/chrome/ping': { status: 'ok' } }),
    );
    expect(found).toEqual([expect.objectContaining({ id: 'port-443', port: 443, legacy: true })]);
  });

  test('accepts a proxy that answers /ping at its origin only', async () => {
    const found = await discoverBrowsers(
      'https://proxy.test/bridge/mcp',
      deps([], { 'https://proxy.test/ping': { status: 'ok' } }),
    );
    expect(found).toEqual([
      expect.objectContaining({
        id: 'port-443',
        url: 'https://proxy.test/bridge/mcp',
        legacy: true,
      }),
    ]);
  });
});

describe('discoverBrowsers with a busy host', () => {
  // Value: a busy profile is not dropped, so a call without "browser" cannot run in another one.
  test('keeps a live host that did not answer in time, marked unconfirmed', async () => {
    const found = await discoverBrowsers(
      undefined,
      deps([record(ID_A, 12306), record(ID_B, 12307)], {
        'http://127.0.0.1:12306/instance': { instanceId: ID_A },
      }),
    );
    expect(found.map((t) => [t.id, t.unconfirmed])).toEqual([
      [ID_A, undefined],
      [ID_B, true],
    ]);
  });
});

describe('instanceIdAt', () => {
  test('asks the host behind an MCP URL for its id', async () => {
    const getJson = async (url: string) =>
      url === 'http://127.0.0.1:12306/instance' ? { instanceId: ID_A } : null;
    await expect(instanceIdAt('http://127.0.0.1:12306/mcp', { getJson })).resolves.toBe(ID_A);
    await expect(instanceIdAt('http://127.0.0.1:12307/mcp', { getJson })).resolves.toBeNull();
    await expect(instanceIdAt('not a url', { getJson })).resolves.toBeNull();
  });
});
