import { app } from 'electron';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { Server as McpServer } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { McpInfo } from '../../shared/types';
import { createToken, loadMcpConfig, saveMcpConfig, type McpConfig } from './config';
import { createTools, type ToolContext, type ToolResult } from './tools';

const INSTRUCTIONS = `SpaceBrowser is a real desktop browser. You control it through this MCP server.

Core model:
- The user has a "Personal" Space. Do not touch it unless the user explicitly asks.
- You work in agent Spaces. When a tool is called without "space", the default agent Space is used and created automatically.
- Each Space has tabs; tools accept "tab" (tab id like t3, 1-based index, or "active"). Omit it to use the Space's active tab.

Workflow:
1. navigate to a URL (or tab_new with a URL).
2. snapshot to get a compact accessibility-tree view with refs like [e12].
3. click / fill / press_key using those refs. Use selector or text only when a ref is unavailable.
4. snapshot again after the page changes. Refs expire after navigation or a new snapshot.

Screenshots are available for visual checks. Prefer snapshot for reading and acting, because it is cheaper and more reliable than pixel coordinates.`;

const BODY_LIMIT = 8 * 1024 * 1024;

export class McpHttpServer {
  private server: Server | null = null;
  private config: McpConfig;
  private calls = 0;
  private lastCallAt?: number;
  private error?: string;
  private readonly tools;

  constructor(
    context: ToolContext,
    private readonly onInfo: () => void,
  ) {
    this.config = loadMcpConfig();
    this.tools = createTools(context);
  }

  info(): McpInfo {
    return {
      running: !!this.server,
      port: this.config.port,
      endpoint: `http://127.0.0.1:${this.config.port}/mcp`,
      token: this.config.token,
      calls: this.calls,
      lastCallAt: this.lastCallAt,
      error: this.error,
    };
  }

  async start(): Promise<void> {
    if (this.server) return;
    let lastError: unknown;
    for (let offset = 0; offset < 20; offset += 1) {
      const port = this.config.port + offset;
      try {
        await this.listen(port);
        if (port !== this.config.port) {
          this.config.port = port;
          saveMcpConfig(this.config);
        }
        this.error = undefined;
        this.onInfo();
        return;
      } catch (error) {
        lastError = error;
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EADDRINUSE') break;
      }
    }
    this.error = lastError instanceof Error ? lastError.message : String(lastError);
    this.onInfo();
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  private listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', reject);
        server.on('error', (error) => console.error('[mcp] server error', error));
        this.server = server;
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    this.onInfo();
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.start();
  }

  regenerateToken(): string {
    this.config = { ...this.config, token: createToken() };
    saveMcpConfig(this.config);
    this.onInfo();
    return this.config.token;
  }

  private cors(res: ServerResponse): void {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID',
    );
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
  }

  private json(res: ServerResponse, status: number, payload: unknown): void {
    this.cors(res);
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  }

  private authorized(req: IncomingMessage, url: URL): boolean {
    const header = req.headers.authorization ?? '';
    const bearer = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
    const token = bearer || (typeof req.headers['x-spacebrowser-token'] === 'string'
      ? req.headers['x-spacebrowser-token']
      : '') || url.searchParams.get('token') || '';
    const expected = this.config.token;
    if (token.length !== expected.length) return false;
    try {
      return timingSafeEqual(Buffer.from(token), Buffer.from(expected));
    } catch {
      return false;
    }
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.config.port}`);
    this.cors(res);

    const host = (req.headers.host ?? '').toLowerCase();
    if (host && !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) {
      this.json(res, 403, {
        jsonrpc: '2.0',
        error: { code: -32003, message: 'Invalid Host header. SpaceBrowser only accepts local connections.' },
        id: null,
      });
      return;
    }

    if (url.pathname === '/health') {
      this.json(res, 200, {
        ok: true,
        name: 'SpaceBrowser',
        version: app.getVersion(),
        mcp: this.server ? 'ready' : 'stopped',
      });
      return;
    }

    if (url.pathname !== '/mcp') {
      this.json(res, 404, { error: 'Not found' });
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method !== 'POST') {
      this.json(res, 405, {
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Use POST for MCP requests (stateless Streamable HTTP).' },
        id: null,
      });
      return;
    }

    if (!this.authorized(req, url)) {
      this.json(res, 401, {
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Invalid or missing SpaceBrowser MCP token.' },
        id: null,
      });
      return;
    }

    const body = await this.readBody(req);
    if (body === null) {
      this.json(res, 413, {
        jsonrpc: '2.0',
        error: { code: -32002, message: 'Request body too large.' },
        id: null,
      });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(body || '{}');
    } catch {
      this.json(res, 400, {
        jsonrpc: '2.0',
        error: { code: -32700, message: 'Invalid JSON body.' },
        id: null,
      });
      return;
    }

    this.calls += 1;
    this.lastCallAt = Date.now();
    this.onInfo();

    const server = this.buildMcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    res.on('close', () => {
      void transport.close().catch(() => undefined);
      void server.close().catch(() => undefined);
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, parsed);
    } catch (error) {
      console.error('[mcp] request failed', error);
      if (!res.headersSent) {
        this.json(res, 500, {
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal error' },
          id: null,
        });
      }
    }
  }

  private readBody(req: IncomingMessage): Promise<string | null> {
    return new Promise((resolve) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > BODY_LIMIT) {
          resolve(null);
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', () => resolve(''));
    });
  }

  private buildMcpServer(): McpServer {
    const server = new McpServer(
      { name: 'spacebrowser', version: app.getVersion() },
      { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
    );

    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: this.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      })),
    }));

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const tool = this.tools.find((item) => item.name === request.params.name);
      if (!tool) {
        return {
          content: [{ type: 'text' as const, text: `Unknown tool: ${request.params.name}` }],
          isError: true,
        };
      }
      try {
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Tool "${tool.name}" timed out after 120 seconds.`)),
            120000,
          );
        });
        let result: ToolResult;
        try {
          result = await Promise.race([
            tool.handler(request.params.arguments ?? {}),
            timeout,
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
        const content: Array<
          { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
        > = [{ type: 'text', text: result.text }];
        if (result.image) {
          content.push({ type: 'image', data: result.image.data, mimeType: result.image.mimeType });
        }
        return { content };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          content: [{ type: 'text' as const, text: `Error: ${message}` }],
          isError: true,
        };
      }
    });

    return server;
  }
}
