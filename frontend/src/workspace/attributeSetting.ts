import { useSyncExternalStore } from 'react';

/**
 * The attributes every new concept in the open notebook starts with, chosen by whoever keeps it (Settings ›
 * Attributes) and saved with the notebook. None are built in: until some are chosen, a new concept starts with only
 * its name.
 */
const NONE: string[] = [];
let current: string[] = NONE;
const listeners = new Set<() => void>();

export const startingAttributes = {
  get: () => current,
  set(next: string[]) {
    if (next.length === current.length && next.every((name, index) => name === current[index])) return;
    current = next.length ? [...next] : NONE;
    listeners.forEach((listener) => listener());
  },
  subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
};

export const useStartingAttributes = () => useSyncExternalStore(startingAttributes.subscribe, startingAttributes.get);
