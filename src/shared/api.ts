import type { Command, RendererEvent, UIState } from './types';

export interface SpaceBrowserApi {
  getState(): Promise<UIState>;
  send(command: Command): Promise<unknown>;
  onState(callback: (state: UIState) => void): () => void;
  onEvent(callback: (event: RendererEvent) => void): () => void;
}
