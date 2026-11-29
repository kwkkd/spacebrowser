import { useMemo, useState } from 'react';
import type { Command, SearchEngine, Settings, ThemeMode, UIState } from '../shared/types';
import { Check, Close, Copy, External, Eye, EyeOff, Folder, Reload, Sparkles, Trash } from './Icons';

interface Props {
  state: UIState;
  run: (command: Command) => void;
  notify: (message: string) => void;
  onClose: () => void;
  onShowWelcome: () => void;
}

type ClientTab = 'claude' | 'cursor' | 'codex' | 'opencode';

function Toggle({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  description?: string;
}) {
  return (
    <label className="toggle-row">
      <span>
        <span className="row-title">{label}</span>
        {description && <span className="row-desc">{description}</span>}
      </span>
      <button
        type="button"
        className={`switch ${checked ? 'on' : ''}`}
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
      >
        <span className="knob" />
      </button>
    </label>
  );
}

export function SettingsPanel({ state, run, notify, onClose, onShowWelcome }: Props) {
  const [tokenVisible, setTokenVisible] = useState(false);
  const [client, setClient] = useState<ClientTab>('claude');
  const [copied, setCopied] = useState<string | null>(null);
  const [cheatCodes, setCheatCodes] = useState(() => state.settings.cheatCodes.join(', '));

  const copy = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      notify(`${label} 복사됨`);
      setTimeout(() => setCopied(null), 1600);
    } catch {
      notify('클립보드에 복사하지 못했습니다');
    }
  };

  const { endpoint, token, port } = state.mcp;
  const stdioCommand = state.app.isPackaged
    ? `"${state.app.exePath}" --mcp-stdio`
    : `"${state.app.exePath}" "${state.app.appPath}" --mcp-stdio`;

  const snippets = useMemo(() => {
    const claude = `claude mcp add --transport http spacebrowser ${endpoint} \\\n  --header "Authorization: Bearer ${token}"`;
    const cursor = JSON.stringify(
      {
        mcpServers: {
          spacebrowser: {
            url: endpoint,
            headers: { Authorization: `Bearer ${token}` },
          },
        },
      },
      null,
      2,
    );
    const codex = `[mcp_servers.spacebrowser]\ncommand = ${JSON.stringify(
      state.app.exePath,
    )}\nargs = [${state.app.isPackaged ? '' : `${JSON.stringify(state.app.appPath)}, `}"--mcp-stdio"]`;
    const opencode = JSON.stringify(
      {
        $schema: 'https://opencode.ai/config.json',
        mcp: {
          servers: {
            spacebrowser: {
              type: 'remote',
              url: endpoint,
              oauth: false,
              headers: { Authorization: `Bearer ${token}` },
            },
          },
        },
      },
      null,
      2,
    );
    return { claude, cursor, codex, opencode };
  }, [endpoint, token, state.app]);

  const activeSnippet = snippets[client];

  const updateSetting = (patch: Partial<Settings>) => run({ type: 'settings', patch });

  return (
    <div className="screen">
      <div className="screen-header">
        <div className="screen-title">
          <span className="screen-icon">
            <Sparkles size={17} />
          </span>
          <div>
            <h1>설정</h1>
            <p>SpaceBrowser {state.app.version} · Chromium {state.app.chrome.split('.')[0]}</p>
          </div>
        </div>
        <button className="icon-button" onClick={onClose} title="닫기 (Esc)">
          <Close />
        </button>
      </div>

      <div className="screen-body">
        <section className="card">
          <div className="card-head">
            <div>
              <h2>MCP 서버</h2>
              <p>에이전트가 이 브라우저를 조종하는 로컬 엔드포인트입니다.</p>
            </div>
            <span className={`status-pill ${state.mcp.running ? 'on' : 'off'}`}>
              <span className="mcp-dot" />
              {state.mcp.running ? `실행 중 · :${port}` : '중지됨'}
            </span>
          </div>

          <div className="field-row">
            <div className="field-label">엔드포인트</div>
            <div className="field-value">
              <code>{endpoint || `http://127.0.0.1:${port}/mcp`}</code>
              <button
                className="mini-button"
                onClick={() => copy(endpoint || `http://127.0.0.1:${port}/mcp`, '엔드포인트')}
              >
                <Copy size={14} />
              </button>
            </div>
          </div>

          <div className="field-row">
            <div className="field-label">액세스 토큰</div>
            <div className="field-value">
              <code className="token">{tokenVisible ? token : `${token.slice(0, 6)}••••••••${token.slice(-4)}`}</code>
              <button className="mini-button" onClick={() => setTokenVisible((value) => !value)} title="보기">
                {tokenVisible ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
              <button className="mini-button" onClick={() => copy(token, '토큰')} title="복사">
                <Copy size={14} />
              </button>
            </div>
          </div>

          <div className="muted-line">
            호출 {state.mcp.calls}회
            {state.mcp.lastCallAt ? ` · 마지막 ${new Date(state.mcp.lastCallAt).toLocaleTimeString('ko-KR')}` : ''}
            {state.mcp.error ? ` · 오류: ${state.mcp.error}` : ''}
          </div>

          <div className="button-row">
            <button className="button" onClick={() => run({ type: 'mcp', action: 'restart' })}>
              <Reload size={15} /> 서버 재시작
            </button>
            <button className="button subtle" onClick={() => run({ type: 'update', action: 'check' })}>
              <Reload size={15} /> 업데이트 확인
            </button>
            <button
              className="button subtle"
              onClick={() => {
                if (window.confirm('토큰을 새로 만들까요? 기존에 연결된 클라이언트는 다시 설정해야 합니다.')) {
                  void run({ type: 'mcp', action: 'newToken' });
                  notify('새 토큰을 만들었습니다');
                }
              }}
            >
              토큰 재발급
            </button>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2>에이전트 연결</h2>
              <p>사용 중인 코딩 에이전트에 아래 설정을 붙여 넣으세요. 앱이 꺼져 있으면 첫 연결 때 자동으로 실행됩니다.</p>
            </div>
          </div>

          <div className="segmented">
            <button className={client === 'claude' ? 'active' : ''} onClick={() => setClient('claude')}>
              Claude Code
            </button>
            <button className={client === 'cursor' ? 'active' : ''} onClick={() => setClient('cursor')}>
              Cursor
            </button>
            <button className={client === 'codex' ? 'active' : ''} onClick={() => setClient('codex')}>
              Codex
            </button>
            <button className={client === 'opencode' ? 'active' : ''} onClick={() => setClient('opencode')}>
              OpenCode
            </button>
          </div>

          <div className="snippet">
            <div className="snippet-head">
              <span>
                {client === 'claude' && '터미널에서 실행'}
                {client === 'cursor' && '~/.cursor/mcp.json 에 추가'}
                {client === 'codex' && '~/.codex/config.toml 에 추가'}
                {client === 'opencode' && 'opencode.json 의 mcp.servers 에 추가'}
              </span>
              <button className="mini-button" onClick={() => copy(activeSnippet, '설정')}>
                {copied === '설정' ? <Check size={14} /> : <Copy size={14} />}
              </button>
            </div>
            <pre>{activeSnippet}</pre>
          </div>

          <div className="muted-line">
            stdio 방식: <code>{stdioCommand}</code>
            <button className="mini-button" onClick={() => copy(stdioCommand, 'stdio 명령')}>
              <Copy size={13} />
            </button>
          </div>
          <div className="connection-list">
            {state.connections.map((connection) => (
              <div className="field-row" key={connection.id}>
                <div className="field-label">{connection.label}</div>
                <div className="field-value">
                  <span className={`status-pill ${connection.configured ? 'on' : 'off'}`}>
                    <span className="mcp-dot" />
                    {connection.configured ? '자동 등록됨' : '등록 실패'}
                  </span>
                  {connection.error && <span className="row-desc">{connection.error}</span>}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2>환경설정</h2>
              <p>주소창 검색과 화면 테마를 설정합니다.</p>
            </div>
          </div>

          <div className="select-row">
            <div>
              <span className="row-title">검색엔진</span>
              <span className="row-desc">주소창에 검색어를 입력했을 때 사용합니다.</span>
            </div>
            <select
              value={state.settings.searchEngine}
              onChange={(event) =>
                updateSetting({ searchEngine: event.target.value as SearchEngine })
              }
            >
              <option value="google">Google</option>
              <option value="naver">Naver</option>
              <option value="daum">Daum</option>
              <option value="bing">Bing</option>
              <option value="duckduckgo">DuckDuckGo</option>
            </select>
          </div>

          <div className="select-row">
            <div>
              <span className="row-title">테마</span>
              <span className="row-desc">시스템 설정을 따르거나 직접 고릅니다.</span>
            </div>
            <select
              value={state.settings.theme}
              onChange={(event) => updateSetting({ theme: event.target.value as ThemeMode })}
            >
              <option value="system">시스템</option>
              <option value="light">라이트</option>
              <option value="dark">다크</option>
            </select>
          </div>

          <Toggle
            checked={state.settings.launchAtLogin}
            onChange={(value) => updateSetting({ launchAtLogin: value })}
            label="로그인 시 자동 실행"
            description="부팅하면 SpaceBrowser를 백그라운드에서 실행합니다."
          />
          <Toggle
            checked={state.settings.autoConnectAgents}
            onChange={(value) => updateSetting({ autoConnectAgents: value })}
            label="AI 에이전트 자동 연결"
            description="앱 실행 시 Claude, Cursor, Codex, OpenCode 설정에 MCP 브리지를 자동 등록합니다."
          />
          <Toggle
            checked={state.settings.allowEval}
            onChange={(value) => updateSetting({ allowEval: value })}
            label="페이지 JavaScript 실행 허용"
            description="eval 도구로 페이지 컨텍스트에서 스크립트를 실행할 수 있습니다."
          />
          <Toggle
            checked={state.settings.gamingMode}
            onChange={(value) => updateSetting({ gamingMode: value })}
            label="클라우드 게임 모드"
            description="게임 중 화면 절전을 막고 컨트롤러·전체화면 사용에 맞게 브라우저를 유지합니다."
          />
          <Toggle
            checked={state.settings.cheatKeysEnabled}
            onChange={(value) => updateSetting({ cheatKeysEnabled: value })}
            label="게임용 치트키 감지"
            description="게임 페이지에서 등록된 문자열을 입력하면 spacebrowser-cheat 이벤트를 전달합니다."
          />
          <Toggle
            checked={state.settings.autoFillLogins}
            onChange={(value) => updateSetting({ autoFillLogins: value })}
            label="가져온 로그인 정보 자동 입력"
            description="가져온 계정과 일치하는 로그인 페이지를 열면 아이디와 비밀번호만 입력합니다. 제출은 하지 않습니다."
          />
          <div className="button-row">
            <button className="button subtle" onClick={() => void run({ type: 'auth', action: 'import-passwords' })}>
              브라우저 비밀번호 CSV 가져오기
            </button>
          </div>
          <div className="muted-line">
            Chrome, Edge, Firefox의 비밀번호 내보내기 CSV를 지원합니다. 가져온 원본 CSV는 작업 후 직접 삭제하세요.
          </div>
          <div className="field-row">
            <div className="field-label">치트키 목록</div>
            <div className="field-value stacked">
              <textarea
                value={cheatCodes}
                onChange={(event) => setCheatCodes(event.target.value)}
                onBlur={() =>
                  updateSetting({
                    cheatCodes: cheatCodes
                      .split(/[,\n]/)
                      .map((value) => value.replace(/[^a-z0-9]/gi, '').toUpperCase())
                      .filter((value) => value.length >= 2)
                      .slice(0, 20),
                  })
                }
                placeholder="GODMODE, UNLOCK, NOCLIP"
                rows={2}
                spellCheck={false}
              />
              <span className="row-desc">쉼표 또는 줄바꿈으로 구분합니다. Gaming Mode에서만 감지됩니다.</span>
            </div>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2>단축키</h2>
              <p>브라우저를 빠르게 다루는 키 조합입니다.</p>
            </div>
            <button className="button subtle" onClick={onShowWelcome}>
              <Sparkles size={14} /> 사용 가이드
            </button>
          </div>
          <div className="shortcut-grid">
            <span>주소창</span>
            <div className="shortcut-keys">
              <kbd>Ctrl</kbd>
              <kbd>L</kbd>
            </div>
            <span>새 탭</span>
            <div className="shortcut-keys">
              <kbd>Ctrl</kbd>
              <kbd>T</kbd>
            </div>
            <span>탭 닫기</span>
            <div className="shortcut-keys">
              <kbd>Ctrl</kbd>
              <kbd>W</kbd>
            </div>
            <span>닫은 탭 다시 열기</span>
            <div className="shortcut-keys">
              <kbd>Ctrl</kbd>
              <kbd>Shift</kbd>
              <kbd>T</kbd>
            </div>
            <span>페이지에서 찾기</span>
            <div className="shortcut-keys">
              <kbd>Ctrl</kbd>
              <kbd>F</kbd>
            </div>
            <span>확대 / 축소 / 초기화</span>
            <div className="shortcut-keys">
              <kbd>Ctrl</kbd>
              <kbd>+ / − / 0</kbd>
            </div>
            <span>Space 전환</span>
            <div className="shortcut-keys">
              <kbd>Ctrl</kbd>
              <kbd>1…9</kbd>
            </div>
            <span>탭 전환</span>
            <div className="shortcut-keys">
              <kbd>Ctrl</kbd>
              <kbd>Tab</kbd>
            </div>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2>데이터</h2>
              <p>쿠키, 로그인 세션, 북마크, 기록은 이 컴퓨터에만 저장됩니다.</p>
            </div>
          </div>
          <div className="field-row">
            <div className="field-label">데이터 폴더</div>
            <div className="field-value">
              <code>{state.app.userData}</code>
            </div>
          </div>
          <div className="button-row">
            <button className="button" onClick={() => run({ type: 'data', action: 'openFolder' })}>
              <Folder size={15} /> 폴더 열기
            </button>
            <button
              className="button subtle"
              onClick={() => {
                if (window.confirm('방문 기록을 모두 지울까요?')) {
                  void run({ type: 'history', action: 'clear' });
                  notify('방문 기록을 지웠습니다');
                }
              }}
            >
              <Trash size={15} /> 기록 지우기
            </button>
          </div>
        </section>

        <section className="card about">
          <div>
            <h2>SpaceBrowser</h2>
            <p>사람과 AI 에이전트가 함께 쓰는 MCP 브라우저. 공개 라이선스 MIT.</p>
          </div>
          <div className="about-grid">
            <span>앱</span>
            <code>{state.app.version}</code>
            <span>Electron</span>
            <code>{state.app.electron}</code>
            <span>Chromium</span>
            <code>{state.app.chrome}</code>
            <span>플랫폼</span>
            <code>{state.app.platform}</code>
          </div>
          <button className="button subtle" onClick={() => run({ type: 'external', url: 'https://modelcontextprotocol.io' })}>
            <External size={14} /> MCP 알아보기
          </button>
        </section>
      </div>
    </div>
  );
}
