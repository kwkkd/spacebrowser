#!/usr/bin/env node
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let bridge;
try {
  bridge = require(resolve(root, 'dist/mcp-stdio.js'));
} catch (error) {
  console.error('[spacebrowser-mcp] Build the app first: npm run build');
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

bridge.runStdioBridge().catch((error) => {
  console.error('[spacebrowser-mcp]', error);
  process.exit(1);
});
