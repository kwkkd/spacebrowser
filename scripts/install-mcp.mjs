#!/usr/bin/env node
/**
 * Registers SpaceBrowser as an MCP server in a client config file.
 *
 * Usage:
 *   node scripts/install-mcp.mjs                  # print config snippets
 *   node scripts/install-mcp.mjs --client claude  # merge into Claude Desktop config
 *   node scripts/install-mcp.mjs --client cursor  # merge into Cursor config
 *   node scripts/install-mcp.mjs --client opencode # merge into OpenCode config
 *   node scripts/install-mcp.mjs --write ./mcp.json
 *   node scripts/install-mcp.mjs --http           # use the HTTP endpoint instead of stdio
 *   node scripts/install-mcp.mjs --exe /path/to/SpaceBrowser
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);

function arg(name, fallback = '') {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] && !args[index + 1].startsWith('--') ? args[index + 1] : fallback;
}

const useHttp = args.includes('--http');
const client = arg('client');
const explicitWrite = arg('write');
const explicitExe = arg('exe');

function configDir() {
  if (process.env.SPACEBROWSER_USER_DATA) return process.env.SPACEBROWSER_USER_DATA;
  if (process.platform === 'win32') {
    return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'SpaceBrowser');
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'SpaceBrowser');
  }
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'SpaceBrowser');
}

function readServerConfig() {
  const path = join(configDir(), 'mcp.json');
  if (!existsSync(path)) {
    console.error(`Could not find ${path}.`);
    console.error('Start SpaceBrowser once so it can create the MCP token, then run this script again.');
    process.exit(1);
  }
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof parsed.port !== 'number' || typeof parsed.token !== 'string') {
    console.error(`${path} is missing "port" or "token". Start SpaceBrowser again.`);
    process.exit(1);
  }
  return { path, ...parsed };
}

function defaultExe() {
  if (process.platform === 'win32') {
    return join(process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'), 'Programs', 'SpaceBrowser', 'SpaceBrowser.exe');
  }
  if (process.platform === 'darwin') return '/Applications/SpaceBrowser.app/Contents/MacOS/SpaceBrowser';
  return '/opt/SpaceBrowser/spacebrowser';
}

function bridgePath() {
  const packaged = join(process.resourcesPath ?? '', 'mcp', 'bin', 'mcp-stdio.mjs');
  if (process.resourcesPath && existsSync(packaged)) return packaged;
  return join(root, 'bin', 'mcp-stdio.mjs');
}

function clientConfigPath() {
  if (explicitWrite) return resolve(explicitWrite);
  if (client === 'claude') {
    if (process.platform === 'win32') {
      return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json');
    }
    if (process.platform === 'darwin') {
      return join(homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
    }
    return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'Claude', 'claude_desktop_config.json');
  }
  if (client === 'cursor') return join(homedir(), '.cursor', 'mcp.json');
  if (client === 'opencode') {
    if (process.platform === 'win32') {
      return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'opencode', 'opencode.json');
    }
    if (process.platform === 'darwin') {
      return join(homedir(), 'Library', 'Application Support', 'opencode', 'opencode.json');
    }
    return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'opencode', 'opencode.json');
  }
  return '';
}

const server = readServerConfig();
const endpoint = `http://127.0.0.1:${server.port}/mcp`;

const entry = useHttp
  ? { url: endpoint, headers: { Authorization: `Bearer ${server.token}` } }
  : {
      command: 'node',
      args: [bridgePath()],
      env: { SPACEBROWSER_EXE: explicitExe || defaultExe() },
    };

const snippet = client === 'opencode'
  ? JSON.stringify({
      $schema: 'https://opencode.ai/config.json',
      mcp: {
        servers: {
          spacebrowser: useHttp
            ? { type: 'remote', url: endpoint, oauth: false, headers: { Authorization: `Bearer ${server.token}` } }
            : {
                type: 'local',
                command: [entry.command, ...entry.args],
                environment: entry.env,
              },
        },
      },
    }, null, 2)
  : JSON.stringify({ mcpServers: { spacebrowser: entry } }, null, 2);

const target = clientConfigPath();
if (!target) {
  console.log('SpaceBrowser MCP configuration\n');
  console.log(`Endpoint: ${endpoint}`);
  console.log(`Token:    ${server.token}\n`);
  console.log('Add this to your MCP client config (Claude Desktop, Cursor, Windsurf, ...):\n');
  console.log(snippet);
  console.log('\nTips:');
  console.log('  --client claude   merge into the Claude Desktop config automatically');
  console.log('  --client cursor   merge into ~/.cursor/mcp.json automatically');
  console.log('  --client opencode merge into ~/.config/opencode/opencode.json automatically');
  console.log('  --http            use the streamable HTTP endpoint instead of the stdio bridge');
  process.exit(0);
}

let existing = {};
if (existsSync(target)) {
  try {
    existing = JSON.parse(readFileSync(target, 'utf8'));
  } catch {
    console.error(`${target} is not valid JSON; fix it first.`);
    process.exit(1);
  }
  copyFileSync(target, `${target}.bak`);
}
mkdirSync(dirname(target), { recursive: true });
if (client === 'opencode') {
  existing.$schema ??= 'https://opencode.ai/config.json';
  existing.mcp = { ...(existing.mcp ?? {}), servers: { ...(existing.mcp?.servers ?? {}), spacebrowser: useHttp
    ? { type: 'remote', url: endpoint, oauth: false, headers: { Authorization: `Bearer ${server.token}` } }
    : { type: 'local', command: [entry.command, ...entry.args], environment: entry.env } } };
} else {
  existing.mcpServers = { ...(existing.mcpServers ?? {}), spacebrowser: entry };
}
writeFileSync(target, `${JSON.stringify(existing, null, 2)}\n`);
console.log(`Registered "spacebrowser" in ${target}`);
console.log('Restart your MCP client, then ask the agent to call browser_status.');
