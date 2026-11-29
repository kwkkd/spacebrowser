import { contextBridge, ipcRenderer } from 'electron';
import type { Command, RendererEvent, UIState } from '../shared/types';
import type { SpaceBrowserApi } from '../shared/api';

const api: SpaceBrowserApi = {
  getState: () => ipcRenderer.invoke('sb:get-state') as Promise<UIState>,
  send: (command: Command) => ipcRenderer.invoke('sb:cmd', command),
  onState: (callback: (state: UIState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: UIState) => callback(state);
    ipcRenderer.on('sb:state', listener);
    return () => ipcRenderer.removeListener('sb:state', listener);
  },
  onEvent: (callback: (event: RendererEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: RendererEvent) => callback(payload);
    ipcRenderer.on('sb:event', listener);
    return () => ipcRenderer.removeListener('sb:event', listener);
  },
};

contextBridge.exposeInMainWorld('sb', api);
