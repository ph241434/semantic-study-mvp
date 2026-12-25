/**
 * Attributes: what someone chooses to record about a concept, one line each ("question:: When does greedy fail?").
 * The app has no list of them and gives none a meaning. It only remembers the ones used before, to offer them again.
 */
import type { Concept } from '../types';

export type UsedAttribute = { label: string; count: number; /** Short values it has had, most used first. */ values: string[] };

/** An attribute's name as typed ("/question:", "Question "), or null when it can't be one. */
export function attributeName(text: string): string | null {
  const name = text.replace(/^\s*\/|:+\s*$/g, '').replace(/\s+/g, ' ').trim();
  return /^\p{L}[\p{L}\p{N}_ '’?-]{0,59}$/u.test(name) && name.toLowerCase() !== 'flowchart' ? name : null;
}

const SHORT = 30;

/** Every attribute the notebook's concepts have, most used first, by name whatever its capitals. */
export function attributesInUse(concepts: readonly Concept[]): UsedAttribute[] {
  const found = new Map<string, { label: string; count: number; values: Map<string, number> }>();
  for (const concept of concepts) {
    for (const { label, value: written } of concept.attributes ?? []) {
      const key = label.toLowerCase();
      const item = found.get(key) ?? { label, count: 0, values: new Map<string, number>() };
      item.count += 1;
      const value = written.trim();
      if (value && value.length <= SHORT && !value.includes('[[')) item.values.set(value, (item.values.get(value) ?? 0) + 1);
      found.set(key, item);
    }
  }
  return [...found.values()]
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .map(({ label, count, values }) => ({ label, count, values: [...values].sort((a, b) => b[1] - a[1]).map(([value]) => value) }));
}

/** The ones chosen to start with, then the others used, each once. */
export function attributeNames(starting: readonly string[], used: readonly UsedAttribute[]): string[] {
  const names = new Map<string, string>();
  for (const name of [...starting, ...used.map((item) => item.label)]) if (!names.has(name.toLowerCase())) names.set(name.toLowerCase(), name);
  return [...names.values()];
}
