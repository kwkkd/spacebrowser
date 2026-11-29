import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

const production = process.env.NODE_ENV !== 'development';
const logLevel = 'info';

await rm('dist', { recursive: true, force: true });
await mkdir('dist/main', { recursive: true });
await mkdir('dist/preload', { recursive: true });
await mkdir('dist/renderer', { recursive: true });

const common = {
  bundle: true,
  logLevel,
  sourcemap: production ? false : 'inline',
  define: {
    'process.env.NODE_ENV': JSON.stringify(production ? 'production' : 'development'),
  },
};

await build({
  ...common,
  entryPoints: ['src/main/index.ts'],
  outfile: 'dist/main/index.js',
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', '@modelcontextprotocol/sdk', '@modelcontextprotocol/sdk/*', 'zod'],
});

await build({
  ...common,
  entryPoints: ['src/main/mcp/bridge.ts'],
  outfile: 'dist/mcp-stdio.js',
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: [],
});

await build({
  ...common,
  entryPoints: ['src/preload/index.ts'],
  outfile: 'dist/preload/index.js',
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
});

await build({
  ...common,
  entryPoints: ['src/renderer/main.tsx'],
  outfile: 'dist/renderer/app.js',
  platform: 'browser',
  format: 'iife',
  target: 'chrome140',
  jsx: 'automatic',
  minify: production,
  loader: { '.css': 'css' },
  define: { 'process.env.NODE_ENV': JSON.stringify(production ? 'production' : 'development') },
});

await cp('src/renderer/index.html', 'dist/renderer/index.html');
await cp('src/main/newtab.html', 'dist/main/newtab.html');

console.log('\nBuild complete: dist/');
