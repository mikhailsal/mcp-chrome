import { afterAll, beforeAll, describe, expect, jest, test } from '@jest/globals';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Server from './index';

const fastify = Server.getInstance();
let port = 0;

beforeAll(async () => {
  await fastify.listen({ port: 0, host: '127.0.0.1' });
  port = (fastify.server.address() as AddressInfo).port;
});

afterAll(async () => {
  await fastify.close();
});

function send(
  method: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ req: http.ClientRequest; res: http.IncomingMessage }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/mcp', method, headers }, (res) =>
      resolve({ req, res }),
    );
    req.on('error', reject);
    req.end(body);
  });
}

async function openSession(): Promise<string> {
  const initialize = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    },
  });
  const { res } = await send(
    'POST',
    { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    initialize,
  );
  res.resume();
  const sessionId = res.headers['mcp-session-id'];
  expect(res.statusCode).toBe(200);
  expect(typeof sessionId).toBe('string');
  return sessionId as string;
}

describe('MCP Streamable HTTP GET stream', () => {
  test('stays open without a second header write', async () => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const sessionId = await openSession();
      const { req, res } = await send('GET', {
        Accept: 'text/event-stream',
        'mcp-session-id': sessionId,
      });
      let closed = false;
      res.on('close', () => {
        closed = true;
      });
      res.resume();
      // gstack-timing-ok: an open stream can only be shown by waiting; the bug closed it at once.
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/event-stream/);
      expect(closed).toBe(false);
      const headerErrors = errors.mock.calls.filter(
        ([error]) => (error as NodeJS.ErrnoException | undefined)?.code === 'ERR_HTTP_HEADERS_SENT',
      );
      expect(headerErrors).toHaveLength(0);
      req.destroy();
    } finally {
      errors.mockRestore();
    }
  });

  // Value: protects=GET /mcp rejects a missing or unknown session with 400 JSON; fails_when=hijack runs before the session guard; why_new=only the open-stream path was covered; seam=none; no_claim=SDK-level session semantics
  test('rejects a GET without a known session with 400', async () => {
    const cases: Array<Record<string, string>> = [
      { Accept: 'text/event-stream' },
      { Accept: 'text/event-stream', 'mcp-session-id': 'no-such-session' },
    ];
    for (const headers of cases) {
      const { res } = await send('GET', headers);
      const chunks: Buffer[] = [];
      for await (const chunk of res) chunks.push(chunk as Buffer);
      expect(res.statusCode).toBe(400);
      expect(res.headers['content-type']).toMatch(/application\/json/);
      expect(Buffer.concat(chunks).toString()).toContain('error');
    }
  });

  // Value: protects=a second GET for a live session gets the SDK 409 on the hijacked socket; fails_when=hijack or header handling breaks SDK error replies; why_new=first test covers only the first stream; seam=none; no_claim=SSE event delivery
  test('answers a second concurrent GET with 409 and keeps the first stream open', async () => {
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const sessionId = await openSession();
      const headers = { Accept: 'text/event-stream', 'mcp-session-id': sessionId };
      const first = await send('GET', headers);
      let firstClosed = false;
      first.res.on('close', () => {
        firstClosed = true;
      });
      first.res.resume();
      const second = await send('GET', headers);
      second.res.resume();
      expect(second.res.statusCode).toBe(409);
      // gstack-timing-ok: the first stream must outlive the rejected GET; a close would come at once.
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(first.res.statusCode).toBe(200);
      expect(firstClosed).toBe(false);
      first.req.destroy();
    } finally {
      errors.mockRestore();
    }
  });
});
