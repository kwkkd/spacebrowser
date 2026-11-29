import { ipcMain } from 'electron';
import type { Command } from '../shared/types';
import type { SpaceManager } from './spaces';
import type { McpHttpServer } from './mcp/server';
import type { UpdateManager } from './updater';

const ALLOWED_TYPES = new Set([
  'window',
  'space',
  'tab',
  'nav',
  'overlay',
  'bookmark',
  'history',
  'downloads',
  'mcp',
  'update',
  'auth',
  'settings',
  'external',
  'data',
  'app',
  'find',
  'zoom',
  'tabmenu',
]);

export function registerIpc(spaces: SpaceManager, mcp: McpHttpServer, updater: UpdateManager): void {
  ipcMain.handle('sb:get-state', () => spaces.uiState());

  ipcMain.handle('sb:cmd', async (event, raw: unknown) => {
    if (event.sender !== spaces.window.webContents) throw new Error('Unauthorized renderer');
    const command = raw as Command;
    if (!command || typeof command !== 'object' || !ALLOWED_TYPES.has(command.type)) {
      throw new Error('Invalid command');
    }
    if (command.type === 'mcp') {
      if (command.action === 'restart') await mcp.restart();
      if (command.action === 'newToken') mcp.regenerateToken();
      spaces.broadcast();
      return mcp.info();
    }
    if (command.type === 'update') {
      await updater.check();
      return true;
    }
    return spaces.handleCommand(command);
  });
}
