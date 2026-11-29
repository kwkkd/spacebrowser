import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const build = spawn(process.execPath, ['scripts/build.mjs'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: 'development' },
});

build.on('exit', (code) => {
  if (code !== 0) process.exit(code ?? 1);
  const electron = spawn(process.execPath, ['node_modules/electron/cli.js', '.'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'development', SPACEBROWSER_DEV: '1' },
  });
  electron.on('exit', (electronCode) => process.exit(electronCode ?? 0));
});
