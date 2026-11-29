import { app } from 'electron';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AgentConnection } from '../shared/types';

interface JsonClient {
  id: AgentConnection['id'];
  label: string;
  path: string;
}

function configRoot(): string {
  if (process.platform === 'win32') return process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support');
  return process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
}

function bridgePath(): string {
  if (app.isPackaged) return join(process.resourcesPath, 'mcp', 'bin', 'mcp-stdio.mjs');
  return join(app.getAppPath(), 'bin', 'mcp-stdio.mjs');
}

function executable(name: string): boolean {
  try {
    execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', [name], {
      stdio: 'ignore',
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

function jsonEntry() {
  const environment: Record<string, string> = { SPACEBROWSER_EXE: process.execPath };
  if (!app.isPackaged) environment.SPACEBROWSER_DEV_APP = app.getAppPath();
  return {
    command: 'node',
    args: [bridgePath()],
    env: environment,
  };
}

function jsonPath(client: JsonClient): string {
  return client.path;
}

function writeJsonClient(client: JsonClient): AgentConnection {
  const path = jsonPath(client);
  try {
    let existing: Record<string, any> = {};
    if (existsSync(path)) {
      existing = JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>;
      copyFileSync(path, `${path}.bak`);
    }
    mkdirSync(dirname(path), { recursive: true });
    existing.mcpServers = {
      ...(existing.mcpServers ?? {}),
      spacebrowser: jsonEntry(),
    };
    writeFileSync(path, `${JSON.stringify(existing, null, 2)}\n`, { mode: 0o600 });
    return { id: client.id, label: client.label, configured: true, path, mode: 'stdio' };
  } catch (error) {
    return {
      id: client.id,
      label: client.label,
      configured: false,
      path,
      mode: 'stdio',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function writeOpenCode(path: string): AgentConnection {
  try {
    let existing: Record<string, any> = {};
    if (existsSync(path)) {
      existing = JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>;
      copyFileSync(path, `${path}.bak`);
    }
    mkdirSync(dirname(path), { recursive: true });
    const entry = jsonEntry();
    existing.$schema ??= 'https://opencode.ai/config.json';
    existing.mcp = {
      ...(existing.mcp ?? {}),
      servers: {
        ...(existing.mcp?.servers ?? {}),
        spacebrowser: { type: 'local', command: [entry.command, ...entry.args], environment: entry.env },
      },
    };
    writeFileSync(path, `${JSON.stringify(existing, null, 2)}\n`, { mode: 0o600 });
    return { id: 'opencode', label: 'OpenCode', configured: true, path, mode: 'stdio' };
  } catch (error) {
    return { id: 'opencode', label: 'OpenCode', configured: false, path, mode: 'stdio', error: error instanceof Error ? error.message : String(error) };
  }
}

function writeCodex(path: string): AgentConnection {
  try {
    const entry = jsonEntry();
    let existing = existsSync(path) ? readFileSync(path, 'utf8') : '';
    if (existsSync(path)) copyFileSync(path, `${path}.bak`);
    mkdirSync(dirname(path), { recursive: true });
    if (!/^\[mcp_servers\.spacebrowser\]/m.test(existing)) {
      const command = [entry.command, ...entry.args].map((value) => JSON.stringify(value)).join(', ');
      const env = Object.entries(entry.env).map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join('\n');
      existing = `${existing.trimEnd()}\n\n[mcp_servers.spacebrowser]\ncommand = ${JSON.stringify(entry.command)}\nargs = [${command.split(', ').slice(1).join(', ')}]\n[ mcp_servers.spacebrowser.env ]\n${env}\n`;
      existing = existing.replace('[ mcp_servers.spacebrowser.env ]', '[mcp_servers.spacebrowser.env]');
    }
    writeFileSync(path, existing.replace(/^\n+/, ''), { mode: 0o600 });
    return { id: 'codex', label: 'Codex', configured: true, path, mode: 'stdio' };
  } catch (error) {
    return { id: 'codex', label: 'Codex', configured: false, path, mode: 'stdio', error: error instanceof Error ? error.message : String(error) };
  }
}

export function autoConnectAgents(): AgentConnection[] {
  const root = configRoot();
  const claude: JsonClient = {
    id: 'claude',
    label: 'Claude Desktop / Claude Code',
    path: process.platform === 'win32'
      ? join(root, 'Claude', 'claude_desktop_config.json')
      : join(root, 'Claude', 'claude_desktop_config.json'),
  };
  const cursor: JsonClient = { id: 'cursor', label: 'Cursor', path: join(homedir(), '.cursor', 'mcp.json') };
  const codexPath = join(homedir(), '.codex', 'config.toml');
  const opencodePath = join(root, 'opencode', 'opencode.json');

  return [
    writeJsonClient(claude),
    writeJsonClient(cursor),
    writeCodex(codexPath),
    writeOpenCode(opencodePath),
  ].map((item) => ({ ...item, available: executable(item.id === 'claude' ? 'claude' : item.id) }));
}
