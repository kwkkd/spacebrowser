<p align="center">
  <img src="build/icon.png" width="120" alt="SpaceBrowser icon" />
</p>

<h1 align="center">SpaceBrowser</h1>

<p align="center">
  AI 에이전트가 MCP로 직접 조종하는 데스크톱 브라우저<br />
  <strong>내 브라우징은 그대로, 에이전트는 격리된 Space에서.</strong>
</p>

![SpaceBrowser UI](build/screenshot-main.png)

SpaceBrowser는 사람과 AI 에이전트가 같은 브라우저를 함께 쓰도록 만든 Electron 앱입니다. 사람은 **Personal Space**에서 평소처럼 탭을 쓰고, 에이전트는 **Agent Space**라는 별도의 탭 그룹에서 작업합니다. 에이전트는 Model Context Protocol(MCP) 서버를 통해 페이지를 열고, 접근성 트리를 읽고, `e1`, `e2` 같은 ref로 요소를 클릭·입력합니다.

- 플랫폼: **Linux(x64)**, **Windows(x64)**
- MCP 전송: **Streamable HTTP**(`127.0.0.1:8765/mcp`) + **stdio 브리지**(앱 자동 실행)
- 보안: 로컬 바인딩, Bearer 토큰 인증, Host 헤더 검증, `contextIsolation` + `sandbox` 렌더러
- MCP 도구: **34개**

---

## 주요 기능

### 사람과 에이전트의 공간 분리
- Personal Space와 여러 개의 Agent Space를 동시에 유지합니다.
- 에이전트 작업은 Personal Space의 탭·스크롤·세션을 건드리지 않습니다.
- Space마다 색상, 탭 목록, 활성 탭을 독립적으로 관리하고 재시작 후 세션을 복원합니다.

### 에이전트 친화적 자동화 엔진
- **접근성 트리 스냅샷**: 버튼·링크·입력·셀렉트를 역할/이름/ref로 노출합니다.
- **ref 기반 조작**: `click`, `fill`, `hover`, `select_option`, `press_key`가 ref를 받습니다.
- **Shadow DOM 지원**: 열린 shadow root 내부 요소까지 찾아서 조작합니다.
- **크로스오리진 iframe 지원**: WebFrameMain 기반으로 OOPIF 내부를 스냅샷하고 클릭·입력합니다.
- **백그라운드 동작**: 화면에 보이지 않는 Space에서도 DOM 이벤트로 클릭·입력·스크롤이 동작합니다.
- **대기·스크린샷·콘솔 로그·JS 평가**: 로딩/텍스트/셀렉터 대기, PNG 캡처, `console` 수집, `eval`을 제공합니다.
- **다운로드 관리**: 다운로드 목록과 완료 대기를 제공합니다.

