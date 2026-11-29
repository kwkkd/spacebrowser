import { useCallback, useEffect, useRef, useState } from 'react';
import type { Command, SpaceInfo, TabInfo, UIState } from '../shared/types';
import { NEWTAB_URL } from '../shared/types';
import {
  Back,
  Bookmark,
  Close,
  Download,
  Forward,
  Globe,
  History as HistoryIcon,
  Lock,
  Maximize,
  Minimize,
  Plus,
  Reload,
  Restore,
  Settings as SettingsIcon,
  Sparkles,
  Star,
  Stop,
} from './Icons';
import { SettingsPanel } from './SettingsPanel';
import { BookmarksPanel, DownloadsPanel, HistoryPanel } from './Panels';
import {
  AgentActivity,
  ErrorPage,
  FindBar,
  WelcomeOverlay,
  ZoomMenu,
} from './Chrome';

type Overlay = 'settings' | 'bookmarks' | 'history' | 'downloads' | null;

function colorFor(value: string): string {
  const palette = ['#6366f1', '#0ea5e9', '#14b8a6', '#f59e0b', '#ec4899', '#8b5cf6', '#22c55e'];
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return palette[hash % palette.length];
}

function displayUrl(url: string | undefined): string {
  if (!url || url === NEWTAB_URL || url.startsWith('spacebrowser://newtab')) return '';
  return url;
}

function Favicon({ tab, size = 16 }: { tab: TabInfo; size?: number }) {
  if (tab.favicon) {
    return (
      <img
        className="favicon"
        src={tab.favicon}
        width={size}
        height={size}
        alt=""
        onError={(event) => {
          event.currentTarget.style.display = 'none';
        }}
      />
    );
  }
  const letter = (tab.title || '?').trim().charAt(0).toUpperCase() || '?';
  return (
    <span
      className="favicon fallback"
      style={{ background: colorFor(tab.url || tab.id), width: size, height: size, fontSize: size * 0.58 }}
    >
      {letter}
    </span>
  );
}

function WindowControls({ maximized, run }: { maximized: boolean; run: (cmd: Command) => void }) {
  return (
    <div className="window-controls">
      <button
        className="window-button"
        title="최소화"
        onClick={() => run({ type: 'window', action: 'minimize' })}
      >
        <Minimize size={15} />
      </button>
      <button
        className="window-button"
        title={maximized ? '이전 크기로' : '최대화'}
        onClick={() => run({ type: 'window', action: 'maximize' })}
      >
        {maximized ? <Restore size={14} /> : <Maximize size={13} />}
      </button>
      <button
        className="window-button close"
        title="닫기"
        onClick={() => run({ type: 'window', action: 'close' })}
      >
        <Close size={15} />
      </button>
    </div>
  );
}

function TitleBar({
  state,
  run,
  onOpenSettings,
}: {
  state: UIState;
  run: (cmd: Command) => void;
  onOpenSettings: () => void;
}) {
  return (
    <div className="titlebar">
      <div className="spaces">
        {state.spaces.map((space) => (
          <button
            key={space.id}
            className={`space-pill ${space.id === state.activeSpaceId ? 'active' : ''}`}
            onClick={() => run({ type: 'space', action: 'activate', id: space.id })}
            title={`${space.name} · ${space.tabs.length}개 탭`}
          >
            <span className="dot" style={{ background: space.color }} />
            <span className="space-name">{space.name}</span>
            {space.busy && <span className="busy-dot" style={{ background: space.color }} />}
            {space.kind === 'agent' && (
              <span
                className="space-close"
                role="button"
                title="Space 닫기"
                onClick={(event) => {
                  event.stopPropagation();
                  if (window.confirm(`"${space.name}" Space를 닫을까요?`)) {
                    run({ type: 'space', action: 'close', id: space.id });
                  }
                }}
              >
                <Close size={11} />
              </span>
            )}
          </button>
        ))}
        <button
          className="space-add"
          title="새 에이전트 Space"
          onClick={() => run({ type: 'space', action: 'create' })}
        >
          <Plus size={13} />
        </button>
      </div>

      <div className="drag-region" />

      <div className="titlebar-right">
        <button className={`mcp-chip ${state.mcp.running ? 'on' : 'off'}`} onClick={onOpenSettings}>
          <span className="mcp-dot" />
          MCP {state.mcp.running ? `:${state.mcp.port}` : 'off'}
        </button>
        <WindowControls maximized={state.maximized} run={run} />
      </div>
    </div>
  );
}

