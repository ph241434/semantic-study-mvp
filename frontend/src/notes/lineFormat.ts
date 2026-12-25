import { useSyncExternalStore } from 'react';

export type Align = 'left' | 'center' | 'right';

/** The line being written in a note right now, and how to change its alignment; null when no line is being edited. */
type Target = { align: Align; apply: (align: Align) => void } | null;

let target: Target = null;
const listeners = new Set<() => void>();

/** Shared between the note being edited and the alignment buttons in the top bar. */
export const lineFormat = {
  get: () => target,
  set(next: Target) {
    target = next;
    listeners.forEach((listener) => listener());
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};

export function useLineFormat(): Target {
  return useSyncExternalStore(lineFormat.subscribe, lineFormat.get, lineFormat.get);
}
