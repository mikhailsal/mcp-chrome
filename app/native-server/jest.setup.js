/**
 * Every test file runs with a throwaway home folder, so no test can write the
 * user's real files: native messaging manifests, the instance registry, agent
 * data. Changing process.env.HOME is not enough under Jest: os.homedir() reads
 * the real environment, so the function itself is redirected.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { afterAll } = require('@jest/globals');

const realHomedir = os.homedir;
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-test-home-'));

os.homedir = () => home;
Object.assign(process.env, {
  HOME: home,
  USERPROFILE: home,
  APPDATA: path.join(home, 'AppData', 'Roaming'),
  LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
  XDG_CONFIG_HOME: path.join(home, '.config'),
  XDG_STATE_HOME: path.join(home, '.local', 'state'),
});

afterAll(() => {
  os.homedir = realHomedir;
  fs.rmSync(home, { recursive: true, force: true });
});