### 편의 기능
- 한국어 UI, 라이트/다크 테마, Space 탭 바, 주소창 자동완성, 북마크·방문 기록.
- 새 탭 페이지(`spacebrowser://newtab`), 검색엔진 선택, 로그인 시 자동 실행 옵션.
- 설정 화면에서 MCP 상태·호출 수·토큰을 확인하고, Claude Code/Cursor/Codex/OpenCode용 설정 스니펫을 복사할 수 있습니다.
- **에이전트 자동 연결**: 기본적으로 앱 시작 시 Claude, Cursor, Codex, OpenCode의 MCP 설정에 로컬 stdio 브리지를 자동 등록합니다. 기존 설정은 `.bak`으로 백업하며, 토큰은 에이전트 설정 파일에 저장하지 않습니다.
- **찾기 바**(`Ctrl+F`): 페이지 내 검색, 매치 수 표시, 이전/다음 이동.
- **줌 컨트롤**: 툴바 배율 칩과 `Ctrl++`/`Ctrl+-`/`Ctrl+0`, 탭별 배율 유지.
- **탭 우클릭 메뉴**: 탭 복제, 닫기, 다른 탭 모두 닫기, 닫은 탭 다시 열기, Personal로 이동.
- **닫은 탭 다시 열기**(`Ctrl+Shift+T`): 최근 닫은 탭 20개까지 기록.
- **오류 복구 화면**: 페이지 로드 실패 시 "다시 시도 / 뒤로 가기" 안내를 표시합니다.
- **에이전트 작업 표시**: AI Space 배지 옆에 "에이전트 작업 중" 펄스와 마지막 도구 이름이 나타납니다.
- **첫 실행 가이드**: 엔드포인트·토큰·Claude 연결 명령을 복사할 수 있는 환영 화면. 설정의 "사용 가이드"로 다시 열 수 있습니다.
- **클라우드 게임 모드**: 설정에서 켜면 게임 중 디스플레이 절전을 막고, 툴바의 `게임 시작` 버튼으로 즉시 전체화면에 들어갑니다.
- **게임 입력 지원**: HTML5 게임의 전체화면·Pointer Lock·게임패드·미디어 권한을 허용하며, `F11`로 브라우저 전체화면을 전환합니다.
- **게임용 치트키**: Gaming Mode에서 `GODMODE`, `UNLOCK`, `NOCLIP` 같은 등록 문자열을 입력하면 게임 페이지에 `spacebrowser-cheat` 이벤트와 `SPACEBROWSER_CHEAT` 메시지를 전달합니다. 설정에서 치트키 감지와 목록을 변경할 수 있습니다.
- **브라우저 로그인 정보 가져오기**: Chrome·Edge·Firefox에서 내보낸 비밀번호 CSV를 설정에서 가져오면 운영체제 보안 저장소로 암호화하고, 일치하는 로그인 페이지에 아이디와 비밀번호를 자동 입력합니다. 보안을 위해 로그인 제출은 자동으로 하지 않습니다.
- **보안 기본값**: 페이지 JavaScript 평가, 카메라·마이크·MIDI·알림 권한은 기본적으로 차단합니다. MCP 인증 토큰은 `Authorization: Bearer` 헤더로만 전달되며 URL 쿼리에는 허용하지 않습니다.
- **자동 업데이트**: 패키징된 앱은 시작 후와 6시간마다 GitHub Releases를 확인하고, 새 버전을 백그라운드에서 다운로드한 뒤 다음 종료 시 설치합니다. 설정 화면에서 수동 확인도 할 수 있습니다.
- `Ctrl/Cmd+L`, `Ctrl/Cmd+T`, `Ctrl/Cmd+W`, `Ctrl+Shift+Tab` 등 일반 브라우저 단축키.

### 단축키

| 단축키 | 동작 |
| --- | --- |
| `Ctrl+L` | 주소창 포커스 |
| `Ctrl+T` / `Ctrl+W` | 새 탭 / 탭 닫기 |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 다음 / 이전 탭 |
| `Ctrl+F` | 페이지 내 찾기 |
| `Ctrl++` / `Ctrl+-` / `Ctrl+0` | 확대 / 축소 / 원래 크기 |
| `Ctrl+Shift+T` | 닫은 탭 다시 열기 |
| `Ctrl+R` | 새로고침 |
| `Alt+←` / `Alt+→` | 뒤로 / 앞으로 |

![SpaceBrowser 첫 실행 가이드](build/screenshot-welcome.png)

---

## 설치

### Linux

배포 폴더의 산출물 중 하나를 사용하세요.

**AppImage (설치 없이 실행)**

```bash
chmod +x SpaceBrowser-0.3.5-linux-x86_64.AppImage
./SpaceBrowser-0.3.5-linux-x86_64.AppImage
```

> 일부 배포판에서 `SUID sandbox helper` 오류가 나면 `--no-sandbox`를 붙여 실행하세요. `chrome-sandbox` 권한을 `root:root 4755`로 맞추는 방법도 있습니다.

**Debian/Ubuntu 패키지**

```bash
sudo apt install ./SpaceBrowser-0.3.5-linux-amd64.deb
spacebrowser
```

### Windows

