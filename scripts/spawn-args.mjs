/**
 * spawnSync arguments for a step. On Windows npx and pnpm are .cmd shims, which
 * Node starts only through a shell, so the words go to cmd.exe as one line.
 */
export function spawnArgs(cmd, platform = process.platform) {
  if (platform !== 'win32') return [cmd[0], cmd.slice(1), { shell: false }];
  const unsafe = cmd.find((word) => /[\s"%&|<>^]/.test(word));
  if (unsafe) throw new Error(`gate: "${unsafe}" needs quoting for cmd.exe`);
  return [cmd.join(' '), [], { shell: true }];
}
