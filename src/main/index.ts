import { app, Menu, protocol, session } from 'electron';
import type { AgentConnection, McpInfo } from '../shared/types';
import { autoConnectAgents } from './agent-connect';
import { Automation } from './automation/engine';
import { registerIpc } from './ipc';
import { runStdioBridge } from './mcp/bridge';
import { McpHttpServer } from './mcp/server';
import { registerNewtabProtocol } from './newtab';
import { SpaceManager } from './spaces';
import { Store } from './store';
import { UpdateManager } from './updater';

app.setName('SpaceBrowser');
app.setAppUserModelId('app.spacebrowser');

if (process.env.SPACEBROWSER_USER_DATA) {
  app.setPath('userData', process.env.SPACEBROWSER_USER_DATA);
}
if (process.env.SPACEBROWSER_TEST === '1') {
  app.commandLine.appendSwitch('no-sandbox');
  app.commandLine.appendSwitch('disable-gpu');
}

const bridgeMode = process.argv.includes('--mcp-stdio');

if (bridgeMode) {
  void runStdioBridge().catch((error) => {
    console.error('[spacebrowser-mcp]', error);
    process.exit(1);
  });
} else {
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    protocol.registerSchemesAsPrivileged([
      {
        scheme: 'spacebrowser',
        privileges: { standard: true, secure: true, supportFetchAPI: true },
      },
    ]);

    let spaces: SpaceManager | undefined;
    let mcp: McpHttpServer | undefined;
    let updater: UpdateManager | undefined;

    app.on('second-instance', () => {
      if (!spaces) return;
      if (spaces.window.isMinimized()) spaces.window.restore();
      spaces.window.show();
      spaces.window.focus();
    });

    app.whenReady().then(async () => {
      Menu.setApplicationMenu(null);
      const store = new Store();

      const placeholder = (): McpInfo => ({
        running: false,
        port: 0,
        endpoint: '',
        token: '',
        calls: 0,
      });
      registerNewtabProtocol(
        session.fromPartition('persist:main'),
        () => store.settings.get().searchEngine,
        () => mcp?.info() ?? placeholder(),
      );

      spaces = new SpaceManager(store);
      const automation = new Automation(spaces);
      let connections: AgentConnection[] = [];

      mcp = new McpHttpServer(
        {
          spaces,
          automation,
          store,
          mcpInfo: () => mcp?.info() ?? placeholder(),
        },
        () => spaces?.broadcast(),
      );
      spaces.setMcpProvider(() => mcp?.info() ?? placeholder());
      spaces.setConnectionProvider(() => connections);
      updater = new UpdateManager(() => spaces?.window);
      registerIpc(spaces, mcp, updater);
      updater.start();

      try {
        await mcp.start();
      } catch (error) {
        console.error('[mcp] failed to start', error);
      }
      if (store.settings.get().autoConnectAgents) {
        connections = autoConnectAgents();
        spaces.setConnectionProvider(() => connections);
      }
      spaces.broadcast();

      app.on('before-quit', () => {
        updater?.stop();
        spaces?.dispose();
        void mcp?.stop();
      });
    });

    app.on('window-all-closed', () => {
      app.quit();
    });

    process.on('uncaughtException', (error) => {
      console.error('[spacebrowser] uncaught exception', error);
    });
  }
}
