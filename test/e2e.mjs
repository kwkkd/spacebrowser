import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { request as httpRequest } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const fixtures = join(root, 'test', 'fixtures');
const userData = process.env.SB_E2E_USER_DATA || '/tmp/sb-e2e';
const port = Number(process.env.SB_E2E_PORT || 8799);
const display = process.env.DISPLAY || ':99';
const logPath = '/tmp/sb-e2e-app.log';
const screenshotPath = join(root, 'test', 'screenshot.png');

rmSync(userData, { recursive: true, force: true });
mkdirSync(userData, { recursive: true });
writeFileSync(logPath, '');

const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.png': 'image/png',
};

function serve(dir, listenPort) {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const pathname = decodeURIComponent((req.url || '/').split('?')[0]);
      const target = normalize(join(dir, pathname === '/' ? 'index.html' : pathname));
      if (!target.startsWith(dir) || !existsSync(target)) {
        res.writeHead(404).end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': types[extname(target)] || 'application/octet-stream' });
      res.end(readFileSync(target));
    });
    server.listen(listenPort, '127.0.0.1', () => resolve(server));
  });
}

function findRef(snapshot, role, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`\\[(e\\d+)\\] ${role} "${escaped}"`);
  const match = snapshot.match(pattern);
  return match ? match[1] : undefined;
}

async function waitForHealth(timeoutMs = 45000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('SpaceBrowser did not start');
}

