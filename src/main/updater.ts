import { autoUpdater } from 'electron-updater';
import { app } from 'electron';
import type { BrowserWindow } from 'electron';

export class UpdateManager {
  private timer?: NodeJS.Timeout;

  constructor(private readonly getWindow: () => BrowserWindow | undefined) {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('checking-for-update', () => this.notify('update-status', '업데이트를 확인하는 중…'));
    autoUpdater.on('update-available', (info) => {
      this.notify('update-status', `새 버전 ${info.version}을 다운로드하는 중…`);
    });
    autoUpdater.on('download-progress', (progress) => {
      this.notify('update-progress', `업데이트 다운로드 ${Math.round(progress.percent)}%`);
    });
    autoUpdater.on('update-downloaded', (info) => {
      this.notify('update-status', `SpaceBrowser ${info.version} 업데이트가 준비되었습니다. 앱을 종료하면 설치됩니다.`);
    });
    autoUpdater.on('update-not-available', () => this.notify('update-status', '현재 최신 버전입니다.'));
    autoUpdater.on('error', (error) => {
      console.warn('[updater]', error.message);
      this.notify('update-status', '업데이트 서버에 연결하지 못했습니다.');
    });
  }

  start(): void {
    if (!this.canUpdate()) return;
    setTimeout(() => void this.check(), 4000);
    this.timer = setInterval(() => void this.check(), 6 * 60 * 60 * 1000);
  }

  async check(): Promise<void> {
    if (!this.canUpdate()) {
      this.notify('update-status', '개발 모드에서는 자동 업데이트를 사용할 수 없습니다.');
      return;
    }
    try {
      await autoUpdater.checkForUpdatesAndNotify();
    } catch (error) {
      console.warn('[updater] check failed', error);
      this.notify('update-status', '업데이트 확인에 실패했습니다.');
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private canUpdate(): boolean {
    return app.isPackaged && process.env.SPACEBROWSER_TEST !== '1' && process.env.NODE_ENV !== 'development';
  }

  private notify(type: 'update-status' | 'update-progress', message: string): void {
    const window = this.getWindow();
    if (!window || window.isDestroyed()) return;
    window.webContents.send('sb:event', { type, message });
  }
}
