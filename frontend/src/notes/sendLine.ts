/**
 * Journal lines that send something into your files, written inline with no popup:
 *
 *   /new → ◇ Hello concept{Graph Algorithms}   a new concept page, filed in that folder (empty braces: automatic)
 *   /add → + Heap                               the lines under it are added to an existing concept
 *
 * The lines indented under it are what gets sent. It is sent once you move on from them.
 */
import { folderPaths } from '../flowchart/FlowForms';
import type { Concept, KnowledgeEntry, NoteBlock } from '../types';
import { CONCEPT_TYPES, nearbyConcepts } from './outline';

export type SendLineKind = 'send' | 'add';
export const NEW_MARKER = '◇';
export const ADD_MARKER = '+';

export const isSendLine = (block: NoteBlock) => block.kind === 'send' || block.kind === 'add';

/**
 * The "/" commands of a line. new and add (journal only) make a ◇ or + line to send; a relationship ("/uses [[…]]")
 * links this concept to another; a kind ("/algorithm") says what sort of concept it is.
 */
export type LineCommand =
  | { command: string; does: 'send'; kind: SendLineKind; hint: string }
  | { command: string; does: 'link'; hint: string }
  | { command: string; does: 'flowchart'; hint: string }
  | { command: string; does: 'step'; hint: string }
  | { command: string; does: 'relation'; hint: string }
  | { command: string; does: 'kind'; hint: string };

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
export const RELATION_COMMANDS: LineCommand[] = [
  'uses', 'requires', 'is a', 'part of', 'example of', 'contrasts with', 'similar to', 'related to', 'causes', 'implies',
  'solves', 'produces', 'depends on', 'derived from', 'implemented by', 'supports',
].map((command) => ({ command, does: 'relation' as const, hint: `${command} another concept` }));
export const KIND_COMMANDS: LineCommand[] = CONCEPT_TYPES.map((command) => ({ command, does: 'kind' as const, hint: `this is a${/^[aeiou]/.test(command) ? 'n' : ''} ${command}` }));

const ANY: LineCommand[] = [{ command: '', does: 'link', hint: '' }];
/** Where the "/" of a command being typed is, whichever command it turns out to be. */
export const slashStart = (text: string, caret: number) => slashMatch(text, caret, ANY, ANY)?.start ?? null;

/** A command being typed where the caret is: where its "/" is, what follows it, and the commands it could be. */
export type SlashMatch = { start: number; typed: string; options: LineCommand[] };

const startsWith = (commands: LineCommand[], typed: string) => commands.filter((item) => item.command.startsWith(typed));

/**
 * The commands for a "/" just typed. At the start of a line ("/", "/us", "/alg") with nothing after it, any of
 * lineStart; after a space within a line ("about /li"), only inline ones. A line that already is a whole kind
 * ("/algorithm") is finished, so it offers nothing.
 */
export function slashMatch(text: string, caret: number, lineStart: LineCommand[], inline: LineCommand[]): SlashMatch | null {
  const before = text.slice(0, caret);
  const after = text.slice(caret);
  const head = /^\/([a-z][a-z ]*|)$/i.exec(before);
  if (head && !after.trim()) {
    const typed = head[1].toLowerCase();
    if (lineStart.some((item) => item.does === 'kind' && item.command === typed)) return null;
    const options = startsWith(lineStart, typed);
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
export function guessFolder(blocks: NoteBlock[], index: number, entries: KnowledgeEntry[]): string | null {
  const near = new Set(nearbyConcepts(blocks, index));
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

/** How a folder is written in the braces: its own name, or its path when another folder shares the name. */
function folderLabel(folderId: number, entries: KnowledgeEntry[]): string | null {
  const folder = entries.find((entry) => entry.id === folderId);
  if (!folder || folder.name === 'Inbox') return null;
  const twins = entries.filter((entry) => entry.entry_type === 'folder' && entry.name.toLowerCase() === folder.name.toLowerCase());
  return twins.length > 1 ? folderPaths(entries).find((item) => item.id === folderId)?.path ?? folder.name : folder.name;
}

/** Completes a folder being typed in the braces: a folder whose name (or path) starts with what was typed. */
export function completeFolder(typed: string, entries: KnowledgeEntry[], guess: string | null): string | null {
  const term = typed.trim().toLowerCase();
  if (!term) return guess;
  if (guess && guess.toLowerCase().startsWith(term)) return guess;
  const folders = entries.filter((entry) => entry.entry_type === 'folder');
  const byName = folders.find((entry) => entry.name.toLowerCase().startsWith(term));
  if (byName) return folderLabel(byName.id, entries) ?? byName.name;
  const byPath = folderPaths(entries).find((item) => item.path.toLowerCase().startsWith(term));
  return byPath?.path ?? null;
}

/** Completes a concept name being typed on a + line. */
export function completeConcept(typed: string, concepts: Concept[]): Concept | null {
  const term = typed.trim().toLowerCase();
  if (!term) return null;
  return concepts.find((concept) => concept.name.toLowerCase().startsWith(term)) ?? null;
}