- `SpaceBrowser-0.3.5-win-x64-portable.zip`을 풀고 `SpaceBrowser.exe`를 실행합니다.
- NSIS 설치 파일(`SpaceBrowser-0.3.5-win-x64-setup.exe`)은 Windows 러너에서 `npm run dist:win`으로 만들 수 있습니다. 저장소의 GitHub Actions 워크플로가 태그 푸시 시 설치 파일을 자동으로 업로드합니다.

> 서명되지 않은 빌드이므로 Windows SmartScreen이 경고를 표시할 수 있습니다. “추가 정보 → 실행”을 선택하세요.

### 첫 실행

앱을 실행하면 Personal Space와 새 탭이 열립니다. 우측 상단의 **설정(⚙)** 에서 MCP 서버 상태, 엔드포인트, 토큰을 확인할 수 있습니다. 첫 실행 시 `mcp.json`이 생성됩니다.

새 설치에서는 **AI 에이전트 자동 연결**이 기본 활성화되어 있습니다. SpaceBrowser가 실행될 때 각 에이전트 설정 파일에 `spacebrowser` 로컬 MCP 브리지를 등록하고, 설정 화면에서 등록 상태를 보여줍니다. 설정 파일을 변경한 뒤에는 해당 AI 에이전트를 한 번 재시작해야 새 MCP 서버 목록을 읽습니다. AI 에이전트 계정 로그인이나 GitHub 인증 자체는 각 프로그램의 보안 정책상 SpaceBrowser가 대신 수행하지 않습니다.

- Linux: `~/.config/SpaceBrowser/mcp.json`
- Windows: `%APPDATA%\SpaceBrowser\mcp.json`

---

## 에이전트에 연결하기

### 방법 1: Streamable HTTP (권장)

설정 화면에 표시되는 엔드포인트와 토큰을 사용합니다.

```text
http://127.0.0.1:8765/mcp
Authorization: Bearer <토큰>
```

**Claude Code**

```bash
claude mcp add --transport http spacebrowser http://127.0.0.1:8765/mcp \
  --header "Authorization: Bearer <토큰>"
```

**Cursor** — `~/.cursor/mcp.json`

```json
{
  "mcpServers": {
    "spacebrowser": {
      "url": "http://127.0.0.1:8765/mcp",
      "headers": { "Authorization": "Bearer <토큰>" }
    }
  }
}
```

**Codex** — `~/.codex/config.toml`

```toml
[mcp_servers.spacebrowser]
url = "http://127.0.0.1:8765/mcp"
http_headers = { Authorization = "Bearer <토큰>" }
```

**OpenCode** — 프로젝트의 `opencode.json` 또는 전역 `~/.config/opencode/opencode.json`의 `mcp.servers`에 추가합니다.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "spacebrowser": {
        "type": "remote",
        "url": "http://127.0.0.1:8765/mcp",
        "oauth": false,
        "headers": { "Authorization": "Bearer <토큰>" }
      }
    }
  }
}
```

OpenCode CLI를 사용하는 경우에는 다음처럼 등록할 수도 있습니다.

```bash
opencode mcp add spacebrowser --global --url http://127.0.0.1:8765/mcp \
  --header 'Authorization=Bearer <토큰>'
