import { afterEach, describe, expect, test } from '@jest/globals';
import * as os from 'os';
import * as path from 'path';
import { getInstancesDir, getStateDir, STATE_DIR_ENV } from './paths';

/*
 * Value: protects=host and MCP bridge resolve the same per-user state dir on each platform, so the bridge finds hosts;
 * fails_when=an XDG/LOCALAPPDATA/macOS branch or the CHROME_MCP_STATE_DIR override changes, splitting writer and reader;
 * why_new=only the override was exercised, via other suites; seam=none; no_claim=real filesystem access
 */
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
const envKeys = [STATE_DIR_ENV, 'XDG_STATE_HOME', 'LOCALAPPDATA'];
const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));

function setPlatform(value: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { ...realPlatform, value });
}

afterEach(() => {
  Object.defineProperty(process, 'platform', realPlatform);
  for (const k of envKeys) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

describe('getStateDir', () => {
  const home = () => os.homedir();

  test('the override wins on every platform', () => {
    process.env[STATE_DIR_ENV] = path.join('x', 'state');
    setPlatform('win32');
    expect(getStateDir()).toBe(path.join('x', 'state'));
    expect(getInstancesDir()).toBe(path.join('x', 'state', 'instances'));
  });

  test('Linux uses XDG_STATE_HOME, else ~/.local/state', () => {
    delete process.env[STATE_DIR_ENV];
    setPlatform('linux');
    process.env.XDG_STATE_HOME = path.join('xdg', 'state');
    expect(getStateDir()).toBe(path.join('xdg', 'state', 'mcp-chrome-bridge'));
    delete process.env.XDG_STATE_HOME;
    expect(getStateDir()).toBe(path.join(home(), '.local', 'state', 'mcp-chrome-bridge'));
  });

  test('macOS uses Application Support', () => {
    delete process.env[STATE_DIR_ENV];
    setPlatform('darwin');
    expect(getStateDir()).toBe(
      path.join(home(), 'Library', 'Application Support', 'mcp-chrome-bridge'),
    );
  });

  test('Windows uses LOCALAPPDATA, else AppData/Local', () => {
    delete process.env[STATE_DIR_ENV];
    setPlatform('win32');
    process.env.LOCALAPPDATA = path.join('local', 'app');
    expect(getStateDir()).toBe(path.join('local', 'app', 'mcp-chrome-bridge'));
    delete process.env.LOCALAPPDATA;
    expect(getStateDir()).toBe(path.join(home(), 'AppData', 'Local', 'mcp-chrome-bridge'));
  });
});
