import { useSyncExternalStore } from 'react';

export const RECALL_STORAGE_KEY = 'semanticStudy.recallEnabled';

const listeners = new Set<() => void>();

function read(): boolean {
  try { return localStorage.getItem(RECALL_STORAGE_KEY) === 'true'; } catch { return false; }
}

let enabled = read();

/** Memory recall is an optional study aid: off by default, remembered per browser. */
export const recallSetting = {
  get: () => enabled,
  /** Returns false when the browser could not save the choice; the setting still applies until reload. */
  set(next: boolean): boolean {
    enabled = next;
    listeners.forEach((listener) => listener());
    try { localStorage.setItem(RECALL_STORAGE_KEY, String(next)); return true; } catch { return false; }
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  /** Test hook: re-reads storage, as a fresh page load would. */
  reload() { enabled = read(); listeners.forEach((listener) => listener()); },
};

export function useRecallEnabled(): boolean {
  return useSyncExternalStore(recallSetting.subscribe, recallSetting.get);
}
