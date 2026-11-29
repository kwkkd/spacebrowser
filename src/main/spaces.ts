import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  powerSaveBlocker,
  session,
  shell,
  WebContentsView,
  type Input,
  type WebContents,
} from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import type {
  AgentConnection,
  Command,
  DownloadInfo,
  McpInfo,
  SpaceInfo,
  TabInfo,
  UIState,
} from '../shared/types';
import { HEADER_HEIGHT, NEWTAB_URL } from '../shared/types';
import { normalizeUrl, Store } from './store';

export type RefEntry =
  | {
      kind: 'cdp';
      backendNodeId: number;
      frameId?: string;
      role: string;
      name: string;
      generation: number;
    }
  | {
      kind: 'frame';
      frameTreeNodeId: number;
      refAttr: string;
      role: string;
      name: string;
      generation: number;
    };

export interface ConsoleEntry {
  level: string;
  message: string;
  at: number;
}

export interface Tab {
  id: string;
  spaceId: string;
  view: WebContentsView;
  title: string;
  url: string;
  favicon?: string;
  loading: boolean;
  error?: string;
  refs: Map<string, RefEntry>;
  generation: number;
  consoleLogs: ConsoleEntry[];
  isShown?: () => boolean;
  lastLayout?: { width: number; height: number };
  lastVisible?: boolean;
}

export interface Space {
  id: string;
  name: string;
  kind: 'personal' | 'agent';
  color: string;
  tabs: Tab[];
  activeTabId: string | null;
  busy: boolean;
  lastAction?: string;
}

const AGENT_COLORS = ['#6366f1', '#8b5cf6', '#0ea5e9', '#14b8a6', '#f59e0b', '#ec4899'];

const ALLOWED_PERMISSIONS = new Set([
  'clipboard-read',
  'clipboard-sanitized-write',
  'fullscreen',
  'pointerLock',
]);

function chromeUserAgent(): string {
  const chrome = process.versions.chrome ?? '140.0.0.0';
  let platform = 'X11; Linux x86_64';
  if (process.platform === 'win32') platform = 'Windows NT 10.0; Win64; x64';
  if (process.platform === 'darwin') platform = 'Macintosh; Intel Mac OS X 10_15_7';
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

function isGoogleAuthPage(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' &&
      (parsed.hostname === 'accounts.google.com' || parsed.hostname.endsWith('.accounts.google.com'));
  } catch {
    return false;
  }
}

function sanitizeFilename(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
  return cleaned || 'download';
}

function uniquePath(dir: string, filename: string): string {
  const ext = extname(filename);
  const base = ext ? filename.slice(0, -ext.length) : filename;
  let candidate = join(dir, filename);
  let counter = 1;
  while (existsSync(candidate)) {
    candidate = join(dir, `${base} (${counter})${ext}`);
    counter += 1;
  }
  return candidate;
}

export class SpaceManager {
  readonly window: BrowserWindow;
  readonly spaces = new Map<string, Space>();
  readonly tabs = new Map<string, Tab>();
  readonly downloads = new Map<string, DownloadInfo>();
  activeSpaceId: string | null = null;
  overlayVisible = false;
  private lastAgentSpaceId: string | null = null;
  private spaceCounter = 0;
  private tabCounter = 0;
  private readonly recentlyClosed: Array<{ spaceId: string; url: string; title: string; closedAt: number }> = [];
  private broadcastTimer?: NodeJS.Timeout;
  private sessionTimer?: NodeJS.Timeout;
  private gamingPowerSaveId: number | null = null;
  private cheatBuffer = '';
  private cheatResetTimer?: NodeJS.Timeout;
  private mcpProvider: () => McpInfo = () => ({
    running: false,
    port: 0,
    endpoint: '',
    token: '',
    calls: 0,
  });
  private connectionProvider: () => AgentConnection[] = () => [];

  constructor(private readonly store: Store) {
    this.window = new BrowserWindow({
      width: 1440,
      height: 920,
      minWidth: 940,
      minHeight: 600,
      show: false,
      frame: false,
      backgroundColor: '#f4f4f6',
      title: 'SpaceBrowser',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });

    this.configureSession();
    this.window.on('resize', () => this.layout());
    this.window.on('maximize', () => this.broadcast());
    this.window.on('unmaximize', () => this.broadcast());
    this.window.webContents.on('before-input-event', (_event, input) => {
      if (this.handleShortcut(input)) return;
    });
    this.window.on('enter-html-full-screen', () => this.broadcast());
    this.window.on('leave-html-full-screen', () => this.broadcast());

    const personal = this.createSpace('Personal', 'personal');
    this.activeSpaceId = personal.id;
    this.restorePersonalTabs(personal);
    this.applyGamingMode(this.store.settings.get().gamingMode);

    this.window.once('ready-to-show', () => this.window.show());
    void this.window.loadFile(join(__dirname, '../renderer/index.html'));
  }

