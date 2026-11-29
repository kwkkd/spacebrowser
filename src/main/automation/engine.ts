import type { Tab } from '../spaces';
import type { SpaceManager } from '../spaces';
import { CdpSession, ToolError, delay } from './cdp';
import { readPageText, takeSnapshot, type SnapshotOptions } from './snapshot';
import { framesContain } from './frames';
import { clickTarget, fillTarget, hoverTarget, pressKey, scrollPage, selectOption, type ClickOptions, type Target } from './actions';

export class Automation {
  constructor(private readonly spaces: SpaceManager) {}

  async navigate(tab: Tab, url: string, waitUntil: 'load' | 'domcontentloaded' | 'networkidle' = 'load'): Promise<void> {
    await this.spaces.loadTab(tab, url);
    if (waitUntil === 'networkidle') await delay(600);
    await this.waitForLoad(tab, 20000);
    if (waitUntil !== 'domcontentloaded') await delay(250);
  }

  async waitForLoad(tab: Tab, timeoutMs = 20000): Promise<void> {
    const wc = tab.view.webContents;
    if (!wc.isLoading()) return;
    await new Promise<void>((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        cleanup();
        resolve();
      };
      const cleanup = () => {
        wc.removeListener('did-stop-loading', done);
        wc.removeListener('did-fail-load', done);
        clearTimeout(timer);
      };
      const timer = setTimeout(done, timeoutMs);
      wc.once('did-stop-loading', done);
      wc.once('did-fail-load', done);
    });
    await delay(250);
  }

  async snapshot(tab: Tab, options: SnapshotOptions = {}): Promise<string> {
    return takeSnapshot(tab, options);
  }

  async readText(tab: Tab, maxChars = 30000): Promise<string> {
    return readPageText(tab, maxChars);
  }

  async click(tab: Tab, target: Target, options: ClickOptions = {}): Promise<{ x: number; y: number; label: string }> {
    const before = tab.url;
    const result = await clickTarget(tab, target, options);
    await this.waitForLoad(tab, 12000);
    if (tab.url !== before) await delay(200);
    return result;
  }

  async fill(tab: Tab, target: Target, value: string, submit = false): Promise<{ label: string; value: string }> {
    return fillTarget(tab, target, value, submit);
  }

  async hover(tab: Tab, target: Target): Promise<{ x: number; y: number }> {
    return hoverTarget(tab, target);
  }

  async pressKey(tab: Tab, key: string): Promise<void> {
    await pressKey(tab, key);
  }

  async scroll(
    tab: Tab,
    direction: 'up' | 'down' | 'left' | 'right',
    amount = 800,
    target?: Target,
  ): Promise<void> {
    await scrollPage(tab, direction, amount, target);
  }

  async selectOption(tab: Tab, target: Target, value?: string, label?: string): Promise<string> {
    return selectOption(tab, target, value, label);
  }

  async waitFor(
    tab: Tab,
    conditions: { selector?: string; text?: string; urlContains?: string; timeMs?: number },
    timeoutMs = 15000,
  ): Promise<string> {
    const { selector, text, urlContains, timeMs } = conditions;
    if (timeMs && !selector && !text && !urlContains) {
      await delay(Math.min(timeMs, 60000));
      return `Waited ${timeMs} ms.`;
    }
    if (!selector && !text && !urlContains) {
      throw new ToolError('Provide selector, text, url_contains, or time_ms.', 'missing_condition');
    }
    const started = Date.now();
    const cdp = CdpSession.for(tab.view.webContents);
    await cdp.ensure();
    while (Date.now() - started < timeoutMs) {
      if (urlContains && tab.url.includes(urlContains)) {
        return `URL contains "${urlContains}".`;
      }
      if (selector || text) {
        const expression = `(() => {
          const selector = ${JSON.stringify(selector ?? null)};
          const text = ${JSON.stringify(text ?? null)};
          if (selector && !document.querySelector(selector)) return false;
          if (text) {
            const body = document.body ? (document.body.innerText || '') : '';
            if (!body.includes(text)) return false;
          }
          return true;
        })()`;
        try {
          const result = await cdp.send<{ result: { value?: boolean } }>('Runtime.evaluate', {
            expression,
            returnByValue: true,
          });
          if (result.result?.value === true) {
            return selector ? `Selector "${selector}" appeared.` : `Text "${text}" appeared.`;
          }
        } catch {
          // page may be navigating; retry
        }
        try {
          if (await framesContain(tab, text, selector)) {
            return selector ? `Selector "${selector}" appeared.` : `Text "${text}" appeared.`;
          }
        } catch {
          // frames may be navigating; retry
        }
      }
      await delay(200);
    }
    throw new ToolError(`Timed out after ${timeoutMs} ms waiting for the condition.`, 'wait_timeout');
  }

  async screenshot(tab: Tab, fullPage = false): Promise<Buffer> {
    const cdp = CdpSession.for(tab.view.webContents);
    await cdp.ensure();
    if (!fullPage) {
      const { data } = await cdp.send<{ data: string }>('Page.captureScreenshot', {
        format: 'png',
        fromSurface: true,
      });
      return Buffer.from(data, 'base64');
    }
    const metrics = await cdp.send<{
      cssContentSize: { width: number; height: number };
    }>('Page.getLayoutMetrics');
    const width = Math.max(1, Math.ceil(metrics.cssContentSize.width));
    const height = Math.min(12000, Math.max(1, Math.ceil(metrics.cssContentSize.height)));
    const { data } = await cdp.send<{ data: string }>('Page.captureScreenshot', {
      format: 'png',
      fromSurface: true,
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height, scale: 1 },
    });
    return Buffer.from(data, 'base64');
  }

  async evaluate(tab: Tab, expression: string): Promise<string> {
    const cdp = CdpSession.for(tab.view.webContents);
    await cdp.ensure();
    const attempts = [
      `(async () => { return (${expression}); })()`,
      `(async () => { ${expression} })()`,
    ];
    let lastError: unknown;
    for (const wrapped of attempts) {
      try {
        const result = await cdp.send<{
          result: { value?: unknown; type?: string; description?: string };
          exceptionDetails?: { text?: string; exception?: { description?: string } };
        }>('Runtime.evaluate', {
          expression: wrapped,
          awaitPromise: true,
          returnByValue: true,
          userGesture: true,
        });
        if (result.exceptionDetails) {
          lastError = new Error(
            result.exceptionDetails.exception?.description ??
              result.exceptionDetails.text ??
              'Evaluation failed',
          );
          continue;
        }
        const value = result.result?.value;
        if (value === undefined) return result.result?.description ?? 'undefined';
        const json = JSON.stringify(value, null, 2);
        return json.length > 20000 ? `${json.slice(0, 20000)}\n… (truncated)` : json;
      } catch (error) {
        lastError = error;
      }
    }
    throw new ToolError(
      `Page evaluation failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
      'eval_failed',
    );
  }

  consoleLogs(tab: Tab, limit = 50, level?: string): string {
    let logs = tab.consoleLogs;
    if (level) logs = logs.filter((entry) => entry.level.toLowerCase() === level.toLowerCase());
    const selected = logs.slice(-Math.min(Math.max(limit, 1), 200));
    if (selected.length === 0) return 'No console messages captured.';
    return selected
      .map((entry) => {
        const time = new Date(entry.at).toISOString().slice(11, 19);
        return `[${time}] ${entry.level}: ${entry.message}`;
      })
      .join('\n');
  }
}
