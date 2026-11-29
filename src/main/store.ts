import { app, safeStorage } from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Bookmark, HistoryEntry, SearchEngine, Settings } from '../shared/types';
import { SEARCH_URLS } from '../shared/types';

export class JsonFile<T> {
  private value: T;
  private timer?: NodeJS.Timeout;
  private readonly path: string;

  constructor(filename: string, fallback: T) {
    this.path = join(app.getPath('userData'), filename);
    mkdirSync(app.getPath('userData'), { recursive: true });
    try {
      if (existsSync(this.path)) {
        this.value = { ...fallback, ...JSON.parse(readFileSync(this.path, 'utf8')) } as T;
        return;
      }
    } catch (error) {
      console.warn(`[store] failed to read ${filename}`, error);
    }
    this.value = fallback;
  }

  get(): T {
    return this.value;
  }

  set(value: T): void {
    this.value = value;
    this.saveSoon();
  }

  update(patch: Partial<T>): T {
    this.value = { ...this.value, ...patch };
    this.saveSoon();
    return this.value;
  }

  saveSoon(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.saveNow(), 300);
  }

  saveNow(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    try {
      const tmp = `${this.path}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.value, null, 2), { mode: 0o600 });
      renameSync(tmp, this.path);
    } catch (error) {
      console.warn('[store] failed to save', this.path, error);
    }
  }
}

const DEFAULT_SETTINGS: Settings = {
  searchEngine: 'google',
  theme: 'system',
  launchAtLogin: false,
  allowEval: process.env.SPACEBROWSER_TEST === '1',
  gamingMode: false,
  cheatKeysEnabled: true,
  cheatCodes: ['GODMODE', 'UNLOCK', 'NOCLIP'],
  autoFillLogins: true,
  autoConnectAgents: true,
};

interface SessionFile {
  personalTabs: string[];
  activeIndex: number;
}

interface BookmarkFile {
  items: Bookmark[];
}

interface HistoryFile {
  items: HistoryEntry[];
}

interface CredentialRecord {
  id: string;
  origin: string;
  username: string;
  password: string;
  importedAt: number;
}

interface CredentialFile {
  items: Array<Omit<CredentialRecord, 'username' | 'password'> & { username: string; password: string }>;
}

function parseCsvLine(line: string): string[] {
  const values: string[] = [];
  let value = '';
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"';
        index += 1;
      } else quoted = !quoted;
    } else if (char === ',' && !quoted) {
      values.push(value);
      value = '';
    } else value += char;
  }
  values.push(value);
  return values.map((item) => item.trim());
}

function parseCredentialCsv(csv: string): Array<{ origin: string; username: string; password: string }> {
  const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) return [];
  const headers = parseCsvLine(lines[0]).map((header) => header.toLowerCase().replace(/[ _-]/g, ''));
  const indexOf = (...names: string[]) => names.map((name) => headers.indexOf(name)).find((index) => index >= 0) ?? -1;
  const urlIndex = indexOf('url', 'origin', 'website');
  const usernameIndex = indexOf('username', 'user', 'login');
  const passwordIndex = indexOf('password', 'pass');
  if (urlIndex < 0 || usernameIndex < 0 || passwordIndex < 0) return [];
  return lines.slice(1).flatMap((line) => {
    const values = parseCsvLine(line);
    const origin = values[urlIndex] ?? '';
    const username = values[usernameIndex] ?? '';
    const password = values[passwordIndex] ?? '';
    return origin && password ? [{ origin, username, password }] : [];
  });
}

export class Store {
  readonly settings = new JsonFile<Settings>('settings.json', DEFAULT_SETTINGS);
  private readonly bookmarks = new JsonFile<BookmarkFile>('bookmarks.json', { items: [] });
  private readonly history = new JsonFile<HistoryFile>('history.json', { items: [] });
  private readonly credentials = new JsonFile<CredentialFile>('credentials.json', { items: [] });
  private readonly session = new JsonFile<SessionFile>('session.json', {
    personalTabs: [],
    activeIndex: 0,
  });

  listBookmarks(): Bookmark[] {
    return [...this.bookmarks.get().items].sort((a, b) => b.createdAt - a.createdAt);
  }

  isBookmarked(url: string): boolean {
    return this.bookmarks.get().items.some((item) => item.url === url);
  }

  toggleBookmark(url: string, title: string): boolean {
    const current = this.bookmarks.get().items;
    const existing = current.find((item) => item.url === url);
    if (existing) {
      this.bookmarks.set({ items: current.filter((item) => item.id !== existing.id) });
      return false;
    }
    const bookmark: Bookmark = {
      id: randomUUID(),
      title: title || url,
      url,
      createdAt: Date.now(),
    };
    this.bookmarks.set({ items: [bookmark, ...current].slice(0, 500) });
    return true;
  }

  removeBookmark(id: string): void {
    this.bookmarks.set({ items: this.bookmarks.get().items.filter((item) => item.id !== id) });
  }

  listHistory(): HistoryEntry[] {
    return this.history.get().items;
  }

  recordHistory(url: string, title: string): void {
    if (!/^https?:/i.test(url)) return;
    const items = this.history.get().items;
    const last = items[0];
    if (last && last.url === url && Date.now() - last.visitedAt < 5000) return;
    const entry: HistoryEntry = {
      id: randomUUID(),
      url,
      title: title || url,
      visitedAt: Date.now(),
    };
    this.history.set({ items: [entry, ...items.filter((item) => item.url !== url)].slice(0, 2000) });
  }

  updateHistoryTitle(url: string, title: string): void {
    if (!title) return;
    const items = this.history.get().items;
    const entry = items.find((item) => item.url === url);
    if (entry && entry.title !== title) {
      entry.title = title;
      this.history.saveSoon();
    }
  }

  removeHistory(id: string): void {
    this.history.set({ items: this.history.get().items.filter((item) => item.id !== id) });
  }

  clearHistory(): void {
    this.history.set({ items: [] });
  }

  importCredentials(csv: string): number {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('이 운영체제의 보안 저장소를 사용할 수 없습니다');
    const imported = parseCredentialCsv(csv);
    if (imported.length === 0) throw new Error('지원되는 로그인 CSV 형식을 찾지 못했습니다');
    const next = [...this.credentials.get().items];
    for (const item of imported) {
      const origin = normalizeCredentialOrigin(item.origin);
      if (!origin) continue;
      const existing = next.find((entry) => entry.origin === origin && entry.username === item.username);
      const encrypted = {
        id: existing?.id ?? randomUUID(),
        origin,
        username: safeStorage.encryptString(item.username).toString('base64'),
        password: safeStorage.encryptString(item.password).toString('base64'),
        importedAt: Date.now(),
      };
      if (existing) next[next.indexOf(existing)] = encrypted;
      else next.push(encrypted);
    }
    this.credentials.set({ items: next.slice(-1000) });
    return imported.length;
  }

  credentialsFor(url: string): CredentialRecord[] {
    if (!safeStorage.isEncryptionAvailable()) return [];
    let pageOrigin = '';
    try {
      const parsed = new URL(url);
      if (!/^https?:$/.test(parsed.protocol)) return [];
      pageOrigin = parsed.origin;
    } catch {
      return [];
    }
    return this.credentials.get().items.flatMap((item) => {
      let credentialOrigin = '';
      try {
        const parsed = new URL(/^[a-z]+:\/\//i.test(item.origin) ? item.origin : `https://${item.origin}`);
        if (!/^https?:$/.test(parsed.protocol)) return [];
        credentialOrigin = parsed.origin;
      } catch {
        return [];
      }
      if (credentialOrigin !== pageOrigin) return [];
      try {
        return [{
          id: item.id,
          origin: item.origin,
          username: safeStorage.decryptString(Buffer.from(item.username, 'base64')),
          password: safeStorage.decryptString(Buffer.from(item.password, 'base64')),
          importedAt: item.importedAt,
        }];
      } catch {
        return [];
      }
    });
  }

  getSession(): SessionFile {
    return this.session.get();
  }

  saveSession(personalTabs: string[], activeIndex: number): void {
    this.session.set({ personalTabs, activeIndex });
  }

  flush(): void {
    this.settings.saveNow();
    this.bookmarks.saveNow();
    this.history.saveNow();
    this.credentials.saveNow();
    this.session.saveNow();
  }
}

function normalizeCredentialOrigin(value: string): string {
  try {
    const parsed = new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`);
    if (!/^https?:$/.test(parsed.protocol)) return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

export function searchUrlFor(engine: SearchEngine, query: string): string {
  return `${SEARCH_URLS[engine] ?? SEARCH_URLS.google}${encodeURIComponent(query)}`;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

export function normalizeUrl(raw: string, engine: SearchEngine): string {
  const input = raw.trim();
  if (!input) return 'spacebrowser://newtab/';
  if (SCHEME.test(input)) return input;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?([/?#].*)?$/i.test(input)) {
    return `http://${input}`;
  }
  if (/^[\w-]+(\.[\w-]+)+([/:?#].*)?$/.test(input) || input.startsWith('www.')) {
    return `https://${input}`;
  }
  return searchUrlFor(engine, input);
}

export function searchUrl(engine: SearchEngine): string {
  return SEARCH_URLS[engine] ?? SEARCH_URLS.google;
}