  setMcpProvider(provider: () => McpInfo): void {
    this.mcpProvider = provider;
  }

  setConnectionProvider(provider: () => AgentConnection[]): void {
    this.connectionProvider = provider;
  }

  private applyGamingMode(enabled: boolean): void {
    if (enabled && this.gamingPowerSaveId === null) {
      this.gamingPowerSaveId = powerSaveBlocker.start('prevent-display-sleep');
    } else if (!enabled && this.gamingPowerSaveId !== null) {
      if (powerSaveBlocker.isStarted(this.gamingPowerSaveId)) powerSaveBlocker.stop(this.gamingPowerSaveId);
      this.gamingPowerSaveId = null;
    }
  }

  private configureSession(): void {
    const ses = session.fromPartition('persist:main');
    ses.setUserAgent(chromeUserAgent());
    ses.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(ALLOWED_PERMISSIONS.has(permission));
    });
    ses.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));

    ses.on('will-download', (_event, item) => {
      const dir = app.getPath('downloads');
      mkdirSync(dir, { recursive: true });
      const savePath = uniquePath(dir, sanitizeFilename(item.getFilename()));
      item.setSavePath(savePath);

      const info: DownloadInfo = {
        id: randomUUID(),
        filename: item.getFilename(),
        path: savePath,
        url: item.getURL(),
        state: 'progressing',
        receivedBytes: 0,
        totalBytes: item.getTotalBytes(),
        startedAt: Date.now(),
      };
      this.downloads.set(info.id, info);

      item.on('updated', (_e, state) => {
        info.receivedBytes = item.getReceivedBytes();
        info.totalBytes = item.getTotalBytes();
        if (state === 'interrupted') info.state = 'interrupted';
        this.broadcast();
      });
      item.once('done', (_e, state) => {
        info.state = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted';
        info.receivedBytes = item.getReceivedBytes();
        this.broadcast();
      });
      this.broadcast();
    });
  }

  private restorePersonalTabs(space: Space): void {
    const saved = this.store.getSession();
    const urls = saved.personalTabs.filter((url) => typeof url === 'string' && url.length > 0);
    const initial = urls.length > 0 ? urls : [NEWTAB_URL];
    const tabs = initial.map((url) => this.createTab(space.id, url, { activate: false }));
    const index = Math.min(Math.max(saved.activeIndex, 0), tabs.length - 1);
    space.activeTabId = tabs[index]?.id ?? null;
    this.layout();
  }

  private chromePreferences(): Electron.WebPreferences {
    return {
      partition: 'persist:main',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: false,
      autoplayPolicy: 'user-gesture-required',
    };
  }

  createSpace(name?: string, kind: 'personal' | 'agent' = 'agent'): Space {
    this.spaceCounter += 1;
    const id = kind === 'personal' ? 'personal' : `s${this.spaceCounter}`;
    let resolvedName = name?.trim();
    if (!resolvedName) {
      const agentCount = [...this.spaces.values()].filter((space) => space.kind === 'agent').length;
      resolvedName = agentCount === 0 ? 'Agent' : `Agent ${agentCount + 1}`;
    }
    const color =
      kind === 'personal'
        ? '#64748b'
        : AGENT_COLORS[(this.spaceCounter - 1) % AGENT_COLORS.length];

    const space: Space = {
      id,
      name: resolvedName,
      kind,
      color,
      tabs: [],
      activeTabId: null,
      busy: false,
    };
    this.spaces.set(id, space);
    if (kind === 'agent') this.lastAgentSpaceId = id;
    if (kind === 'agent') this.createTab(id, NEWTAB_URL, { activate: true });
    this.broadcast();
    return space;
  }

  createTab(spaceId: string, url?: string, opts: { activate?: boolean } = {}): Tab {
    const space = this.spaces.get(spaceId);
    if (!space) throw new Error(`Unknown space: ${spaceId}`);

    this.tabCounter += 1;
    const view = new WebContentsView({ webPreferences: this.chromePreferences() });
    view.setBackgroundColor('#ffffff');
    const tab: Tab = {
      id: `t${this.tabCounter}`,
      spaceId,
      view,
      title: '새 탭',
      url: url ?? NEWTAB_URL,
      loading: false,
      refs: new Map(),
      generation: 0,
      consoleLogs: [],
    };
    tab.isShown = () => this.isTabShown(tab);
    this.tabs.set(tab.id, tab);
    space.tabs.push(tab);
    this.window.contentView.addChildView(view);
    this.wireTab(tab);

    if (opts.activate !== false) {
      space.activeTabId = tab.id;
      if (space.kind === 'agent' && this.activeSpaceId === space.id) {
        // keep the user's view where it is
      }
    }
    this.layout();
    this.broadcast();
    void this.loadTab(tab, url ?? NEWTAB_URL);
    return tab;
  }

  async loadTab(tab: Tab, url: string, timeoutMs = 45000): Promise<void> {
    const target = normalizeUrl(url, this.store.settings.get().searchEngine);
    tab.error = undefined;
    tab.loading = true;
    this.broadcast();
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        tab.view.webContents.loadURL(target),
        new Promise<void>((resolve) => {
          timeout = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/ERR_ABORTED/.test(message)) {
        tab.error = message;
      }
    } finally {
      if (timeout) clearTimeout(timeout);
      tab.loading = tab.view.webContents.isLoading();
      this.refreshTabMeta(tab);
      this.broadcast();
      this.saveSessionSoon();
    }
  }

  private wireTab(tab: Tab): void {
    const wc = tab.view.webContents;

    wc.on('did-start-navigation', (_event, _url, _isInPlace, isMainFrame) => {
      if (!isMainFrame) return;
      tab.generation += 1;
      tab.refs.clear();
      tab.error = undefined;
    });

    wc.on('did-start-loading', () => {
      tab.loading = true;
      tab.error = undefined;
      this.layout();
      this.broadcast();
    });

    wc.on('did-stop-loading', () => {
      tab.loading = false;
      this.refreshTabMeta(tab);
      if (/^https?:/i.test(tab.url)) {
        this.store.recordHistory(tab.url, tab.title);
        this.store.updateHistoryTitle(tab.url, tab.title);
      }
      this.broadcast();
      this.saveSessionSoon();
      void this.autofillLogin(tab);
    });

    wc.on('did-navigate', (_event, url) => {
      tab.url = url;
      tab.error = undefined;
      this.refreshTabMeta(tab);
      if (/^https?:/i.test(url)) this.store.recordHistory(url, tab.title);
      this.broadcast();
      this.saveSessionSoon();
    });

    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (!isMainFrame) return;
      tab.url = url;
      this.refreshTabMeta(tab);
      this.broadcast();
      this.saveSessionSoon();
    });

    wc.on('page-title-updated', (_event, title) => {
      tab.title = title || tab.title;
      this.store.updateHistoryTitle(tab.url, title);
      this.broadcast();
    });

    wc.on('page-favicon-updated', (_event, favicons) => {
      if (favicons.length > 0) tab.favicon = favicons[0];
      this.broadcast();
    });

    wc.on('found-in-page', (_event, result) => {
      if (tab.id !== this.activeSpace?.activeTabId) return;
      this.window.webContents.send('sb:event', {
        type: 'find-result',
        matches: result.matches,
        activeMatch: result.activeMatchOrdinal,
      });
    });

    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      tab.error = `${errorDescription} (${errorCode})`;
      tab.loading = false;
      this.layout();
      this.broadcast();
    });

    wc.on('render-process-gone', (_event, details) => {
      tab.error = `Page process exited: ${details.reason}`;
      tab.loading = false;
      this.broadcast();
    });

    wc.on('console-message', (...args: unknown[]) => {
      let level = 'log';
      let message = '';
      const second = args[1] as unknown;
      if (second && typeof second === 'object' && 'message' in (second as object)) {
        const details = second as { level?: string; message?: string };
        level = details.level ?? 'log';
        message = details.message ?? '';
      } else {
        level = String(args[1] ?? 'log');
        message = String(args[2] ?? '');
      }
      if (!message) return;
      tab.consoleLogs.push({ level, message, at: Date.now() });
      if (tab.consoleLogs.length > 200) tab.consoleLogs.shift();
    });

    wc.setWindowOpenHandler(({ url, disposition }) => {
      // Google sign-in relies on window.opener to return the authentication
      // result. Converting this popup into a detached tab breaks OAuth.
      // Allow only Google's account-auth popup; unrelated popups stay under
      // SpaceBrowser's controlled-tab policy below.
      if (isGoogleAuthPage(tab.url) || isGoogleAuthPage(url)) {
        return { action: 'allow' };
      }
      if (/^(https?:|spacebrowser:)/i.test(url)) {
        const foreground = tab.spaceId !== 'personal' || disposition === 'foreground-tab';
        this.createTab(tab.spaceId, url, { activate: foreground });
      }
      return { action: 'deny' };
    });

    wc.on('will-attach-webview', (event) => event.preventDefault());

    wc.on('before-input-event', (_event, input) => {
      this.handleShortcut(input);
    });
  }

  refreshTabMeta(tab: Tab): void {
    const wc = tab.view.webContents;
    tab.url = wc.getURL() || tab.url;
    const title = wc.getTitle();
    if (title) tab.title = title;
  }

  private tabInfo(tab: Tab): TabInfo {
    const nav = tab.view.webContents.navigationHistory;
    return {
      id: tab.id,
      title: tab.title || tab.url,
      url: tab.url,
      favicon: tab.favicon,
      loading: tab.loading,
      canGoBack: nav ? nav.canGoBack() : false,
      canGoForward: nav ? nav.canGoForward() : false,
      zoom: tab.view.webContents.getZoomFactor(),
      error: tab.error,
    };
  }

  private spaceInfo(space: Space): SpaceInfo {
    return {
      id: space.id,
      name: space.name,
      kind: space.kind,
      color: space.color,
      tabs: space.tabs.map((tab) => this.tabInfo(tab)),
      activeTabId: space.activeTabId,
      busy: space.busy,
      lastAction: space.lastAction,
    };
  }

  get personalSpace(): Space {
    const space = this.spaces.get('personal');
    if (!space) throw new Error('Personal space is missing');
    return space;
  }

  get activeSpace(): Space | null {
    return this.activeSpaceId ? this.spaces.get(this.activeSpaceId) ?? null : null;
  }

  isTabShown(tab: Tab): boolean {
    const active = this.activeSpace;
    return (
      !this.overlayVisible &&
      !!active &&
      tab.spaceId === active.id &&
      tab.id === active.activeTabId &&
      !this.window.isMinimized()
    );
  }

  findSpace(ref?: string): Space | undefined {
    if (!ref || ref === 'active') return this.activeSpace ?? undefined;
    if (ref === 'personal') return this.spaces.get('personal');
    const direct = this.spaces.get(ref);
    if (direct) return direct;
    const lower = ref.toLowerCase();
    return [...this.spaces.values()].find(
      (space) => space.id.toLowerCase() === lower || space.name.toLowerCase() === lower,
    );
  }

  resolveSpace(ref?: string, create = true): Space | undefined {
    if (ref && ref !== 'agent' && ref !== 'default') {
      return this.findSpace(ref);
    }
    const last = this.lastAgentSpaceId ? this.spaces.get(this.lastAgentSpaceId) : undefined;
    if (last) return last;
    const existing = [...this.spaces.values()].find((space) => space.kind === 'agent');
    if (existing) return existing;
    return create ? this.createSpace('Agent', 'agent') : undefined;
  }

  resolveTab(space: Space, ref?: string | number, create = true): Tab | undefined {
    if (ref === undefined || ref === null || ref === 'active') {
      const active = space.activeTabId ? this.tabs.get(space.activeTabId) : undefined;
      if (active) return active;
      if (!create) return undefined;
      return this.createTab(space.id, NEWTAB_URL, { activate: true });
    }
    if (typeof ref === 'number' || /^\d+$/.test(String(ref))) {
      const index = Number(ref) - 1;
      const tab = space.tabs[index];
      if (tab) return tab;
      throw new Error(`Tab ${ref} does not exist in space "${space.name}" (1-${space.tabs.length})`);
    }
    const id = String(ref);
    const direct = this.tabs.get(id);
    if (direct && direct.spaceId === space.id) return direct;
    const byTitle = space.tabs.find((tab) => tab.title.toLowerCase().includes(id.toLowerCase()));
    if (byTitle) return byTitle;
    throw new Error(`Tab "${ref}" not found in space "${space.name}"`);
  }

  setActiveTab(spaceId: string, tabId: string, showSpace = true): void {
    const space = this.spaces.get(spaceId);
    const tab = this.tabs.get(tabId);
    if (!space || !tab || tab.spaceId !== spaceId) return;
    space.activeTabId = tabId;
    if (showSpace) {
      this.activeSpaceId = spaceId;
      if (space.kind === 'agent') this.lastAgentSpaceId = spaceId;
    }
    this.layout();
    this.broadcast();
  }

  activateSpace(spaceId: string): void {
    const space = this.spaces.get(spaceId);
    if (!space) return;
    this.activeSpaceId = spaceId;
    if (space.kind === 'agent') this.lastAgentSpaceId = spaceId;
    if (!space.activeTabId || !this.tabs.get(space.activeTabId)) {
      this.createTab(spaceId, NEWTAB_URL, { activate: true });
    }
    this.layout();
    this.broadcast();
  }

  closeSpace(spaceId: string): boolean {
    const space = this.spaces.get(spaceId);
    if (!space || space.kind === 'personal') return false;
    for (const tab of [...space.tabs]) this.destroyTab(tab);
    this.spaces.delete(spaceId);
    if (this.lastAgentSpaceId === spaceId) this.lastAgentSpaceId = null;
    if (this.activeSpaceId === spaceId) {
      this.activeSpaceId = 'personal';
    }
    this.layout();
    this.broadcast();
    return true;
  }

  private destroyTab(tab: Tab): void {
    try {
      this.window.contentView.removeChildView(tab.view);
    } catch {
      // view may already be detached
    }
    try {
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    } catch {
      // ignore
    }
    this.tabs.delete(tab.id);
  }

  closeTab(spaceId: string, tabId: string): void {
    const space = this.spaces.get(spaceId);
    if (!space) return;
    const index = space.tabs.findIndex((tab) => tab.id === tabId);
    if (index === -1) return;
    const [tab] = space.tabs.splice(index, 1);
    if (tab.url && tab.url !== NEWTAB_URL && /^https?:/i.test(tab.url)) {
      this.recentlyClosed.unshift({ spaceId, url: tab.url, title: tab.title, closedAt: Date.now() });
      if (this.recentlyClosed.length > 25) this.recentlyClosed.pop();
    }
    this.destroyTab(tab);
    if (space.activeTabId === tabId) {
      const next = space.tabs[Math.min(index, space.tabs.length - 1)];
      space.activeTabId = next?.id ?? null;
    }
    if (space.tabs.length === 0) {
      this.createTab(space.id, NEWTAB_URL, { activate: true });
    }
    this.layout();
    this.broadcast();
    this.saveSessionSoon();
  }

  reopenClosedTab(): Tab | undefined {
    const entry = this.recentlyClosed.shift();
    if (!entry) return undefined;
    const space = this.spaces.get(entry.spaceId) ?? this.activeSpace ?? this.spaces.get('personal');
    if (!space) return undefined;
    const tab = this.createTab(space.id, entry.url, { activate: true });
    if (space.kind === 'personal') this.activateSpace(space.id);
    return tab;
  }

  zoomTab(tab: Tab, action: 'in' | 'out' | 'reset'): number {
    const wc = tab.view.webContents;
    const current = wc.getZoomFactor();
    const next = action === 'reset' ? 1 : Math.min(5, Math.max(0.25, current + (action === 'in' ? 0.1 : -0.1)));
    wc.setZoomFactor(Number(next.toFixed(2)));
    this.broadcast();
    return wc.getZoomFactor();
  }

  findInTab(tab: Tab, text: string, forward: boolean, findNext: boolean): void {
    const wc = tab.view.webContents;
    if (!text) {
      wc.stopFindInPage('clearSelection');
      return;
    }
    wc.findInPage(text, { forward, findNext });
  }

  moveTab(tabId: string, targetSpaceId: string): Tab {
    const tab = this.tabs.get(tabId);
    const target = this.spaces.get(targetSpaceId);
    if (!tab || !target) throw new Error('Tab or space not found');
    if (tab.spaceId === targetSpaceId) return tab;
    const source = this.spaces.get(tab.spaceId);
    if (source) {
      const index = source.tabs.findIndex((item) => item.id === tabId);
      if (index >= 0) source.tabs.splice(index, 1);
      if (source.activeTabId === tabId) source.activeTabId = source.tabs[0]?.id ?? null;
      if (source.tabs.length === 0) this.createTab(source.id, NEWTAB_URL, { activate: true });
    }
    tab.spaceId = targetSpaceId;
    target.tabs.push(tab);
    target.activeTabId = tab.id;
    this.layout();
    this.broadcast();
    return tab;
  }

  navigate(spaceId: string, tabId: string, url: string): Promise<void> {
    const tab = this.tabs.get(tabId);
    if (!tab) throw new Error('Tab not found');
    return this.loadTab(tab, url);
  }

  goBack(tab: Tab): void {
    const nav = tab.view.webContents.navigationHistory;
    if (nav?.canGoBack()) nav.goBack();
  }

  goForward(tab: Tab): void {
    const nav = tab.view.webContents.navigationHistory;
    if (nav?.canGoForward()) nav.goForward();
  }

  reload(tab: Tab): void {
    tab.view.webContents.reload();
  }

  stop(tab: Tab): void {
    tab.view.webContents.stop();
  }

  toggleMaximize(): void {
    if (this.window.isMaximized()) this.window.unmaximize();
    else this.window.maximize();
  }

  setOverlayVisible(visible: boolean): void {
    this.overlayVisible = visible;
    this.layout();
    this.broadcast();
  }

  layout(): void {
    if (this.window.isDestroyed()) return;
    const [width, height] = this.window.getContentSize();
    const active = this.activeSpace;
    for (const tab of this.tabs.values()) {
      const isVisible =
        !this.overlayVisible &&
        !!active &&
        tab.spaceId === active.id &&
        tab.id === active.activeTabId &&
        !tab.error &&
        !this.window.isMinimized();
      const nextWidth = Math.max(1, width);
      const nextHeight = Math.max(1, height - HEADER_HEIGHT);
      if (!tab.lastLayout || tab.lastLayout.width !== nextWidth || tab.lastLayout.height !== nextHeight) {
        tab.view.setBounds({ x: 0, y: HEADER_HEIGHT, width: nextWidth, height: nextHeight });
        tab.lastLayout = { width: nextWidth, height: nextHeight };
      }
      if (tab.lastVisible !== isVisible) {
        tab.view.setVisible(isVisible);
        tab.lastVisible = isVisible;
      }
    }
  }

  private saveSessionSoon(): void {
    if (this.sessionTimer) clearTimeout(this.sessionTimer);
    this.sessionTimer = setTimeout(() => {
      const personal = this.spaces.get('personal');
      if (!personal) return;
      const urls = personal.tabs
        .map((tab) => tab.url)
        .filter((url) => url && url !== NEWTAB_URL);
      const activeIndex = Math.max(
        0,
        personal.tabs.findIndex((tab) => tab.id === personal.activeTabId),
      );
      this.store.saveSession(urls, activeIndex);
    }, 500);
  }

  broadcast(): void {
    if (this.broadcastTimer) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = undefined;
      if (this.window.isDestroyed()) return;
      this.window.webContents.send('sb:state', this.uiState());
    }, 40);
  }

  uiState(): UIState {
    return {
      spaces: [...this.spaces.values()].map((space) => this.spaceInfo(space)),
      activeSpaceId: this.activeSpaceId,
      mcp: this.mcpProvider(),
      connections: this.connectionProvider(),
      downloads: [...this.downloads.values()].sort((a, b) => b.startedAt - a.startedAt),
      bookmarks: this.store.listBookmarks(),
      history: this.store.listHistory().slice(0, 300),
      settings: this.store.settings.get(),
      app: {
        name: 'SpaceBrowser',
        version: app.getVersion(),
        electron: process.versions.electron ?? '',
        chrome: process.versions.chrome ?? '',
        platform: process.platform,
        userData: app.getPath('userData'),
        exePath: process.execPath,
        appPath: app.getAppPath(),
        isPackaged: app.isPackaged,
      },
      overlayVisible: this.overlayVisible,
      maximized: this.window.isMaximized(),
    };
  }

  markBusy(space: Space, label?: string): void {
    space.busy = true;
    space.lastAction = label;
    this.broadcast();
  }

  clearBusy(space: Space): void {
    space.busy = false;
    space.lastAction = undefined;
    this.broadcast();
  }

  handleCommand(command: Command): unknown {
    switch (command.type) {
      case 'window': {
        if (command.action === 'minimize') this.window.minimize();
        if (command.action === 'maximize') this.toggleMaximize();
        if (command.action === 'close') this.window.close();
        if (command.action === 'fullscreen') this.window.setFullScreen(!this.window.isFullScreen());
        return true;
      }
      case 'space': {
        if (command.action === 'create') {
          const space = this.createSpace(command.name, 'agent');
          this.activateSpace(space.id);
          return space.id;
        }
        if (command.action === 'close' && command.id) return this.closeSpace(command.id);
        if (command.action === 'activate' && command.id) this.activateSpace(command.id);
        if (command.action === 'rename' && command.id && command.name) {
          const space = this.spaces.get(command.id);
          if (space) {
            space.name = command.name.trim() || space.name;
            this.broadcast();
          }
        }
        return true;
      }
      case 'tab': {
        const space = this.findSpace(command.spaceId) ?? this.activeSpace;
        if (!space) return false;
        if (command.action === 'create') {
          const tab = this.createTab(space.id, command.url, { activate: true });
          this.activateSpace(space.id);
          return tab.id;
        }
        if (command.action === 'close' && command.tabId) this.closeTab(space.id, command.tabId);
        if (command.action === 'activate' && command.tabId) this.setActiveTab(space.id, command.tabId);
        if (command.action === 'duplicate') {
          const tab = this.resolveTab(space, command.tabId, false);
          if (tab) return this.createTab(space.id, tab.url, { activate: true }).id;
        }
        if (command.action === 'close-others') {
          const keep = command.tabId ?? space.activeTabId;
          for (const item of [...space.tabs]) {
            if (item.id !== keep) this.closeTab(space.id, item.id);
          }
        }
        if (command.action === 'reopen') return this.reopenClosedTab()?.id;
        if (command.action === 'move' && command.tabId && command.targetSpaceId) {
          this.moveTab(command.tabId, command.targetSpaceId);
          this.activateSpace(command.targetSpaceId);
        }
        return true;
      }
      case 'find': {
        const space = this.findSpace(command.spaceId) ?? this.activeSpace;
        const tab = space ? this.resolveTab(space, command.tabId, false) : undefined;
        if (!tab) return false;
        if (command.action === 'stop') {
          tab.view.webContents.stopFindInPage('clearSelection');
          return true;
        }
        this.findInTab(tab, command.text ?? '', command.forward !== false, command.action === 'next');
        return true;
      }
      case 'zoom': {
        const space = this.findSpace(command.spaceId) ?? this.activeSpace;
        const tab = space ? this.resolveTab(space, command.tabId, false) : undefined;
        if (!tab) return false;
        return this.zoomTab(tab, command.action);
      }
      case 'tabmenu': {
        const space = this.activeSpace;
        const tab = space ? this.resolveTab(space, command.tabId, false) : undefined;
        if (!space || !tab) return false;
        const menu = Menu.buildFromTemplate([
          {
            label: '탭 복제',
            click: () => this.createTab(space.id, tab.url, { activate: true }),
          },
          {
            label: '탭 닫기',
            click: () => this.closeTab(space.id, tab.id),
          },
          {
            label: '다른 탭 모두 닫기',
            enabled: space.tabs.length > 1,
            click: () => {
              for (const item of [...space.tabs]) {
                if (item.id !== tab.id) this.closeTab(space.id, item.id);
              }
            },
          },
          { type: 'separator' },
          {
            label: '닫은 탭 다시 열기',
            click: () => this.reopenClosedTab(),
          },
          ...(space.kind === 'agent'
            ? ([
                { type: 'separator' as const },
                {
                  label: 'Personal Space로 이동',
                  click: () => {
                    this.moveTab(tab.id, 'personal');
                    this.activateSpace('personal');
                  },
                },
              ])
            : []),
        ]);
        menu.popup({ window: this.window, x: Math.round(command.x ?? 0), y: Math.round(command.y ?? 0) });
        return true;
      }
      case 'nav': {
        const space = this.findSpace(command.spaceId) ?? this.activeSpace;
        const tab = space ? this.resolveTab(space, command.tabId, false) : undefined;
        if (!tab) return false;
        if (command.action === 'go' && command.url) void this.loadTab(tab, command.url);
        if (command.action === 'back') this.goBack(tab);
        if (command.action === 'forward') this.goForward(tab);
        if (command.action === 'reload') this.reload(tab);
        if (command.action === 'stop') this.stop(tab);
        return true;
      }
      case 'overlay':
        this.setOverlayVisible(command.visible);
        return true;
      case 'bookmark': {
        if (command.action === 'toggle' && command.url) {
          this.store.toggleBookmark(command.url, command.title ?? command.url);
          this.broadcast();
        }
        if (command.action === 'remove' && command.id) {
          this.store.removeBookmark(command.id);
          this.broadcast();
        }
        return true;
      }
      case 'history': {
        if (command.action === 'clear') this.store.clearHistory();
        if (command.action === 'remove' && command.id) this.store.removeHistory(command.id);
        this.broadcast();
        return true;
      }
      case 'downloads': {
        const item = command.id ? this.downloads.get(command.id) : undefined;
        if (item) {
          if (command.action === 'open') void shell.openPath(item.path);
          if (command.action === 'reveal') shell.showItemInFolder(item.path);
          if (command.action === 'remove') {
            this.downloads.delete(item.id);
            this.broadcast();
          }
        }
        return true;
      }
      case 'settings': {
        const next = this.store.settings.update(command.patch);
        if (command.patch.launchAtLogin !== undefined) {
          app.setLoginItemSettings({ openAtLogin: next.launchAtLogin });
        }
        if (command.patch.gamingMode !== undefined) this.applyGamingMode(next.gamingMode);
        this.broadcast();
        return true;
      }
      case 'auth': {
        if (command.action === 'import-passwords') return this.importPasswords();
        return false;
      }
      case 'external': {
        if (command.url) void shell.openExternal(command.url);
        return true;
      }
      case 'data': {
        void shell.openPath(app.getPath('userData'));
        return true;
      }
      case 'app': {
        app.quit();
        return true;
      }
      default:
        return false;
    }
  }

  handleShortcut(input: Input): boolean {
    if (input.type !== 'keyDown' || input.isAutoRepeat) return false;
    const mod = input.control || input.meta;
    const key = input.key;
    const space = this.activeSpace;
    const tab = space?.activeTabId ? this.tabs.get(space.activeTabId) : undefined;

    this.detectCheatKey(input, tab);

    if (key === 'F11') {
      this.window.setFullScreen(!this.window.isFullScreen());
      return true;
    }

    if (mod && key.toLowerCase() === 'f') {
      this.window.webContents.focus();
      this.window.webContents.send('sb:event', { type: 'find-open' });
      return true;
    }
    if (mod && input.shift && key.toLowerCase() === 't') {
      const reopened = this.reopenClosedTab();
      if (reopened) this.window.webContents.send('sb:event', { type: 'toast', message: '닫은 탭을 다시 열었습니다' });
      return true;
    }
    if (mod && (key === '=' || key === '+')) {
      if (tab) this.zoomTab(tab, 'in');
      return true;
    }
    if (mod && key === '-') {
      if (tab) this.zoomTab(tab, 'out');
      return true;
    }
    if (mod && key === '0') {
      if (tab) this.zoomTab(tab, 'reset');
      return true;
    }
    if (mod && key.toLowerCase() === 'l') {
      this.window.webContents.focus();
      this.window.webContents.send('sb:event', { type: 'focus-url' });
      return true;
    }
    if (mod && key.toLowerCase() === 't') {
      if (space) this.createTab(space.id, NEWTAB_URL, { activate: true });
      return true;
    }
    if (mod && key.toLowerCase() === 'w') {
      if (space && tab) this.closeTab(space.id, tab.id);
      return true;
    }
    if ((mod && key.toLowerCase() === 'r') || key === 'F5') {
      if (tab) this.reload(tab);
      return true;
    }
    if (key === 'Escape') {
      if (tab) this.stop(tab);
      return true;
    }
    if (mod && key === 'Tab') {
      if (!space || space.tabs.length < 2) return false;
      const index = space.tabs.findIndex((item) => item.id === space.activeTabId);
      const delta = input.shift ? -1 : 1;
      const next = space.tabs[(index + delta + space.tabs.length) % space.tabs.length];
      this.setActiveTab(space.id, next.id);
      return true;
    }
    if (mod && !input.shift && /^[1-9]$/.test(key)) {
      const index = Number(key) - 1;
      const target = [...this.spaces.values()][index];
      if (target) this.activateSpace(target.id);
      return true;
    }
    if (input.alt && key === 'ArrowLeft') {
      if (tab) this.goBack(tab);
      return true;
    }
    if (input.alt && key === 'ArrowRight') {
      if (tab) this.goForward(tab);
      return true;
    }
    return false;
  }

  private detectCheatKey(input: Input, tab: Tab | undefined): void {
    const settings = this.store.settings.get();
    if (!settings.gamingMode || !settings.cheatKeysEnabled || !tab || !/^https?:/i.test(tab.url)) return;
    if (input.control || input.meta || input.alt || input.shift || input.key.length !== 1 || !/[a-z0-9]/i.test(input.key)) {
      return;
    }

    this.cheatBuffer = `${this.cheatBuffer}${input.key}`.toUpperCase().slice(-32);
    if (this.cheatResetTimer) clearTimeout(this.cheatResetTimer);
    this.cheatResetTimer = setTimeout(() => {
      this.cheatBuffer = '';
      this.cheatResetTimer = undefined;
    }, 1800);

    const code = settings.cheatCodes
      .map((value) => value.replace(/[^a-z0-9]/gi, '').toUpperCase())
      .find((value) => value.length >= 2 && this.cheatBuffer.endsWith(value));
    if (!code) return;

    this.cheatBuffer = '';
    const payload = JSON.stringify({ code, at: Date.now() });
    void tab.view.webContents
      .executeJavaScript(
        `window.dispatchEvent(new CustomEvent('spacebrowser-cheat', { detail: ${payload} })); window.postMessage({ type: 'SPACEBROWSER_CHEAT', code: ${JSON.stringify(code)} }, '*');`,
        true,
      )
      .catch(() => undefined);
    this.window.webContents.send('sb:event', { type: 'toast', message: `치트키 ${code} 활성화` });
  }

  private async importPasswords(): Promise<number> {
    const result = await dialog.showOpenDialog(this.window, {
      title: '브라우저 로그인 CSV 가져오기',
      properties: ['openFile'],
      filters: [{ name: 'Login CSV', extensions: ['csv'] }],
    });
    if (result.canceled || result.filePaths.length === 0) return 0;
    const csv = await readFile(result.filePaths[0], 'utf8');
    const count = this.store.importCredentials(csv);
    this.window.webContents.send('sb:event', { type: 'toast', message: `${count}개 로그인 정보를 안전하게 가져왔습니다` });
    return count;
  }

  private async autofillLogin(tab: Tab): Promise<void> {
    if (!this.store.settings.get().autoFillLogins || !/^https?:/i.test(tab.url)) return;
    const credential = this.store.credentialsFor(tab.url)[0];
    if (!credential) return;
    const username = JSON.stringify(credential.username);
    const password = JSON.stringify(credential.password);
    await tab.view.webContents
      .executeJavaScript(
        `(() => {
          if (window.__spacebrowserAutofilled) return false;
          const password = document.querySelector('input[type="password"]');
          const username = document.querySelector('input[autocomplete="username"], input[type="email"], input[name*="user" i], input[name*="login" i]');
          if (!password || !username) return false;
          const set = (element, value) => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            setter?.call(element, value);
            element.dispatchEvent(new Event('input', { bubbles: true }));
            element.dispatchEvent(new Event('change', { bubbles: true }));
          };
          if (!username.value) set(username, ${username});
          if (!password.value) set(password, ${password});
          window.__spacebrowserAutofilled = true;
          return true;
        })()`,
        true,
      )
      .catch(() => undefined);
  }

  openNewTab(url?: string): void {
    const space = this.activeSpace;
    if (space) this.createTab(space.id, url ?? NEWTAB_URL, { activate: true });
  }

  dispose(): void {
    if (this.cheatResetTimer) clearTimeout(this.cheatResetTimer);
    this.store.flush();
  }
}
