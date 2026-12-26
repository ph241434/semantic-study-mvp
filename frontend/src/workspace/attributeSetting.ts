import { useSyncExternalStore } from 'react';

/** A list of attribute names saved with the open notebook, shared by everything that shows it. */
function nameList() {
  const none: string[] = [];
  let current = none;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(next: string[]) {
      if (next.length === current.length && next.every((name, index) => name === current[index])) return;
      current = next.length ? [...next] : none;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

/**
 * The attributes every new concept in the open notebook starts with, chosen by whoever keeps it (Settings ›
 * Attributes). None are built in: until some are chosen, a new concept starts with only its name.
 */
export const startingAttributes = nameList();
export const useStartingAttributes = () => useSyncExternalStore(startingAttributes.subscribe, startingAttributes.get);

/** The attributes recall asks about, chosen the same way (Settings › Ask about). Nothing is asked until some are. */
export const recallAttributes = nameList();
export const useRecallAttributes = () => useSyncExternalStore(recallAttributes.subscribe, recallAttributes.get);
