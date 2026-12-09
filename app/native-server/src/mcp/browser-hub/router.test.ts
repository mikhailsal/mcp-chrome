import { describe, expect, test } from '@jest/globals';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { BrowserTarget } from './discovery';
import { BrowserRouter, matchTarget, RoutingError } from './router';

function target(id: string, name: string, profileDir?: string, port = 12306): BrowserTarget {
  return {
    id,
    shortId: id.slice(0, 8),
    name,
    profileDir,
    port,
    url: `http://127.0.0.1:${port}/mcp`,
    legacy: false,
  };
}

const A = target('aaaa1111-0000-4000-8000-000000000001', 'Person 1', 'Default', 12306);
const B = target('bbbb2222-0000-4000-8000-000000000002', 'Work', 'Profile 2', 12307);

function router(targets: () => BrowserTarget[]) {
  let now = 0;
  const r = new BrowserRouter({
    discover: async () => targets(),
    connect: async () => ({}) as Client,
    now: () => now,
  });
  return { r, tick: (ms: number) => (now += ms) };
}

describe('matchTarget', () => {
  test('matches by id, short id, prefix, name and profile directory', () => {
    expect(matchTarget(A.id, [A, B])).toBe(A);
    expect(matchTarget('BBBB2222', [A, B])).toBe(B);
    expect(matchTarget('aaaa1', [A, B])).toBe(A);
    expect(matchTarget('work', [A, B])).toBe(B);
    expect(matchTarget('default', [A, B])).toBe(A);
  });

  test('rejects unknown, ambiguous and too short selectors', () => {
    const twin = target('cccc3333-0000-4000-8000-000000000003', 'Work', 'Profile 3', 12308);
    expect(() => matchTarget('nope', [A, B])).toThrow(/No connected browser matches "nope"/);
    expect(() => matchTarget('Work', [A, B, twin])).toThrow(/matches several browsers/);
    expect(() => matchTarget('aaa', [A, B])).toThrow(RoutingError);
  });
});

describe('matchTarget with a shared short id', () => {
  test('asks for the full id instead of taking the first browser', () => {
    const near = target('aaaa1111-9999-4000-8000-000000000009', 'Other', 'Profile 9', 12309);
    expect(() => matchTarget('aaaa1111', [A, near])).toThrow(
      `Use the full id: ${A.id}, ${near.id}.`,
    );
    expect(matchTarget(near.id, [A, near])).toBe(near);
  });

  // Value: an action meant for one profile never runs in another that happens to share a label.
  test('rejects a selector that is one browser folder and another browser name', () => {
    const named = target('dddd4444-0000-4000-8000-000000000004', 'Profile 2', 'Profile 4', 12310);
    expect(() => matchTarget('Profile 2', [B, named])).toThrow(/matches several browsers/);
  });
});

describe('BrowserRouter with a browser that does not respond', () => {
  // Value: a call without "browser" never falls through to the one profile that answered.
  test('asks for a choice instead of using the other browser', async () => {
    const busy = { ...B, unconfirmed: true };
    await expect(router(() => [A, busy]).r.resolve()).rejects.toThrow(
      /Several browsers are connected: .*port 12307, not responding/,
    );
  });
});

describe('BrowserRouter.resolve', () => {
  test('uses the only connected browser without a selection', async () => {
    await expect(router(() => [A]).r.resolve()).resolves.toBe(A);
  });

  test('refuses to guess between several browsers', async () => {
    await expect(router(() => [A, B]).r.resolve()).rejects.toThrow(
      /Several browsers are connected/,
    );
  });

  test('explains when nothing is connected', async () => {
    await expect(router(() => []).r.resolve()).rejects.toThrow(/No browser is connected/);
  });

  test('follows the session selection and an explicit argument', async () => {
    const { r } = router(() => [A, B]);
    await r.select('Work');
    await expect(r.resolve()).resolves.toBe(B);
    await expect(r.resolve('Person 1')).resolves.toBe(A);
    expect(r.selectedTargetId()).toBe(B.id);
  });

  test('reports a selected browser that went away', async () => {
    let list = [A, B];
    const { r, tick } = router(() => list);
    await r.select(B.shortId);
    list = [A];
    tick(5000);
    await expect(r.resolve()).rejects.toThrow(/no longer connected/);
  });

  test('caches discovery briefly for the selected browser', async () => {
    let calls = 0;
    const { r, tick } = router(() => {
      calls++;
      return [A, B];
    });
    await r.select('Work');
    await r.resolve();
    await r.resolve();
    expect(calls).toBe(1);
    tick(5000);
    await r.resolve();
    expect(calls).toBe(2);
  });

  test('looks for new browsers before using the only one', async () => {
    let list = [A];
    const { r } = router(() => list);
    await expect(r.resolve()).resolves.toBe(A);
    list = [A, B];
    await expect(r.resolve()).rejects.toThrow(/Several browsers are connected/);
  });
});

function fakeClient(opts: { alive?: () => boolean; fail?: boolean } = {}) {
  const state = { closed: 0, calls: 0 };
  const client = {
    ping: async () => {
      if (opts.alive && !opts.alive()) throw new Error('dead');
      return {};
    },
    callTool: async () => {
      state.calls++;
      if (opts.fail) throw new Error('host gone');
      return { content: [{ type: 'text', text: 'ok' }] };
    },
    close: async () => {
      state.closed++;
    },
  };
  return { client: client as unknown as Client, state };
}

/*
 * Value: protects=calls survive a browser/host restart and a failed call forces fresh discovery; close() releases sessions;
 * fails_when=a dead session is reused, the stale target cache survives a failure, or close leaves clients open;
 * why_new=router tests covered resolve only, never callTool/clientFor/close; seam=none; no_claim=real network transport
 */
