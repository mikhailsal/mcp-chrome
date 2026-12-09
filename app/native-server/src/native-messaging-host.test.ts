/*
 * Value: protects=start/stop messages register and unregister the host and report the real port+id to the extension;
 * fails_when=SERVER_STARTED reports the requested port, record not written/removed, or failed start leaves a record;
 * why_new=no test drove NativeMessagingHost.startServer/stopServer; seam=none; no_claim=real Fastify binding, stdout framing
 */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NativeMessageType } from 'chrome-mcp-shared';
import { NativeMessagingHost } from './native-messaging-host';
import { STATE_DIR_ENV, getInstancesDir } from './instances/paths';
import type { Server } from './server';

const ID = '3f2a9c1e-5b6d-4e7f-8a9b-0c1d2e3f4a5b';

interface FakeServer {
  isRunning: boolean;
  start: jest.Mock<(port: number) => Promise<number>>;
  stop: jest.Mock<() => Promise<void>>;
}

function setup(boundPort: number | Error) {
  const server: FakeServer = {
    isRunning: false,
    start: jest.fn(async (_port: number) => {
      if (boundPort instanceof Error) throw boundPort;
      server.isRunning = true;
      return boundPort;
    }),
    stop: jest.fn(async () => {
      server.isRunning = false;
    }),
  };
  const host = new NativeMessagingHost();
  host.setServer(server as unknown as Server);
  const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
  jest.spyOn(host, 'sendMessage').mockImplementation((m) => void sent.push(m));
  const send = (message: unknown) =>
    (host as unknown as { handleMessage(m: unknown): Promise<void> }).handleMessage(message);
  return { host, server, sent, send };
}

describe('native host start and stop', () => {
  let stateDir: string;
  beforeEach(() => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-host-'));
    process.env[STATE_DIR_ENV] = stateDir;
  });
  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env[STATE_DIR_ENV];
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  test('reports the fallback port and registers, then unregisters on stop', async () => {
    const { host, server, sent, send } = setup(12307);
    await send({ type: NativeMessageType.START, payload: { port: 12306, instanceId: ID } });
    expect(server.start).toHaveBeenCalledWith(12306, host);
    expect(sent).toEqual([
      { type: NativeMessageType.SERVER_STARTED, payload: { port: 12307, instanceId: ID } },
    ]);
    const file = path.join(getInstancesDir(), `${ID}.json`);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
      instanceId: ID,
      port: 12307,
    });
    expect(host.getInstanceRecord()?.port).toBe(12307);

    await send({ type: NativeMessageType.STOP });
    expect(fs.existsSync(file)).toBe(false);
    expect(host.getInstanceRecord()).toBeNull();
    expect(sent[1].type).toBe(NativeMessageType.SERVER_STOPPED);
  });

  test('a failed start reports the error and leaves no registry record', async () => {
    const { host, sent, send } = setup(new Error('listen EACCES'));
    await send({ type: NativeMessageType.START, payload: {} });
    expect(sent).toHaveLength(1);
    expect(sent[0].type).not.toBe(NativeMessageType.SERVER_STARTED);
    expect(JSON.stringify(sent[0])).toMatch(/Failed to start server: listen EACCES/);
    expect(host.getInstanceRecord()).toBeNull();
    expect(fs.existsSync(getInstancesDir()) ? fs.readdirSync(getInstancesDir()) : []).toEqual([]);
  });

  test('an unwritable registry still reports the started server', async () => {
    // A file where the state directory should be makes the registry write fail.
    const blocked = path.join(stateDir, 'blocked');
    fs.writeFileSync(blocked, '');
    process.env[STATE_DIR_ENV] = blocked;
    jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const { server, sent, send } = setup(12306);
    await send({ type: NativeMessageType.START, payload: { port: 12306, instanceId: ID } });
    expect(server.isRunning).toBe(true);
    expect(sent).toEqual([
      { type: NativeMessageType.SERVER_STARTED, payload: { port: 12306, instanceId: ID } },
    ]);
    await send({ type: NativeMessageType.STOP }); // ends the registry retries
  });
});