opencode mcp list
```

또는 SpaceBrowser의 stdio 브리지를 사용하려면 설정 화면에서 OpenCode 탭을 선택하거나 다음 명령을 실행합니다.

```bash
node scripts/install-mcp.mjs --client opencode
node scripts/install-mcp.mjs --client opencode --http
```

### 방법 2: stdio 브리지 (앱 자동 실행)

MCP 클라이언트가 stdio만 지원하거나, 앱이 꺼져 있을 때 자동으로 띄우고 싶을 때 사용합니다. 브리지는 앱이 내려준 `mcp.json`을 읽고, 앱이 없으면 실행한 뒤 HTTP 서버에 연결합니다.

```json
{
  "mcpServers": {
    "spacebrowser": {
      "command": "node",
      "args": ["/opt/SpaceBrowser/resources/mcp/bin/mcp-stdio.mjs"],
      "env": { "SPACEBROWSER_EXE": "/opt/SpaceBrowser/spacebrowser" }
    }
  }
}
```

Windows 포터블 빌드에서는 경로를 각각 `...\resources\mcp\bin\mcp-stdio.mjs`, `...\SpaceBrowser.exe`로 바꿉니다. 설치 스크립트가 이 설정을 대신 만들어 줄 수도 있습니다.

```bash
node scripts/install-mcp.mjs --client claude   # Claude Desktop 설정에 병합
node scripts/install-mcp.mjs --client cursor   # ~/.cursor/mcp.json 에 병합
node scripts/install-mcp.mjs --client opencode # ~/.config/opencode/opencode.json 에 병합
node scripts/install-mcp.mjs                   # 설정 스니펫만 출력
node scripts/install-mcp.mjs --http            # HTTP 방식으로 출력/병합
```

### 연결 확인

에이전트에게 다음을 요청하세요.

```text
browser_status를 호출해서 SpaceBrowser 상태를 알려줘.
그다음 에이전트 Space를 만들고 example.com을 열어 스냅샷을 보여줘.
```

정상이라면 `SpaceBrowser 0.3.5 · Chromium ...`, MCP 상태, Space/탭 목록이 반환됩니다.

---

## MCP 도구

총 34개 도구가 등록됩니다.

| 분류 | 도구 | 설명 |
| --- | --- | --- |
| 상태 | `browser_status` | 버전, MCP 상태, Space·탭 목록 |
| Space | `space_list`, `space_create`, `space_switch`, `space_close` | 에이전트 작업 공간 관리 |
| 탭 | `tab_list`, `tab_new`, `tab_select`, `tab_close`, `tab_move`, `tab_duplicate` | 탭 생성·전환·이동·복제 |
| 탐색 | `navigate`, `go_back`, `go_forward`, `reload` | URL 이동, 기록 이동, 새로고침 |
| 읽기 | `snapshot`, `read_page`, `screenshot`, `save_screenshot`, `console_logs`, `eval` | 접근성 스냅샷, 본문 텍스트, PNG, 파일 저장, 콘솔, JS |
| 조작 | `click`, `fill`, `type_text`, `press_key`, `scroll`, `select_option`, `hover` | ref/selector/text 기반 조작 |
| 페이지 | `find`, `zoom` | 페이지 내 찾기, 탭 배율 조절 |
| 파일 | `upload_file` | `<input type="file">`에 로컬 파일 업로드 |
| 대기 | `wait_for` | 셀렉터·텍스트·URL·시간 대기 |
| 다운로드 | `downloads_list`, `download_wait` | 다운로드 확인과 완료 대기 |

### 사용 흐름

1. `space_create`로 에이전트 전용 Space를 만듭니다. (`space` 인자를 생략하면 기본 Agent Space 사용)
2. `navigate`로 페이지를 엽니다.
3. `snapshot`으로 접근성 트리와 ref를 얻습니다.
4. `click`, `fill`, `select_option`을 ref로 호출합니다.
5. 페이지가 바뀌면 **새 스냅샷을 받아 새 ref를 사용합니다.** ref는 탐색 후 만료됩니다.
6. 필요하면 `wait_for`로 텍스트/셀렉터를 기다리고, `screenshot`으로 화면을 확인합니다.

```text
1) space_create {"name": "리서치"}
2) navigate {"space": "s2", "url": "https://news.ycombinator.com"}
3) snapshot {"space": "s2"}
   → [e1] link "Hacker News" ...
