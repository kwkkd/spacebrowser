Auto-update implementation reference:
- Official electron-builder auto-update docs: https://www.electron.build/docs/features/auto-update/
- electron-updater supports Windows NSIS and Linux AppImage, generates latest.yml metadata, and uses GitHub Releases or another publish provider.
- SpaceBrowser implementation uses electron-updater with autoDownload=true and autoInstallOnAppQuit=true.
