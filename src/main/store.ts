import { app } from 'electron';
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
  allowEval: true,
  gamingMode: false,
  cheatKeysEnabled: true,
  cheatCodes: ['GODMODE', 'UNLOCK', 'NOCLIP'],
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

export class Store {
  readonly settings = new JsonFile<Settings>('settings.json', DEFAULT_SETTINGS);
  private readonly bookmarks = new JsonFile<BookmarkFile>('bookmarks.json', { items: [] });
  private readonly history = new JsonFile<HistoryFile>('history.json', { items: [] });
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
    this.session.saveNow();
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