4) click {"space": "s2", "ref": "e1"}
5) wait_for {"space": "s2", "text": "Comments", "timeout_ms": 10000}
```

`upload_file`, `save_screenshot`, `download_wait`는 각각 선택한 Space의 다운로드/업로드 경로를 사용합니다. `save_screenshot`은 `path`를 생략하면 다운로드 폴더에 저장합니다.

### 기존 브라우저 로그인 정보

설정의 **브라우저 비밀번호 CSV 가져오기**에서 Chrome, Edge 또는 Firefox가 내보낸 CSV를 선택할 수 있습니다. 비밀번호는 SpaceBrowser의 운영체제 보안 저장소로 암호화되어 `credentials.json`에 저장되며, 일치하는 사이트의 로그인 폼을 열면 자동 입력됩니다. 제출 버튼은 자동으로 누르지 않으므로 사용자가 내용을 확인한 뒤 직접 로그인할 수 있습니다.

브라우저의 로그인 세션 쿠키는 브라우저와 운영체제에 따라 암호화되고 앱에 바인딩될 수 있어 데이터베이스를 단순 복사하는 방식으로 안정적으로 가져올 수 없습니다. 따라서 기존 브라우저에서 이미 로그인된 세션을 그대로 복사하는 기능은 제공하지 않으며, 비밀번호 CSV를 통한 명시적 가져오기 방식을 사용합니다. CSV에는 평문 비밀번호가 들어 있으므로 가져온 뒤 원본 파일을 직접 삭제하세요.

### 게임용 치트키 연동

치트키는 범용 게임에 자동으로 치트 효과를 주입하는 기능이 아니라, 게임이 이벤트를 받아 처리할 수 있도록 하는 브리지입니다. 설정의 **게임용 치트키 감지**를 켜고 목록을 입력한 뒤 Gaming Mode에서 해당 문자열을 순서대로 입력하세요. 기본값은 `GODMODE`, `UNLOCK`, `NOCLIP`입니다. 입력된 키는 게임에도 그대로 전달되므로 기존 WASD·숫자 입력을 막지 않습니다.

게임 페이지에서는 다음처럼 사용할 수 있습니다.

```js
window.addEventListener('spacebrowser-cheat', (event) => {
  const code = event.detail?.code;
  if (code === 'GODMODE') window.game?.player?.enableInvincible?.();
});