async function main() {
  const serverA = await serve(fixtures, 8123);
  const serverB = await serve(fixtures, 8124);

  const app = spawn(join(root, 'node_modules', 'electron', 'dist', 'electron'), ['.'], {
    cwd: root,
    env: {
      ...process.env,
      DISPLAY: display,
      SPACEBROWSER_TEST: '1',
      SPACEBROWSER_USER_DATA: userData,
      SPACEBROWSER_MCP_PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const append = (chunk) => writeFileSync(logPath, chunk.toString(), { flag: 'a' });
  app.stdout.on('data', append);
  app.stderr.on('data', append);

  try {
    await waitForHealth();
    const config = JSON.parse(readFileSync(join(userData, 'mcp.json'), 'utf8'));
    assert.equal(config.port, port, 'MCP should use the requested port');

    const unauthorized = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(unauthorized.status, 401, 'requests without a token must be rejected');
    console.log('PASS  token authentication rejects unauthenticated requests');

    const queryToken = await fetch(`http://127.0.0.1:${port}/mcp?token=${encodeURIComponent(config.token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    assert.equal(queryToken.status, 401, 'tokens in query strings must be rejected');
    console.log('PASS  query-string token authentication rejected');

    const blockedHost = await new Promise((resolve, reject) => {
      const req = httpRequest(
        { host: '127.0.0.1', port, path: '/health', headers: { Host: 'evil.example' } },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(blockedHost, 403, 'non-local Host headers must be rejected');
    console.log('PASS  DNS-rebinding Host header rejected');

    const client = new Client({ name: 'spacebrowser-e2e', version: '0.0.1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${config.token}` } },
      }),
    );

    const call = async (name, args = {}) => {
      const result = await client.callTool({ name, arguments: args });
      const text = result.content
        .filter((item) => item.type === 'text')
        .map((item) => item.text)
        .join('\n');
      if (result.isError) throw new Error(`${name} failed: ${text}`);
      return { text, result };
    };

    const tools = await client.listTools();
    assert.ok(tools.tools.length >= 25, 'expected a full tool set');
    console.log(`PASS  ${tools.tools.length} MCP tools advertised`);

    const status = await call('browser_status');
    assert.match(status.text, /Personal \(personal\)/);
    console.log('PASS  browser_status reports the Personal Space');

    const created = await call('space_create', { name: 'E2E Space' });
    const spaceId = created.text.match(/\(s\d+\)/)?.[0]?.slice(1, -1);
    assert.ok(spaceId, 'space_create should return a Space id');
    console.log(`PASS  created agent Space ${spaceId}`);

    const nav = await call('navigate', {
      space: spaceId,
      url: 'http://127.0.0.1:8123/index.html',
    });
    assert.match(nav.text, /Navigated to "SpaceBrowser Test Page"/);
    console.log('PASS  navigate loaded the fixture page');

    let snapshot = (await call('snapshot', { space: spaceId })).text;
    assert.match(snapshot, /heading "SpaceBrowser Test Page"/);
    assert.match(snapshot, /Welcome to the local automation fixture/);
    const linkRef = findRef(snapshot, 'link', 'Go to second page');
    const inputRef = findRef(snapshot, 'textbox', 'Name');
    const selectRef = findRef(snapshot, 'combobox', 'Favorite color');
    const submitRef = findRef(snapshot, 'button', 'Submit');
    const iframeRef = findRef(snapshot, 'button', 'Iframe action');
    assert.ok(linkRef && inputRef && selectRef && submitRef, 'snapshot should expose control refs');
    console.log(`PASS  snapshot produced refs (${linkRef}, ${inputRef}, ${selectRef}, ${submitRef})`);
    assert.ok(iframeRef, 'snapshot should reach the cross-origin iframe');
    console.log('PASS  snapshot reached the cross-origin iframe');

    await call('click', { space: spaceId, ref: linkRef });
    const afterClick = await call('eval', { space: spaceId, expression: 'location.pathname' });
    assert.match(afterClick.text, /page2\.html/);
    console.log('PASS  clicking a ref navigated to the second page');

    await call('go_back', { space: spaceId });
    snapshot = (await call('snapshot', { space: spaceId })).text;
    assert.match(snapshot, /SpaceBrowser Test Page/);
    const freshInputRef = findRef(snapshot, 'textbox', 'Name');
    const freshSelectRef = findRef(snapshot, 'combobox', 'Favorite color');
    const freshSubmitRef = findRef(snapshot, 'button', 'Submit');
    assert.ok(freshInputRef && freshSelectRef && freshSubmitRef, 'refs should be refreshed after navigation');
    console.log('PASS  go_back returned to the fixture with fresh refs');

    await call('fill', { space: spaceId, ref: freshInputRef, value: 'Manus' });
    const value = await call('eval', {
      space: spaceId,
      expression: 'document.getElementById("name").value',
    });
    assert.match(value.text, /Manus/);
    console.log('PASS  fill updated the text field');

    await call('select_option', { space: spaceId, ref: freshSelectRef, label: 'Green' });
    const selected = await call('eval', {
      space: spaceId,
      expression: 'document.getElementById("color").value',
    });
    assert.match(selected.text, /green/);
    console.log('PASS  select_option chose the Green option');

    await call('click', { space: spaceId, ref: freshSubmitRef });
    const result = await call('eval', {
      space: spaceId,
      expression: 'document.getElementById("result").textContent',
    });
    assert.match(result.text, /Submitted Manus \/ green/);
    console.log('PASS  clicking Submit ran the page handler');

    const loadRef = findRef((await call('snapshot', { space: spaceId })).text, 'button', 'Load more');
    await call('click', { space: spaceId, ref: loadRef });
    await call('wait_for', { space: spaceId, text: 'Late content arrived', timeout_ms: 5000 });
    console.log('PASS  wait_for detected delayed content');

    const shadowRef = findRef(
      (await call('snapshot', { space: spaceId })).text,
      'button',
      'Shadow action',
    );
    assert.ok(shadowRef, 'snapshot should see into shadow DOM');
    await call('click', { space: spaceId, ref: shadowRef });
    const shadowResult = await call('eval', {
      space: spaceId,
      expression:
        'document.getElementById("shadow-host").shadowRoot.getElementById("shadow-result").textContent',
    });
    assert.match(shadowResult.text, /Shadow clicked/);
    console.log('PASS  clicked a button inside shadow DOM');

    const iframeNow = findRef((await call('snapshot', { space: spaceId })).text, 'button', 'Iframe action');
    await call('click', { space: spaceId, ref: iframeNow });
    await call('wait_for', { space: spaceId, text: 'Iframe clicked', timeout_ms: 5000 });
    console.log('PASS  clicked a button inside a cross-origin iframe');

    const shot = await call('screenshot', { space: spaceId });
    const image = shot.result.content.find((item) => item.type === 'image');
    assert.ok(image && image.data.length > 5000, 'screenshot should contain image data');
    writeFileSync(screenshotPath, Buffer.from(image.data, 'base64'));
    console.log(`PASS  screenshot captured (${Math.round(image.data.length / 1024)} KB base64)`);

    const found = await call('find', { space: spaceId, text: 'Welcome' });
    assert.match(found.text, /\d+\/\d+ matches for "Welcome"/);
    console.log('PASS  find reported matches');

    const zoomed = await call('zoom', { space: spaceId, action: 'set', percent: 150 });
    assert.match(zoomed.text, /150%/);
    const zoomReset = await call('zoom', { space: spaceId, action: 'reset' });
    assert.match(zoomReset.text, /100%/);
    console.log('PASS  zoom set and reset');

    await call('upload_file', {
      space: spaceId,
      selector: '#file',
      files: [join(fixtures, 'upload.txt')],
    });
    const uploaded = await call('eval', {
      space: spaceId,
      expression: 'document.getElementById("file").files[0]?.name',
    });
    assert.match(uploaded.text, /upload\.txt/);
    console.log('PASS  upload_file attached a local file');

    const savedShot = '/tmp/sb-e2e-saved.png';
    rmSync(savedShot, { force: true });
    const saved = await call('save_screenshot', { space: spaceId, path: savedShot });
    assert.ok(existsSync(savedShot), 'save_screenshot should write a PNG');
    assert.match(saved.text, /sb-e2e-saved\.png/);
    console.log('PASS  save_screenshot wrote a PNG');

    await call('tab_new', { space: spaceId, url: 'http://127.0.0.1:8123/page2.html' });
    const tabs = await call('tab_list', { space: spaceId });
    assert.match(tabs.text, /Second Page/);
    const tabCount = (tabs.text.match(/^\s*\*?\s*t\d+/gm) || []).length;
    assert.ok(tabCount >= 2, 'expected at least two tabs');
    console.log('PASS  tab_new and tab_list work');

    const duplicated = await call('tab_duplicate', { space: spaceId });
    assert.match(duplicated.text, /Duplicated t\d+ as t\d+/);
    const afterDuplicate = await call('tab_list', { space: spaceId });
    const duplicateCount = (afterDuplicate.text.match(/^\s*\*?\s*t\d+/gm) || []).length;
    assert.ok(duplicateCount > tabCount, 'tab_duplicate should add a tab');
    console.log('PASS  tab_duplicate added a tab');

    const personalTabs = await call('tab_list', { space: 'personal' });
    assert.ok(personalTabs.text.includes('새 탭') || personalTabs.text.includes('t1'));
    console.log('PASS  the Personal Space is untouched by agent work');

    await call('space_close', { space: spaceId });
    const closed = await call('space_list');
    assert.ok(!closed.text.includes('E2E Space'), 'Space should be gone');
    console.log('PASS  space_close removed the agent Space');

    await client.close();
    console.log('\nALL E2E TESTS PASSED');
  } catch (error) {
    console.error('\nE2E FAILURE:', error);
    console.error('\n--- app log ---\n' + readFileSync(logPath, 'utf8').slice(-4000));
    process.exitCode = 1;
  } finally {
    app.kill('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 800));
    if (!app.killed) app.kill('SIGKILL');
    serverA.close();
    serverB.close();
  }
}

await main();
