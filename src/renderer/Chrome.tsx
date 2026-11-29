import { useEffect, useRef, useState } from 'react';
import type { McpInfo } from '../shared/types';
import { Check, Close, Copy, Globe, Lock, Search, Sparkles } from './Icons';

export function FindBar({
  value,
  result,
  onChange,
  onNext,
  onClose,
  inputRef,
}: {
  value: string;
  result: { matches: number; activeMatch: number } | null;
  onChange: (value: string) => void;
  onNext: (forward: boolean) => void;
  onClose: () => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  return (
    <div className="findbar" role="search">
      <Search size={15} />
      <input
        ref={inputRef}
        value={value}
        placeholder="페이지에서 찾기"
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            onNext(!event.shiftKey);
          }
          if (event.key === 'Escape') onClose();
        }}
      />
      <span className="find-count">
        {value ? `${result?.activeMatch ?? 0}/${result?.matches ?? 0}` : ''}
      </span>
      <button className="mini-button" title="이전 (Shift+Enter)" onClick={() => onNext(false)}>
        ↑
      </button>
      <button className="mini-button" title="다음 (Enter)" onClick={() => onNext(true)}>
        ↓
      </button>
      <button className="mini-button" title="닫기 (Esc)" onClick={onClose}>
        <Close size={13} />
      </button>
    </div>
  );
}

export function ZoomMenu({
  zoom,
  onZoom,
  onClose,
}: {
  zoom: number;
  onZoom: (action: 'in' | 'out' | 'reset') => void;
  onClose: () => void;
}) {
  return (
    <>
      <div className="menu-scrim" onMouseDown={onClose} />
      <div className="zoom-menu">
        <button className="mini-button" onClick={() => onZoom('out')} title="축소 (Ctrl+-)">
          −
        </button>
        <button className="zoom-value" onClick={() => onZoom('reset')} title="100%로 초기화 (Ctrl+0)">
          {Math.round(zoom * 100)}%
        </button>
        <button className="mini-button" onClick={() => onZoom('in')} title="확대 (Ctrl++)">
          +
        </button>
      </div>
    </>
  );
}

export function AgentActivity({ label, color }: { label?: string; color: string }) {
  return (
    <div className="agent-activity" style={{ '--space-color': color } as React.CSSProperties}>
      <span className="agent-pulse" />
      <span className="agent-activity-title">에이전트 작업 중</span>
      {label && <span className="agent-activity-action">{label}</span>}
    </div>
  );
}

export function ErrorPage({
  error,
  url,
  canGoBack,
  onRetry,
  onBack,
}: {
  error: string;
  url: string;
  canGoBack: boolean;
  onRetry: () => void;
  onBack: () => void;
}) {
  const secure = url.startsWith('https:');
  return (
    <div className="error-page">
      <div className="error-card">
        <div className="error-mark">
          <Globe size={26} />
        </div>
        <h2>페이지를 열 수 없습니다</h2>
        <p className="error-reason">{error}</p>
        <div className="error-url">
          {secure ? <Lock size={13} /> : <Globe size={14} />}
          <code>{url || '알 수 없는 주소'}</code>
        </div>
        <div className="error-actions">
          <button className="button" onClick={onRetry}>
            다시 시도
          </button>
          <button className="button subtle" disabled={!canGoBack} onClick={onBack}>
            뒤로 가기
          </button>
        </div>
        <p className="error-hint">주소를 확인하거나 네트워크 연결을 점검하세요.</p>
      </div>
    </div>
  );
}

function CopyLine({
  label,
  value,
  copied,
  onCopy,
}: {
  label: string;
  value: string;
  copied: string;
  onCopy: (value: string, label: string) => void;
}) {
  return (
    <div className="welcome-line">
      <span>{label}</span>
      <code>{value}</code>
      <button className="mini-button" onClick={() => onCopy(value, label)} title="복사">
        {copied === label ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </div>
  );
}

export function WelcomeOverlay({
  mcp,
  onClose,
  onOpenSettings,
}: {
  mcp: McpInfo;
  onClose: () => void;
  onOpenSettings: () => void;
}) {
  const [copied, setCopied] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const copy = (value: string, label: string) => {
    void navigator.clipboard.writeText(value);
    setCopied(label);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(''), 1800);
  };
  const endpoint = mcp.endpoint || `http://127.0.0.1:${mcp.port}/mcp`;
  const claude = `claude mcp add --transport http spacebrowser ${endpoint} --header "Authorization: Bearer ${mcp.token}"`;
  return (
    <div className="welcome-scrim">
      <div className="welcome-card">
        <div className="welcome-head">
          <div className="welcome-mark">
            <Sparkles size={24} />
          </div>
          <div>
            <h1>SpaceBrowser에 오신 것을 환영합니다</h1>
            <p>사람의 브라우징과 에이전트의 작업 공간을 분리한 MCP 브라우저입니다.</p>
          </div>
        </div>

        <div className="welcome-steps">
          <div className="welcome-step">
            <span className="step-number">1</span>
            <div>
              <h3>내 공간과 AI 공간</h3>
              <p>
                <strong>Personal</strong>은 내가 쓰는 탭, <strong>Agent Space</strong>는 에이전트가 조종하는
                탭입니다. 에이전트는 Personal Space를 건드리지 않습니다.
              </p>
            </div>
          </div>
          <div className="welcome-step">
            <span className="step-number">2</span>
            <div>
              <h3>에이전트 연결</h3>
              <p>아래 MCP 엔드포인트와 토큰을 사용하는 클라이언트에서 이 브라우저를 조종할 수 있습니다.</p>
              <CopyLine label="엔드포인트" value={endpoint} copied={copied} onCopy={copy} />
              <CopyLine label="토큰" value={mcp.token} copied={copied} onCopy={copy} />
              <CopyLine label="Claude Code" value={claude} copied={copied} onCopy={copy} />
            </div>
          </div>
          <div className="welcome-step">
            <span className="step-number">3</span>
            <div>
              <h3>첫 작업 시켜보기</h3>
              <p>에이전트에게 이렇게 요청해 보세요.</p>
              <button
                className="prompt-sample"
                onClick={() => copy('browser_status를 호출하고, 새 Agent Space에서 example.com을 연 뒤 스냅샷을 보여줘.', '프롬프트')}
              >
                “browser_status를 호출하고, 새 Agent Space에서 example.com을 연 뒤 스냅샷을 보여줘.”
                {copied === '프롬프트' ? <Check size={14} /> : <Copy size={14} />}
              </button>
            </div>
          </div>
        </div>

        <div className="welcome-actions">
          <button className="button subtle" onClick={onOpenSettings}>
            연결 설정 열기
          </button>
          <button className="button" onClick={onClose}>
            시작하기
          </button>
        </div>
        <p className="welcome-foot">설정의 “사용 가이드”에서 이 안내를 다시 볼 수 있습니다.</p>
      </div>
    </div>
  );
}
