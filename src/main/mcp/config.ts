import { app } from 'electron';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface McpConfig {
  port: number;
  token: string;
}

export const DEFAULT_MCP_PORT = 8765;

export function mcpConfigPath(): string {
  return join(app.getPath('userData'), 'mcp.json');
}

export function createToken(): string {
  return randomBytes(24).toString('hex');
}

export function saveMcpConfig(config: McpConfig): void {
  const dir = app.getPath('userData');
  mkdirSync(dir, { recursive: true });
  writeFileSync(mcpConfigPath(), JSON.stringify(config, null, 2), { mode: 0o600 });
}

export function loadMcpConfig(): McpConfig {
  try {
    if (existsSync(mcpConfigPath())) {
      const parsed = JSON.parse(readFileSync(mcpConfigPath(), 'utf8')) as Partial<McpConfig>;
      if (typeof parsed.port === 'number' && typeof parsed.token === 'string' && parsed.token.length >= 16) {
        return { port: parsed.port, token: parsed.token };
      }
    }
  } catch (error) {
    console.warn('[mcp] could not read config', error);
  }
  const config: McpConfig = {
    port: Number(process.env.SPACEBROWSER_MCP_PORT) || DEFAULT_MCP_PORT,
    token: createToken(),
  };
  saveMcpConfig(config);
  return config;
}
