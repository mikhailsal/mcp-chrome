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
});
