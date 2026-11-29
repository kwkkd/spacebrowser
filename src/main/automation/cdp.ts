import type { WebContents } from 'electron';

export class ToolError extends Error {
  constructor(
    message: string,
    readonly code = 'tool_error',
  ) {
    super(message);
    this.name = 'ToolError';
  }
}

const sessions = new WeakMap<WebContents, CdpSession>();

export class CdpSession {
  private enabled = false;

  constructor(private readonly wc: WebContents) {}

  static for(wc: WebContents): CdpSession {
    let session = sessions.get(wc);
    if (!session) {
      session = new CdpSession(wc);
      sessions.set(wc, session);
    }
    return session;
  }

  async ensure(): Promise<void> {
    if (this.wc.isDestroyed()) throw new ToolError('The tab has been closed.', 'tab_closed');
    if (!this.wc.debugger.isAttached()) {
      try {
        this.wc.debugger.attach('1.3');
      } catch (error) {
        throw new ToolError(
          `Could not attach to the page: ${error instanceof Error ? error.message : String(error)}`,
          'cdp_attach_failed',
        );
      }
    }
    if (this.enabled) return;
    await this.send('Page.enable');
    await this.send('DOM.enable');
    await this.send('Runtime.enable');
    await this.send('Accessibility.enable');
    this.enabled = true;
  }

  async send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T> {
    if (this.wc.isDestroyed()) throw new ToolError('The tab has been closed.', 'tab_closed');
    try {
      return (await this.wc.debugger.sendCommand(method, params)) as T;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ToolError(`${method} failed: ${message}`, 'cdp_error');
    }
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
