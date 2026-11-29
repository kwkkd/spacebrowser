export type SpaceKind = 'personal' | 'agent';

export interface TabInfo {
  id: string;
  title: string;
  url: string;
  favicon?: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  zoom: number;
  error?: string;
}

export interface SpaceInfo {
  id: string;
  name: string;
  kind: SpaceKind;
  color: string;
  tabs: TabInfo[];
  activeTabId: string | null;
  busy: boolean;
  lastAction?: string;
}

export interface McpInfo {
  running: boolean;
  port: number;
  endpoint: string;
  token: string;
  calls: number;
  lastCallAt?: number;
  error?: string;
}

export interface AgentConnection {
  id: 'claude' | 'cursor' | 'codex' | 'opencode';
  label: string;
  configured: boolean;
  available?: boolean;
  path: string;
  mode: 'stdio';
  error?: string;
}

export interface DownloadInfo {
  id: string;
  filename: string;
  path: string;
  url: string;
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted';
  receivedBytes: number;
  totalBytes: number;
  startedAt: number;
}

export interface Bookmark {
  id: string;
  title: string;
  url: string;
  createdAt: number;
}

export interface HistoryEntry {
  id: string;
  title: string;
  url: string;
  visitedAt: number;
}

export type SearchEngine = 'google' | 'naver' | 'daum' | 'bing' | 'duckduckgo';
export type ThemeMode = 'system' | 'light' | 'dark';

export interface Settings {
  searchEngine: SearchEngine;
  theme: ThemeMode;
  launchAtLogin: boolean;
  allowEval: boolean;
  gamingMode: boolean;
  cheatKeysEnabled: boolean;
  cheatCodes: string[];
  autoFillLogins: boolean;
  autoConnectAgents: boolean;
}

export interface AppInfo {
  name: string;
  version: string;
  electron: string;
  chrome: string;
  platform: NodeJS.Platform;
  userData: string;
  exePath: string;
  appPath: string;
  isPackaged: boolean;
}

export interface UIState {
  spaces: SpaceInfo[];
  activeSpaceId: string | null;
  mcp: McpInfo;
  connections: AgentConnection[];
  downloads: DownloadInfo[];
  bookmarks: Bookmark[];
  history: HistoryEntry[];
  settings: Settings;
  app: AppInfo;
  overlayVisible: boolean;
  maximized: boolean;
}

export type WindowAction = 'minimize' | 'maximize' | 'close' | 'fullscreen';

export type Command =
  | { type: 'window'; action: WindowAction }
  | { type: 'space'; action: 'create' | 'close' | 'activate' | 'rename'; id?: string; name?: string }
  | {
      type: 'tab';
      action: 'create' | 'close' | 'activate' | 'duplicate' | 'close-others' | 'reopen' | 'move';
      spaceId?: string;
      tabId?: string;
      targetSpaceId?: string;
      url?: string;
    }
  | {
      type: 'nav';
      action: 'go' | 'back' | 'forward' | 'reload' | 'stop';
      url?: string;
      spaceId?: string;
      tabId?: string;
    }
  | { type: 'overlay'; visible: boolean }
  | { type: 'bookmark'; action: 'toggle' | 'remove'; url?: string; title?: string; id?: string }
  | { type: 'history'; action: 'clear' | 'remove'; id?: string }
  | { type: 'downloads'; action: 'open' | 'reveal' | 'remove'; id?: string }
  | { type: 'mcp'; action: 'restart' | 'newToken' }
  | { type: 'update'; action: 'check' }
  | { type: 'auth'; action: 'import-passwords' }
  | { type: 'settings'; patch: Partial<Settings> }
  | { type: 'external'; url: string }
  | { type: 'data'; action: 'openFolder' }
  | { type: 'app'; action: 'quit' }
  | { type: 'find'; action: 'start' | 'next' | 'stop'; text?: string; forward?: boolean; spaceId?: string; tabId?: string }
  | { type: 'zoom'; action: 'in' | 'out' | 'reset'; spaceId?: string; tabId?: string }
  | { type: 'tabmenu'; tabId?: string; x?: number; y?: number };

export interface RendererEvent {
  type: 'focus-url' | 'toast' | 'find-open' | 'find-result' | 'update-status' | 'update-progress';
  message?: string;
  matches?: number;
  activeMatch?: number;
}

export const HEADER_HEIGHT = 118;
export const NEWTAB_URL = 'spacebrowser://newtab/';

export const SEARCH_URLS: Record<SearchEngine, string> = {
  google: 'https://www.google.com/search?q=',
  naver: 'https://search.naver.com/search.naver?query=',
  daum: 'https://search.daum.net/search?q=',
  bing: 'https://www.bing.com/search?q=',
  duckduckgo: 'https://duckduckgo.com/?q=',
};
