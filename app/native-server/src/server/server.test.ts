import { describe, expect, test, afterAll, beforeAll } from '@jest/globals';
import supertest from 'supertest';
import * as net from 'net';
import Server, { Server as ServerClass } from './index';
import type { NativeMessagingHost } from '../native-messaging-host';

describe('server tests', () => {
  // Start the server test instance.
  beforeAll(async () => {
    await Server.getInstance().ready();
  });

  // Stop the server.
  afterAll(async () => {
    await Server.stop();
  });

  test('GET /ping returns the expected response', async () => {
    const response = await supertest(Server.getInstance().server)
      .get('/ping')
      .expect(200)
      .expect('Content-Type', /json/);

    expect(response.body).toEqual({
      status: 'ok',
      message: 'pong',
    });
  });
});

/*
 * Value: protects=a second profile's host binds the next free port and serves its own /instance record;
 * fails_when=start() still returns the requested port, rejects on a busy port, or /instance leaks without a record;
 * why_new=listenWithFallback was only tested with fakes; Server.start/boundPort and /instance never ran; seam=none; no_claim=registry file
 */
describe('server on a busy port', () => {
  test('falls back to a free port and exposes /instance once registered', async () => {
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const busy = (blocker.address() as net.AddressInfo).port;
    const record = { instanceId: 'aaaa1111-0000-4000-8000-000000000001', port: 0, pid: 1 };
    let current: typeof record | null = null;
    const host = { getInstanceRecord: () => current } as unknown as NativeMessagingHost;
    const second = new ServerClass();
    try {
      const port = await second.start(busy, host);
      expect(port).not.toBe(busy);
      expect(port).toBeGreaterThan(0);
      const url = `http://127.0.0.1:${port}/instance`;
      expect((await fetch(url)).status).toBe(404);
      current = { ...record, port };
      const response = await fetch(url);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(current);
    } finally {
      await second.stop();
      await new Promise((resolve) => blocker.close(resolve));
    }
  });
});