function TabStrip({
  space,
  run,
  onMenu,
}: {
  space: SpaceInfo | undefined;
  run: (cmd: Command) => void;
  onMenu: (x: number, y: number, tabId: string) => void;
}) {
  if (!space) return <div className="tabstrip" />;
  return (
    <div className="tabstrip">
      <div className="tabs">
        {space.tabs.map((tab) => (
          <div
            key={tab.id}
            className={`tab ${tab.id === space.activeTabId ? 'active' : ''}`}
            onMouseDown={(event) => {
              if (event.button === 1) {
                event.preventDefault();
                run({ type: 'tab', action: 'close', spaceId: space.id, tabId: tab.id });
              }
            }}
            onClick={() => run({ type: 'tab', action: 'activate', spaceId: space.id, tabId: tab.id })}
            onContextMenu={(event) => {
              event.preventDefault();
              onMenu(event.clientX, event.clientY, tab.id);
            }}
            title={tab.title}
          >
            {tab.loading ? <span className="spinner" /> : <Favicon tab={tab} />}
            <span className="tab-title">{tab.title || '새 탭'}</span>
            <button
              className="tab-close"
              onClick={(event) => {
                event.stopPropagation();
                run({ type: 'tab', action: 'close', spaceId: space.id, tabId: tab.id });
              }}
              title="탭 닫기"
            >
              <Close size={12} />
            </button>
          </div>
        ))}
      </div>
      <button
        className="new-tab"
        title="새 탭 (Ctrl+T)"
        onClick={() => run({ type: 'tab', action: 'create', spaceId: space.id })}
      >
        <Plus size={15} />
      </button>
      <div className="tabstrip-fill" />
    </div>
  );
}

