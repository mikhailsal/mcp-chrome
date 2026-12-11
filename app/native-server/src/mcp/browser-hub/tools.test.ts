import { describe, expect, test } from '@jest/globals';
import { RoutingError } from './router';
import { splitBrowserArg } from './tools';

describe('splitBrowserArg', () => {
  test('takes the browser out of the tool arguments', () => {
    expect(splitBrowserArg({ browser: 'Work', url: 'https://x.test/' })).toEqual({
      browser: 'Work',
      rest: { url: 'https://x.test/' },
    });
  });

  test('a missing or null browser leaves the choice to the router', () => {
    expect(splitBrowserArg({ url: 'u' })).toEqual({ rest: { url: 'u' } });
    expect(splitBrowserArg({ browser: null, url: 'u' })).toEqual({ rest: { url: 'u' } });
  });

  test('a malformed browser is an error, never the default browser', () => {
    for (const browser of ['', '  ', 42, {}]) {
      expect(() => splitBrowserArg({ browser })).toThrow(RoutingError);
    }
  });
});
