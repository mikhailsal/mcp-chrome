/*
 * Value: protects=list_browsers summary of get_windows_and_tabs, including unreadable and oversized replies;
 * fails_when=a bad reply throws or reports a wrong focus/active tab, or titles are not clipped;
 * why_new=only the happy path ran, via the integration test; seam=none; no_claim=tool wiring
 */
import { describe, expect, test } from '@jest/globals';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { summarizeWindows } from './summary';

const ok = (body: unknown): CallToolResult => ({
  content: [{ type: 'text', text: typeof body === 'string' ? body : JSON.stringify(body) }],
});

describe('summarizeWindows', () => {
  test('returns null for errors, non-text and malformed replies', () => {
    expect(summarizeWindows({ content: [{ type: 'text', text: '{}' }], isError: true })).toBeNull();
    expect(summarizeWindows({ content: [] })).toBeNull();
    expect(
      summarizeWindows({ content: [{ type: 'image', data: '', mimeType: 'image/png' }] }),
    ).toBeNull();
    expect(summarizeWindows(ok('not json'))).toBeNull();
  });

  test('uses the focused window and falls back to the first one', () => {
    const tabs = (title: string) => [{ title, url: 'https://x.test/', active: true }];
    const focused = summarizeWindows(
      ok({ windows: [{ tabs: tabs('first') }, { focused: true, tabs: tabs('second') }] }),
    );
    expect(focused).toMatchObject({ focused: true, windows: 2, activeTab: { title: 'second' } });
    const none = summarizeWindows(ok({ windows: [{ tabs: tabs('first') }] }));
    expect(none).toMatchObject({
      focused: false,
      windows: 1,
      tabs: 0,
      activeTab: { title: 'first' },
    });
  });

  test('handles empty data and clips long titles', () => {
    expect(summarizeWindows(ok({}))).toEqual({
      focused: false,
      windows: 0,
      tabs: 0,
      activeTab: undefined,
    });
    const long = 'x'.repeat(300);
    const summary = summarizeWindows(
      ok({
        windowCount: 1,
        tabCount: 1,
        windows: [{ focused: true, tabs: [{ title: long, url: 7, active: true }] }],
      }),
    );
    expect(summary?.activeTab?.title).toHaveLength(120);
    expect(summary?.activeTab?.title.endsWith('…')).toBe(true);
    expect(summary?.activeTab?.url).toBe('');
  });
});
