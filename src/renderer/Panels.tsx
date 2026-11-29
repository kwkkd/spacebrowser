import { useMemo, useState, type ReactNode } from 'react';
import type { Command, DownloadInfo, UIState } from '../shared/types';
import { Bookmark, Close, Download, Folder, Search, Trash } from './Icons';

interface BaseProps {
  state: UIState;
  run: (command: Command) => void;
  onClose: () => void;
}

function Panel({
  title,
  subtitle,
  onClose,
  actions,
  children,
}: {
  title: string;
  subtitle: string;
  onClose: () => void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="screen">
      <div className="screen-header">
        <div className="screen-title">
          <div>
            <h1>{title}</h1>
            <p>{subtitle}</p>
          </div>
        </div>
        <div className="screen-actions">
          {actions}
          <button className="icon-button" onClick={onClose} title="닫기 (Esc)">
            <Close />
          </button>
        </div>
      </div>
      <div className="screen-body narrow">{children}</div>
    </div>
  );
}

function Empty({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="empty-panel">
      <div className="empty-panel-icon">
        <Bookmark size={22} />
      </div>
      <h3>{title}</h3>
      <p>{hint}</p>
    </div>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function timeOf(timestamp: number): string {
  const date = new Date(timestamp);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return sameDay
    ? date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString('ko-KR', { month: 'short', day: 'numeric' });
}

export function BookmarksPanel({
  state,
  run,
  onClose,
  navigate,
}: BaseProps & { navigate: (url: string) => void }) {
  const activeSpace = state.spaces.find((space) => space.id === state.activeSpaceId);
  const activeTab = activeSpace?.tabs.find((tab) => tab.id === activeSpace.activeTabId);
  const canBookmark = !!activeTab && /^https?:/.test(activeTab.url);
  const bookmarked = !!activeTab && state.bookmarks.some((item) => item.url === activeTab.url);

  return (
    <Panel
      title="북마크"
      subtitle={`${state.bookmarks.length}개 저장됨`}
      onClose={onClose}
      actions={
        canBookmark ? (
          <button
            className="button"
            onClick={() =>
              run({
                type: 'bookmark',
                action: 'toggle',
                url: activeTab.url,
                title: activeTab.title,
              })
            }
          >
            <Bookmark size={15} />
            {bookmarked ? '현재 페이지 제거' : '현재 페이지 추가'}
          </button>
        ) : undefined
      }
    >
      {state.bookmarks.length === 0 ? (
        <Empty title="북마크가 없습니다" hint="주소창 오른쪽 별표를 눌러 페이지를 저장하세요." />
      ) : (
        <div className="list">
          {state.bookmarks.map((item) => (
            <div
              key={item.id}
              className="list-row clickable"
              onClick={() => {
                navigate(item.url);
                onClose();
              }}
            >
              <span className="list-badge">
                <Bookmark size={14} />
              </span>
              <span className="list-main">
                <span className="list-title">{item.title}</span>
                <span className="list-url">{item.url}</span>
              </span>
              <span className="list-meta">{hostOf(item.url)}</span>
              <button
                className="icon-button small"
                title="삭제"
                onClick={(event) => {
                  event.stopPropagation();
                  run({ type: 'bookmark', action: 'remove', id: item.id });
                }}
              >
                <Trash size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

export function HistoryPanel({ state, run, onClose, navigate }: BaseProps & { navigate: (url: string) => void }) {
  const [query, setQuery] = useState('');
  const items = useMemo(() => {
    const lower = query.trim().toLowerCase();
    if (!lower) return state.history;
    return state.history.filter(
      (item) => item.title.toLowerCase().includes(lower) || item.url.toLowerCase().includes(lower),
    );
  }, [query, state.history]);

  return (
    <Panel
      title="방문 기록"
      subtitle={`최근 ${state.history.length}개 항목`}
      onClose={onClose}
      actions={
        state.history.length > 0 ? (
          <button
            className="button subtle"
            onClick={() => {
              if (window.confirm('방문 기록을 모두 지울까요?')) run({ type: 'history', action: 'clear' });
            }}
          >
            <Trash size={15} /> 전체 삭제
          </button>
        ) : undefined
      }
    >
      {state.history.length > 0 && (
        <div className="search-field">
          <Search size={16} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="제목이나 주소로 검색"
            spellCheck={false}
          />
        </div>
      )}
      {items.length === 0 ? (
        <Empty title="기록이 없습니다" hint="페이지를 방문하면 여기에 표시됩니다." />
      ) : (
        <div className="list">
          {items.map((item) => (
            <div
              key={item.id}
              className="list-row clickable"
              onClick={() => {
                navigate(item.url);
                onClose();
              }}
            >
              <span className="list-badge history">{hostOf(item.url).charAt(0).toUpperCase()}</span>
              <span className="list-main">
                <span className="list-title">{item.title}</span>
                <span className="list-url">{item.url}</span>
              </span>
              <span className="list-meta">{timeOf(item.visitedAt)}</span>
              <button
                className="icon-button small"
                title="삭제"
                onClick={(event) => {
                  event.stopPropagation();
                  run({ type: 'history', action: 'remove', id: item.id });
                }}
              >
                <Close size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function downloadLabel(item: DownloadInfo): string {
  if (item.state === 'progressing') {
    if (item.totalBytes > 0) {
      return `${Math.round((item.receivedBytes / item.totalBytes) * 100)}%`;
    }
    return '다운로드 중';
  }
  if (item.state === 'completed') return '완료';
  if (item.state === 'cancelled') return '취소됨';
  return '실패';
}

export function DownloadsPanel({ state, run, onClose }: BaseProps) {
  return (
    <Panel title="다운로드" subtitle={`${state.downloads.length}개 항목`} onClose={onClose}>
      {state.downloads.length === 0 ? (
        <Empty title="다운로드가 없습니다" hint="파일을 내려받으면 진행 상황이 여기에 표시됩니다." />
      ) : (
        <div className="list">
          {state.downloads.map((item) => {
            const progress =
              item.totalBytes > 0 ? Math.min(100, (item.receivedBytes / item.totalBytes) * 100) : 0;
            return (
              <div key={item.id} className="download-row">
                <span className="list-badge download">
                  <Download size={15} />
                </span>
                <div className="download-main">
                  <div className="download-top">
                    <span className="list-title">{item.filename}</span>
                    <span className={`download-state ${item.state}`}>{downloadLabel(item)}</span>
                  </div>
                  <div className="download-path">{item.path}</div>
                  {item.state === 'progressing' && (
                    <div className="progress-bar">
                      <span style={{ width: `${progress}%` }} />
                    </div>
                  )}
                </div>
                <div className="download-actions">
                  <button
                    className="icon-button small"
                    title="폴더에서 보기"
                    onClick={() => run({ type: 'downloads', action: 'reveal', id: item.id })}
                  >
                    <Folder size={14} />
                  </button>
                  <button
                    className="icon-button small"
                    title="목록에서 제거"
                    onClick={() => run({ type: 'downloads', action: 'remove', id: item.id })}
                  >
                    <Close size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Panel>
  );
}
