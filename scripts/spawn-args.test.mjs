import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { spawnArgs } from './spawn-args.mjs';

describe('spawnArgs', () => {
  it('runs the binary directly outside Windows', () => {
    assert.deepEqual(spawnArgs(['npx', 'tsc', '--noEmit'], 'linux'), [
      'npx',
      ['tsc', '--noEmit'],
      { shell: false },
    ]);
  });

  it('passes one command line to the shell on Windows', () => {
    assert.deepEqual(spawnArgs(['npx', 'eslint', 'src/**/*.{js,ts}'], 'win32'), [
      'npx eslint src/**/*.{js,ts}',
      [],
      { shell: true },
    ]);
  });

  it('refuses a word cmd.exe would split or expand', () => {
    assert.throws(() => spawnArgs(['npx', 'a b'], 'win32'), /needs quoting/);
    assert.throws(() => spawnArgs(['npx', '%PATH%'], 'win32'), /needs quoting/);
  });
});
