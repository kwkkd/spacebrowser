import type { SpaceBrowserApi } from '../shared/api';

declare global {
  interface Window {
    sb: SpaceBrowserApi;
  }
}

export {};