describe('BrowserRouter.callTool', () => {
  test('reconnects when the held session no longer answers ping', async () => {
    let alive = true;
    const first = fakeClient({ alive: () => alive });
    const second = fakeClient();
    const clients = [first, second];
    const r = new BrowserRouter({
      discover: async () => [A],
      connect: async () => clients.shift()!.client,
    });
    await r.callTool(A, 'x', {}, 1000);
    alive = false;
    const result = await r.callTool(A, 'x', {}, 1000);
    expect(result.content[0]).toMatchObject({ text: 'ok' });
    expect(first.state.closed).toBe(1);
    expect(second.state.calls).toBe(1);
  });

  test('a failed call runs discovery again', async () => {
    let discovered = 0;
    const r = new BrowserRouter({
      discover: async () => {
        discovered++;
        return [A];
      },
      connect: async () => fakeClient({ fail: true }).client,
      now: () => 0,
    });
    await r.select(A.id);
    await r.resolve();
    expect(discovered).toBe(1);
    await expect(r.callTool(A, 'x', {}, 1000)).rejects.toThrow(/host gone/);
    expect(discovered).toBe(2);
  });
});

describe('BrowserRouter sessions', () => {
  test('never opens a session to another browser that took the port', async () => {
    let connects = 0;
    let list = [A, B];
    const r = new BrowserRouter({
      discover: async () => list,
      connect: async () => {
        connects++;
        return fakeClient().client;
      },
      instanceIdAt: async () => B.id,
    });
    await r.select(A.id);
    list = [B];
    await expect(r.callTool(A, 'x', {}, 1000)).rejects.toThrow(
      /\[aaaa1111\] Person 1 is no longer connected\. Connected: \[bbbb2222\].*Call select_browser again/,
    );
    expect(connects).toBe(0);
  });

  test('concurrent first calls share one session', async () => {
    let connects = 0;
    const r = new BrowserRouter({
      discover: async () => [A],
      connect: async () => {
        connects++;
        await new Promise((resolve) => setTimeout(resolve, 5));
        return fakeClient().client;
      },
    });
    await Promise.all([r.callTool(A, 'x', {}, 1000), r.callTool(A, 'x', {}, 1000)]);
    expect(connects).toBe(1);
  });

  test('close() closes every open session', async () => {
    const a = fakeClient();
    const b = fakeClient();
    const clients = [a, b];
    const r = new BrowserRouter({
      discover: async () => [A, B],
      connect: async () => clients.shift()!.client,
    });
    await r.callTool(A, 'x', {}, 1000);
    await r.callTool(B, 'x', {}, 1000);
    await r.close();
    expect([a.state.closed, b.state.closed]).toEqual([1, 1]);
  });

  test('ping, reconnect and call share one deadline', async () => {
    let now = 0;
    const seen: number[] = [];
    const client = {
      ping: async (options: { timeout: number }) => {
        seen.push(options.timeout);
        now += 300;
        throw new Error('dead');
      },
      callTool: async (_params: unknown, _schema: unknown, options: { timeout: number }) => {
        seen.push(options.timeout);
        return { content: [] };
      },
      close: async () => {},
    } as unknown as Client;
    const r = new BrowserRouter({
      discover: async () => [A],
      connect: async (_url, timeoutMs) => {
        seen.push(timeoutMs);
        now += 200;
        return client;
      },
      now: () => now,
    });
    await r.callTool(A, 'x', {}, 1000); // connect 1000, call 800
    await r.callTool(A, 'x', {}, 1000); // ping 1000, reconnect 700, call 500
    expect(seen).toEqual([1000, 800, 1000, 700, 500]);
  });
});

/*
 * Value: protects=a session never binds to a profile that took the port mid-open, and no call runs after its deadline;
 * fails_when=the identity is checked only before connect, a joining caller waits on another call's deadline, or an expired call is sent;
 * why_new=pass 2 review (Codex) found both gaps; seam=RouterDeps; no_claim=real network transport
 */
describe('BrowserRouter deadlines and identity', () => {
  test('drops a session that another browser answered while it opened', async () => {
    const ids = [A.id, B.id];
    const opened = fakeClient();
    const r = new BrowserRouter({
      discover: async () => [A, B],
      connect: async () => opened.client,
      instanceIdAt: async () => ids.shift() ?? null,
    });
    await expect(r.callTool(A, 'x', {}, 1000)).rejects.toThrow(/no browser \[aaaa1111\]/);
    expect(opened.state.closed).toBe(1);
    expect(opened.state.calls).toBe(0);
  });

  test('a caller that joins a slow attempt keeps its own deadline', async () => {
    let release: ((client: Client) => void) | undefined;
    const slow = fakeClient();
    const r = new BrowserRouter({
      discover: async () => [A],
      connect: () => new Promise<Client>((resolve) => (release = resolve)),
    });
    const first = r.callTool(A, 'x', {}, 10_000);
    await expect(r.callTool(A, 'x', {}, 20)).rejects.toThrow(/timed out/);
    release?.(slow.client);
    await expect(first).resolves.toMatchObject({ content: [{ text: 'ok' }] });
    expect(slow.state.calls).toBe(1);
  });

  test('a call whose time ran out while connecting is not sent', async () => {
    let now = 0;
    const late = fakeClient();
    const r = new BrowserRouter({
      discover: async () => [A],
      connect: async () => {
        now += 1500;
        return late.client;
      },
      now: () => now,
    });
    await expect(r.callTool(A, 'x', {}, 1000)).rejects.toThrow(/timed out/);
    expect(late.state.calls).toBe(0);
  });
});
