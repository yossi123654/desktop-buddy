import type { BuddyApi } from '../shared/types';

declare global {
  interface Window {
    /** Provided by the preload script. */
    buddy: BuddyApi;
  }
}

export {};
