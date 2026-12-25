import { useSyncExternalStore } from 'react';

export const THEME_STORAGE_KEY = 'semanticStudy.theme';
export type Theme = 'dark' | 'light';

const listeners = new Set<() => void>();

function read(): Theme {
  try { return localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark'; } catch { return 'dark'; }
}

let theme = read();

/** The page's colours follow this attribute (the two palettes are at the top of index.css). */
function apply() {
  document.documentElement.dataset.theme = theme;
}
apply();

/** Dark or light, remembered per browser. Dark until you choose. */
export const themeSetting = {
  get: () => theme,
  /** Returns false when the browser could not save the choice; it still applies until reload. */
  set(next: Theme): boolean {
    theme = next;
    apply();
    listeners.forEach((listener) => listener());
    try { localStorage.setItem(THEME_STORAGE_KEY, next); return true; } catch { return false; }
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  /** Re-reads storage: on a fresh page load, and when another tab changes it. */
  reload() { theme = read(); apply(); listeners.forEach((listener) => listener()); },
};

window.addEventListener('storage', (event) => { if (event.key === THEME_STORAGE_KEY) themeSetting.reload(); });

export function useTheme(): Theme {
  return useSyncExternalStore(themeSetting.subscribe, themeSetting.get);
}