export default function App() {
  const [state, setState] = useState<UIState | null>(null);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState('');
  const [findResult, setFindResult] = useState<{ matches: number; activeMatch: number } | null>(null);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [welcome, setWelcome] = useState(() => {
    try {
      return !localStorage.getItem('sb.welcomed');
    } catch {
      return false;
    }
  });
  const urlRef = useRef<HTMLInputElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const activeSpace = state?.spaces.find((space) => space.id === state.activeSpaceId);
  const activeTab = activeSpace?.tabs.find((tab) => tab.id === activeSpace.activeTabId);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2800);
  }, []);

  const run = useCallback(
    async (command: Command) => {
      try {
        return await window.sb.send(command);
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error));
        return undefined;
      }
    },
    [notify],
  );

  const closeFind = useCallback(() => {
    if (activeSpace && activeTab) {
      void run({ type: 'find', action: 'stop', spaceId: activeSpace.id, tabId: activeTab.id });
    }
    setFindOpen(false);
    setFindText('');
    setFindResult(null);
  }, [activeSpace, activeTab, run]);

  useEffect(() => {
    let alive = true;
    void window.sb.getState().then((next) => {
      if (alive) setState(next);
    });
    const unsubscribe = window.sb.onState(setState);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    return window.sb.onEvent((event) => {
      if (event.type === 'focus-url') {
        urlRef.current?.focus();
        urlRef.current?.select();
      }
      if (event.type === 'find-open') {
        setFindOpen(true);
        setFindResult(null);
        setTimeout(() => findInputRef.current?.focus(), 40);
      }
      if (event.type === 'find-result') {
        setFindResult({ matches: event.matches ?? 0, activeMatch: event.activeMatch ?? 0 });
      }
      if (event.type === 'toast' && event.message) notify(event.message);
      if ((event.type === 'update-status' || event.type === 'update-progress') && event.message) notify(event.message);
    });
  }, [notify]);

  useEffect(() => {
    void window.sb.send({ type: 'overlay', visible: overlay !== null || welcome });
  }, [overlay, welcome]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (zoomOpen) setZoomOpen(false);
        else if (findOpen) closeFind();
        else if (overlay) setOverlay(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [overlay, findOpen, zoomOpen, closeFind]);

  useEffect(() => {
    if (!findOpen || !activeSpace || !activeTab) return;
    const timer = setTimeout(() => {
      if (!findText) {
        void run({ type: 'find', action: 'stop', spaceId: activeSpace.id, tabId: activeTab.id });
        setFindResult(null);
        return;
      }
      setFindResult(null);
      void run({
        type: 'find',
        action: 'start',
        text: findText,
        forward: true,
        spaceId: activeSpace.id,
        tabId: activeTab.id,
      });
    }, 140);
    return () => clearTimeout(timer);
  }, [findOpen, findText, activeSpace?.id, activeTab?.id, run]);

  useEffect(() => {
    setFindOpen(false);
    setFindText('');
    setFindResult(null);
    setZoomOpen(false);
  }, [activeTab?.id]);

  useEffect(() => {
    if (!state) return;
    const theme = state.settings.theme;
    if (theme === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
  }, [state?.settings.theme]);

  useEffect(() => {
    if (!editing) setDraft(displayUrl(activeTab?.url));
  }, [activeTab?.url, activeTab?.id, editing]);

  if (!state) {
    return (
      <div className="splash">
        <div className="splash-mark">
          <Sparkles size={26} />
        </div>
        <div className="splash-title">SpaceBrowser</div>
        <div className="splash-sub">MCP 브라우저를 시작하는 중…</div>
      </div>
    );
  }

  const bookmarked = !!activeTab && state.bookmarks.some((item) => item.url === activeTab.url);
  const isAgent = activeSpace?.kind === 'agent';
  const activeDownloads = state.downloads.filter((item) => item.state === 'progressing').length;

  const navigateTo = (url: string) => {
    if (!activeTab || !activeSpace) return;
    void run({ type: 'nav', action: 'go', url, spaceId: activeSpace.id, tabId: activeTab.id });
  };

  return (
    <div className="app">
      <header className="chrome" style={isAgent ? ({ '--space-color': activeSpace.color } as React.CSSProperties) : undefined}>
        <TitleBar state={state} run={run} onOpenSettings={() => setOverlay('settings')} />
        <TabStrip
          space={activeSpace}
          run={run}
          onMenu={(x, y, tabId) => {
            void run({ type: 'tabmenu', tabId, x, y });
          }}
        />
        <div className={`toolbar ${isAgent ? 'agent' : ''}`}>
          <button
            className="icon-button"
            disabled={!activeTab?.canGoBack}
            onClick={() =>
              activeTab && activeSpace && run({ type: 'nav', action: 'back', spaceId: activeSpace.id, tabId: activeTab.id })
            }
            title="뒤로 (Alt+←)"
          >
            <Back />
          </button>
          <button
            className="icon-button"
            disabled={!activeTab?.canGoForward}
            onClick={() =>
              activeTab && activeSpace && run({ type: 'nav', action: 'forward', spaceId: activeSpace.id, tabId: activeTab.id })
            }
            title="앞으로 (Alt+→)"
          >
            <Forward />
          </button>
          <button
            className="icon-button"
            onClick={() => {
              if (!activeTab || !activeSpace) return;
              run({
                type: 'nav',
                action: activeTab.loading ? 'stop' : 'reload',
                spaceId: activeSpace.id,
                tabId: activeTab.id,
              });
            }}
            title={activeTab?.loading ? '중지' : '새로고침 (Ctrl+R)'}
          >
            {activeTab?.loading ? <Stop /> : <Reload />}
          </button>

          <form
            className={`address ${editing ? 'editing' : ''}`}
            onSubmit={(event) => {
              event.preventDefault();
              if (!draft.trim()) return;
              navigateTo(draft.trim());
              setEditing(false);
              urlRef.current?.blur();
            }}
          >
            <span className={`security ${activeTab?.url.startsWith('https:') ? 'secure' : ''}`}>
              {activeTab?.url.startsWith('https:') ? <Lock size={13} /> : <Globe size={14} />}
            </span>
            <input
              ref={urlRef}
              value={draft}
              placeholder="검색하거나 주소를 입력하세요"
              spellCheck={false}
              onChange={(event) => setDraft(event.target.value)}
              onFocus={(event) => {
                setEditing(true);
                setDraft(displayUrl(activeTab?.url));
                requestAnimationFrame(() => event.target.select());
              }}
              onBlur={() => {
                setEditing(false);
                setDraft(displayUrl(activeTab?.url));
              }}
            />
            {editing && draft && (
              <button
                type="button"
                className="address-clear"
                onClick={() => {
                  setDraft('');
                  urlRef.current?.focus();
                }}
                tabIndex={-1}
              >
                <Close size={12} />
              </button>
            )}
          </form>

          <button
            className={`icon-button ${bookmarked ? 'active' : ''}`}
            disabled={!activeTab || !displayUrl(activeTab.url)}
            title={bookmarked ? '북마크 제거' : '북마크 추가'}
            onClick={() => {
              if (!activeTab) return;
              run({
                type: 'bookmark',
                action: 'toggle',
                url: activeTab.url,
                title: activeTab.title,
              });
            }}
          >
            <Star filled={bookmarked} />
          </button>

          {isAgent && (
            <>
              <span className="agent-badge" style={{ background: `${activeSpace.color}18`, color: activeSpace.color }}>
                <Sparkles size={13} />
                AI Space
              </span>
              {activeSpace.busy && (
                <AgentActivity label={activeSpace.lastAction} color={activeSpace.color} />
              )}
            </>
          )}

          <div className="toolbar-right">
            <button
              className={`gaming-chip ${state.settings.gamingMode ? 'active' : ''}`}
              title="클라우드 게임 모드 · F11 전체화면"
              onClick={() => {
                if (!state.settings.gamingMode) run({ type: 'settings', patch: { gamingMode: true } });
                run({ type: 'window', action: 'fullscreen' });
              }}
            >
              {state.settings.gamingMode ? '게임 모드' : '게임 시작'}
            </button>
            <button
              className={`zoom-chip ${zoomOpen ? 'active' : ''}`}
              title="페이지 확대/축소 (Ctrl+ +/-)"
              onClick={() => setZoomOpen((value) => !value)}
            >
              {Math.round((activeTab?.zoom ?? 1) * 100)}%
            </button>
            <button className="icon-button" title="다운로드" onClick={() => setOverlay('downloads')}>
              <Download />
              {activeDownloads > 0 && <span className="badge">{activeDownloads}</span>}
            </button>
            <button className="icon-button" title="북마크" onClick={() => setOverlay('bookmarks')}>
              <Bookmark />
            </button>
            <button className="icon-button" title="방문 기록" onClick={() => setOverlay('history')}>
              <HistoryIcon />
            </button>
            <button className="icon-button" title="설정" onClick={() => setOverlay('settings')}>
              <SettingsIcon />
            </button>
          </div>
        </div>
        {activeTab?.loading && <div className="progress" />}
      </header>

      {activeTab?.error && !activeTab.loading && (
        <ErrorPage
          error={activeTab.error}
          url={displayUrl(activeTab.url)}
          canGoBack={activeTab.canGoBack}
          onRetry={() => {
            if (!activeSpace || !activeTab) return;
            const url = displayUrl(activeTab.url);
            if (url) void run({ type: 'nav', action: 'go', url, spaceId: activeSpace.id, tabId: activeTab.id });
            else void run({ type: 'nav', action: 'reload', spaceId: activeSpace.id, tabId: activeTab.id });
          }}
          onBack={() => {
            if (activeSpace && activeTab) {
              void run({ type: 'nav', action: 'back', spaceId: activeSpace.id, tabId: activeTab.id });
            }
          }}
        />
      )}

      {findOpen && activeTab && (
        <FindBar
          value={findText}
          result={findResult}
          inputRef={findInputRef}
          onChange={setFindText}
          onNext={(forward) => {
            if (activeSpace && activeTab && findText) {
              void run({
                type: 'find',
                action: 'next',
                text: findText,
                forward,
                spaceId: activeSpace.id,
                tabId: activeTab.id,
              });
            }
          }}
          onClose={closeFind}
        />
      )}

      {zoomOpen && activeTab && activeSpace && (
        <ZoomMenu
          zoom={activeTab.zoom ?? 1}
          onZoom={(action) => {
            void run({ type: 'zoom', action, spaceId: activeSpace.id, tabId: activeTab.id });
          }}
          onClose={() => setZoomOpen(false)}
        />
      )}

      {!activeTab && (
        <div className="empty-content">
          <div className="empty-mark">
            <Sparkles size={24} />
          </div>
          <h2>{activeSpace ? `${activeSpace.name} Space` : 'SpaceBrowser'}</h2>
          <p>{isAgent ? '에이전트가 이 Space에서 작업할 준비가 됐습니다.' : '새 탭을 열어 시작하세요.'}</p>
        </div>
      )}

      {overlay === 'settings' && (
        <SettingsPanel
          state={state}
          run={run}
          notify={notify}
          onClose={() => setOverlay(null)}
          onShowWelcome={() => setWelcome(true)}
        />
      )}
      {overlay === 'bookmarks' && (
        <BookmarksPanel
          state={state}
          run={run}
          onClose={() => setOverlay(null)}
          navigate={navigateTo}
        />
      )}
      {overlay === 'history' && (
        <HistoryPanel
          state={state}
          run={run}
          onClose={() => setOverlay(null)}
          navigate={navigateTo}
        />
      )}
      {overlay === 'downloads' && (
        <DownloadsPanel state={state} run={run} onClose={() => setOverlay(null)} />
      )}

      {welcome && (
        <WelcomeOverlay
          mcp={state.mcp}
          onClose={() => {
            setWelcome(false);
            try {
              localStorage.setItem('sb.welcomed', '1');
            } catch {
              // ignore storage errors
            }
          }}
          onOpenSettings={() => {
            setWelcome(false);
            setOverlay('settings');
          }}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
