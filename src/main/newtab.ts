import type { Session } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { McpInfo, SearchEngine } from '../shared/types';
import { searchUrl } from './store';

export function registerNewtabProtocol(
  browserSession: Session,
  getSearchEngine: () => SearchEngine,
  getMcp: () => McpInfo,
): void {
  browserSession.protocol.handle('spacebrowser', async (request) => {
    const url = new URL(request.url);
    if (url.hostname !== 'newtab') {
      return new Response('Not found', { status: 404 });
    }
    try {
      const template = readFileSync(join(__dirname, 'newtab.html'), 'utf8');
      const mcp = getMcp();
      const html = template
        .replace('__SEARCH_URL__', JSON.stringify(searchUrl(getSearchEngine())))
        .replace(
          '__BOOTSTRAP__',
          JSON.stringify({
            mcp: mcp.running ? `127.0.0.1:${mcp.port}` : 'MCP starting…',
          }),
        );
      return new Response(html, {
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    } catch (error) {
      return new Response(`New tab page failed: ${String(error)}`, { status: 500 });
    }
  });
}