window.addEventListener('message', (event) => {
  if (event.data?.type === 'SPACEBROWSER_CHEAT') {
    console.log('Cheat code:', event.data.code);
  }
});
```

---

## 보안 모델

- MCP 서버는 `127.0.0.1`에만 바인딩되며, 모든 요청은 32바이트 이상의 Bearer 토큰을 요구합니다. 토큰은 `0600` 권한의 `mcp.json`에 저장됩니다.
- `Host` 헤더가 `127.0.0.1`, `localhost`, `[::1]`이 아니면 403으로 거부해 DNS 리바인딩을 차단합니다.
- 모든 도구 호출은 120초 타임아웃이 적용되어 멈춘 작업이 서버를 붙잡지 않습니다.
- 앱은 단일 인스턴스로 동작하고, 두 번째 실행은 기존 창을 활성화합니다.
- 렌더러는 `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`로 격리되며, preload는 화이트리스트 IPC만 노출합니다.
- `eval` 도구는 페이지 컨텍스트에서만 실행됩니다. 신뢰할 수 없는 MCP 클라이언트를 연결하지 마세요.
- 설정에서 **토큰 재발급**을 누르면 기존 클라이언트 연결이 즉시 무효화됩니다.

---

## 소스에서 빌드

```bash
npm install
npm run build        # esbuild 번들 → dist/
npm start            # 빌드 후 실행
npm run typecheck    # tsc --noEmit
npm run test:e2e     # Xvfb 등 디스플레이가 필요 (Linux)
```

배포 패키지:

```bash
npm run dist:linux   # release/*.AppImage, release/*.deb
npm run dist:win     # Windows에서 실행 (NSIS 설치 파일)
```

Windows 설치 파일을 Linux에서 크로스빌드하려면 Wine이 필요합니다. Wine이 없다면 `release/win-unpacked`를 zip으로 묶어 포터블 빌드로 배포하거나, `.github/workflows/build.yml`의 Windows 러너를 사용하세요.

### 자동 업데이트 릴리스

자동 업데이트는 GitHub Releases를 배포 채널로 사용합니다. `package.json`의 `build.publish`에 있는 `owner`와 `repo`를 실제 저장소로 맞춘 뒤, `v0.3.3`처럼 `v` 접두사가 붙은 태그를 푸시하면 GitHub Actions가 Linux AppImage/deb, Windows NSIS 설치 파일과 `latest.yml`/`latest-linux.yml` 메타데이터를 릴리스에 업로드합니다. 저장소의 Actions에 `contents: write` 권한과 기본 `GITHUB_TOKEN`이 필요합니다.

개발 모드와 테스트 실행에서는 업데이트 확인을 하지 않습니다. 설치된 앱에서만 동작하며, 서명되지 않은 Windows 빌드는 SmartScreen 경고가 표시될 수 있습니다. 이 프로젝트의 GitHub 저장소는 [`kwkkd/spacebrowser`](https://github.com/kwkkd/spacebrowser)입니다.

### E2E 테스트

`test/e2e.mjs`는 Xvfb에서 앱을 띄우고 실제 MCP 클라이언트로 다음을 검증합니다.

- 토큰 없는 요청 401 거부, 잘못된 Host 403 거부, 도구 34개 노출
- Space 생성, 탐색, 스냅샷/ref, 링크 클릭과 뒤로 가기
- 텍스트 입력, 셀렉트, 제출, 지연 콘텐츠 대기
- Shadow DOM 클릭, 크로스오리진 iframe 클릭
- 스크린샷(인라인/파일 저장), 찾기, 줌, 파일 업로드, 탭 복제
- 탭 관리, Personal Space 무간섭, Space 정리

```bash
Xvfb :99 -screen 0 1440x900x24 &
DISPLAY=:99 node test/e2e.mjs
```

---

## 구조

```text
src/main/
  index.ts            앱 엔트리, 프로토콜/MCP 시작, stdio 모드
  spaces.ts           SpaceManager, WebContentsView 탭, 레이아웃, 세션
  store.ts            settings/bookmarks/history/session JSON 저장
  automation/
    cdp.ts            디버거 세션 래퍼
    snapshot.ts       접근성 트리 스냅샷 + ref 생성
    actions.ts        ref/selector 기반 클릭·입력·키·스크롤
    frames.ts         WebFrameMain 기반 iframe 스냅샷/조작
    engine.ts         고수준 자동화 API
  mcp/
    server.ts         Streamable HTTP 서버, Bearer 인증
    tools.ts          34개 MCP 도구
    bridge.ts         stdio ↔ HTTP 브리지
src/renderer/         React UI (탭 바, 설정, 패널)
test/                 E2E 테스트와 픽스처
```

---

## 알려진 제한

- **화면 밖 Space**: 클릭·입력은 DOM 이벤트로 처리되어 대부분 동작하지만, `isTrusted` 이벤트를 요구하는 사이트나 캔버스 기반 UI는 실제 표시 상태에서 더 잘 동작합니다. 필요하면 `space_switch`로 해당 Space를 화면에 표시하세요.
- **OOPIF**: 크로스오리진 iframe은 Electron `WebFrameMain`으로 접근합니다. 일부 특수 프레임(격리된 샌드박스, detached 프레임)은 접근이 제한될 수 있습니다.
- **키 입력**: 백그라운드 탭에서는 합성 키보드 이벤트로 전달됩니다. Tab 포커스 이동 같은 네이티브 동작은 표시 상태에서 보장됩니다.
- **다운로드**: 앱이 실행 중일 때만 추적되며, 다운로드 폴더는 운영체제 기본값을 사용합니다.
- Windows 설치 파일은 코드 서명이 없습니다. 따라서 SmartScreen 경고가 표시될 수 있으며, 운영 배포에서는 코드 서명 인증서와 보안 저장소 설정을 추가하는 것이 좋습니다.        

---

## 라이선스

MIT License. [LICENSE](LICENSE)를 참고하세요.


























































































































































































































ㅅㅂ 모르겠디
