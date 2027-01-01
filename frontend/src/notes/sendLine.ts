/**
 * Journal lines that send something into your files, written inline with no popup:
 *
 *   /new → ◇ Bellman-Ford   a new concept page, written up on the labelled lines under it (see newConcept.ts)
 *   /add → + Heap           the lines under it are added to an existing concept
 *
 * A ◇ line's folder is saved in the line as "Bellman-Ford concept{Graph Algorithms}", and shown on its folder line.
 *
 * The lines indented under it are what gets sent. It is sent once you move on from them.
 */
import { folderPaths } from '../flowchart/FlowForms';
import type { Concept, KnowledgeEntry, NoteBlock } from '../types';
import { nearbyConcepts } from './outline';

export type SendLineKind = 'send' | 'add';
export const NEW_MARKER = '◇';
export const ADD_MARKER = '+';

export const isSendLine = (block: NoteBlock) => block.kind === 'send' || block.kind === 'add';

/**
 * The "/" commands of a line. new and add (journal only) make a ◇ or + line to send. The attributes are the ones this
 * notebook's owner chose or has used, and any new name makes another.
 */
export type LineCommand =
  | { command: string; does: 'send'; kind: SendLineKind; hint: string }
  | { command: string; does: 'link'; hint: string }
  | { command: string; does: 'flowchart'; hint: string }
  | { command: string; does: 'step'; hint: string }
  | { command: string; does: 'attribute'; hint: string };

export const SEND_COMMANDS: LineCommand[] = [
  { command: 'new', does: 'send', kind: 'send', hint: 'a new concept page' },
  { command: 'add', does: 'send', kind: 'add', hint: 'add to a concept' },
];
/** /link puts a concept link ([[…]]) where you are, at the start of a line or after a space anywhere in it. */
export const LINK_COMMANDS: LineCommand[] = [{ command: 'link', does: 'link', hint: 'link a concept by name' }];
/** /flowchart Name: the lines indented under it are its steps, drawn as a flowchart below it. */
export const FLOWCHART_COMMANDS: LineCommand[] = [{ command: 'flowchart', does: 'flowchart', hint: 'a flowchart from the steps under it' }];
/** Inside a flowchart: what kind of step a line is, or /stop for no arrow out of the step above. */
export const STEP_COMMANDS: LineCommand[] = ([
  ['start', 'where it begins'], ['end', 'where it finishes'], ['process', 'an ordinary step'], ['decision', 'a question with branches'],
  ['io', 'input or output'], ['data', 'data or an artifact'], ['external', 'an outside system'], ['sub', 'a subprocess'],
  ['stop', 'no arrow out of the step above'],
] as const).map(([command, hint]) => ({ command, does: 'step' as const, hint }));
export const attributeCommands = (names: readonly string[]): LineCommand[] => names.map((command) => ({ command, does: 'attribute' as const, hint: '' }));

const ANY: LineCommand[] = [{ command: '', does: 'link', hint: '' }];
/** Where the "/" of a command being typed is, whichever command it turns out to be. */
export const slashStart = (text: string, caret: number) => slashMatch(text, caret, ANY, ANY)?.start ?? null;

/** A command being typed where the caret is: where its "/" is, what follows it, and the commands it could be. */
export type SlashMatch = { start: number; typed: string; options: LineCommand[] };

const startsWith = (commands: LineCommand[], typed: string) => commands.filter((item) => item.command.toLowerCase().startsWith(typed));

/**
 * The commands for a "/" just typed. At the start of a line ("/", "/us", "/alg") with nothing after it, any of
 * lineStart; after a space within a line ("about /li"), only inline ones. named: a name that is none of them can be a
 * new attribute, offered last.
 */
export function slashMatch(text: string, caret: number, lineStart: LineCommand[], inline: LineCommand[], named = false): SlashMatch | null {
  const before = text.slice(0, caret);
  const after = text.slice(caret);
  const head = /^\/(\p{L}[\p{L}\p{N}_ '’?-]{0,59}|)$/u.exec(before);
  if (head && !after.trim()) {
    const typed = head[1].toLowerCase();
    const options = startsWith(lineStart, typed);
    // "/flowchart Prim" is a command with its name, not an attribute called that.
    const command = lineStart.some((item) => item.does !== 'attribute' && typed.startsWith(`${item.command} `));
    const name = named && !command ? head[1].trim() : '';
    if (name && !lineStart.some((item) => item.command.toLowerCase() === name.toLowerCase())) options.push({ command: name, does: 'attribute', hint: 'a new attribute' });
    return options.length ? { start: 0, typed, options } : null;
  }
  const mid = /(^|\s)\/([a-z]*)$/i.exec(before);
  if (!mid || (after && !/^\s/.test(after))) return null;
  const typed = mid[2].toLowerCase();
  const options = startsWith(inline, typed);
  return options.length ? { start: mid.index + mid[1].length, typed, options } : null;
}

/** A whole command and a space ("/new ", "/add Heap"): the line becomes that kind at once. */
export function typedCommand(text: string): { kind: SendLineKind; rest: string } | null {
  const match = /^\/(new|add) ([\s\S]*)$/i.exec(text);
  return match ? { kind: match[1].toLowerCase() === 'new' ? 'send' : 'add', rest: match[2] } : null;
}

const OPEN = 'concept{';

/**
 * A ◇ line's parts: "Hello concept{Graph Algorithms}" gives its name and the folder written in the braces. folder is
 * null without braces and '' for empty ones (both mean: file it automatically). The closing brace is optional.
 */
export function newLineParts(text: string): { name: string; folder: string | null; open: number; closed: boolean } {
  const open = text.indexOf(OPEN);
  if (open < 0) return { name: text.trim(), folder: null, open: -1, closed: false };
  const close = text.indexOf('}', open + OPEN.length);
  return {
    name: text.slice(0, open).trim(),
    folder: text.slice(open + OPEN.length, close < 0 ? undefined : close).trim(),
    open,
    closed: close >= 0,
  };
}

/** The folder a new concept probably belongs in: where most concepts cited near its line keep their files. */
export function guessFolder(blocks: NoteBlock[], index: number, entries: KnowledgeEntry[], uses: number[] = []): string | null {
  const near = new Set([...nearbyConcepts(blocks, index), ...uses]);
  if (!near.size) return null;
  const votes = new Map<number, number>();
  for (const entry of entries) {
    if (entry.entry_type === 'concept' && entry.concept_id !== null && near.has(entry.concept_id) && entry.parent_id !== null) {
      votes.set(entry.parent_id, (votes.get(entry.parent_id) ?? 0) + 1);
    }
  }
  const best = [...votes.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  if (!best) return null;
  return folderLabel(best[0], entries);
}

/** How a folder is written: its own name, or its path when another folder shares the name. */
export function folderLabel(folderId: number, entries: KnowledgeEntry[]): string | null {
  const folder = entries.find((entry) => entry.id === folderId);
  if (!folder || folder.name === 'Inbox') return null;
  const twins = entries.filter((entry) => entry.entry_type === 'folder' && entry.name.toLowerCase() === folder.name.toLowerCase());
  return twins.length > 1 ? folderPaths(entries).find((item) => item.id === folderId)?.path ?? folder.name : folder.name;
}

/** Completes a concept name being typed on a + line. */
export function completeConcept(typed: string, concepts: Concept[]): Concept | null {
  const term = typed.trim().toLowerCase();
  if (!term) return null;
  return concepts.find((concept) => concept.name.toLowerCase().startsWith(term)) ?? null;
}
