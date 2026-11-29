import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

interface BridgeConfig {
  port: number;
  token: string;
}

const APP_NAME = 'SpaceBrowser';
const VERSION = '0.3.0';

function log(message: string): void {
  process.stderr.write(`[spacebrowser-mcp] ${message}\n`);
}

function configDir(): string {
  if (process.env.SPACEBROWSER_USER_DATA) return process.env.SPACEBROWSER_USER_DATA;
  if (process.platform === 'win32') {
    return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), APP_NAME);
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', APP_NAME);
  }
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), APP_NAME);
}

function readConfig(): BridgeConfig | null {
  const path = join(configDir(), 'mcp.json');
  try {
    if (!existsSync(path)) return null;
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<BridgeConfig>;
    if (typeof parsed.port === 'number' && typeof parsed.token === 'string') {
      return { port: parsed.port, token: parsed.token };
    }
  } catch {
    // config may be mid-write; retry later
  }
  return null;
}

async function isHealthy(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!response.ok) return false;
    const body = (await response.json()) as { ok?: boolean; name?: string };
    return body.ok === true && body.name === APP_NAME;
  } catch {
    return false;
  }
}

async function waitForServer(timeoutMs: number): Promise<BridgeConfig> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const config = readConfig();
    if (config && (await isHealthy(config.port))) return config;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  throw new Error(
    `SpaceBrowser did not become ready within ${Math.round(timeoutMs / 1000)}s. Start the app once, then retry.`,
  );
}

function launchApp(): void {
  if (process.env.SPACEBROWSER_NO_AUTOSTART === '1') {
    log('autostart disabled; expecting SpaceBrowser to be running.');
    return;
  }
  const explicit = process.env.SPACEBROWSER_EXE;
  const runningInElectron = Boolean(process.versions.electron);
  const execPath = explicit || (runningInElectron ? process.execPath : '');
  if (!execPath) {
    log('not running inside SpaceBrowser; start the app manually or set SPACEBROWSER_EXE.');
    return;
  }
  const devApp = process.env.SPACEBROWSER_DEV_APP;
  const args = devApp ? [devApp] : [];
  log(`starting ${execPath} ${args.join(' ')}`.trim());
  const child = spawn(execPath, args, {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, SPACEBROWSER_MCP_AUTOSTART: '0' },
  });
  child.unref();
}

export async function runStdioBridge(): Promise<void> {
  let config = readConfig();
  if (!config || !(await isHealthy(config.port))) {
    launchApp();
    config = await waitForServer(30000);
  }

  let client: Client | null = null;
  let toolCount = 0;

  async function connect(): Promise<Client> {
    if (client) return client;
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${config!.port}/mcp`),
      {
        requestInit: {
          headers: { Authorization: `Bearer ${config!.token}` },
        },
      },
    );
    const next = new Client({ name: 'spacebrowser-stdio', version: VERSION });
    await next.connect(transport);
    client = next;
    log(`connected to MCP at 127.0.0.1:${config!.port}`);
    return next;
  }

  await connect();

  const server = new Server(
    { name: 'spacebrowser', version: VERSION },
    {
      capabilities: { tools: {} },
      instructions:
        'SpaceBrowser bridge. Tools control a real desktop browser. Work in agent Spaces; use snapshot before click/fill.',
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const current = await connect();
    const result = await current.listTools();
    toolCount = result.tools.length;
    return result;
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const current = await connect();
    try {
      return (await current.callTool({
        name: request.params.name,
        arguments: request.params.arguments ?? {},
      })) as never;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`tool ${request.params.name} failed: ${message}`);
      client = null;
      try {
        const retry = await connect();
        return (await retry.callTool({
          name: request.params.name,
          arguments: request.params.arguments ?? {},
        })) as never;
      } catch (retryError) {
        const retryMessage = retryError instanceof Error ? retryError.message : String(retryError);
        return {
          content: [{ type: 'text', text: `Error: ${retryMessage}` }],
          isError: true,
        } as never;
      }
    }
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  log(`stdio bridge ready (${toolCount} tools).`);

  const shutdown = () => {
    void server.close().catch(() => undefined);
    process.exit(0);
  };
  process.stdin.on('end', shutdown);
  process.stdin.on('close', shutdown);
}
