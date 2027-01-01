import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';

import { api } from '../api/client';
import { survivesClosing } from '../api/keepalive';
import type { Concept, KnowledgeEntry, NoteBlock, NoteDetail, PromoteRequest } from '../types';
import { historyStore } from '../workspace/history';
import { useStartingAttributes } from '../workspace/attributeSetting';
import { attributeNames, attributesInUse } from './attributes';
import { CitedConceptForm, type CitedDraft, ConceptLineFinish, ConceptLineForm, type ConceptPart, focusPart, movedOn } from './ConceptForm';
import { addAttribute, addNote, attributeKey, conceptSlots, nameText, type NewConcept, pageFrom, removeAttribute, setFolder, type Slots, withFolder, withoutBlanks, writeAttribute } from './newConcept';
import { FadedSuffix, LinkGhost } from './LinkGhost';
import { ADD_MARKER, attributeCommands, completeConcept, guessFolder, isSendLine, LINK_COMMANDS, type LineCommand, NEW_MARKER, newLineParts, SEND_COMMANDS, slashMatch, type SlashMatch, slashStart, STEP_COMMANDS, FLOWCHART_COMMANDS, typedCommand } from './sendLine';
import { SlashMenu } from './SlashMenu';
import { MathText } from './MathText';
import { lineFormat, type Align } from './lineFormat';
import {
  emptyBlock,
  indent,
  insertBefore,
  linkOptions,
  linkQuery,
  type LinkOption,
  mergeIntoPrevious,
  move,
  normalize,
  outdent,
  plainName,
  attributeEnd,
  attributeLine,
  linksStored,
  flowchartEnd,
  flowchartLine,
  flowchartOwner,
  flowTokens,
  flowStepNames,
  findsStep,
  type FlowToken,
  lineShortcut,
  withStyle,
  isBullet,
  hasChildren,
  nearbyConcepts,
  subtreeEnd,
  type ItemNames,
  segments,
  split,
  toEditable,
  toStored,
} from './outline';

const SAVE_DELAY_MS = 600;

/** Anything edited as an outline: a note, or a concept's own page. */
export type OutlineDocument = { id: number; name: string; blocks: NoteBlock[]; version?: string | null };

type Props = {
  note: OutlineDocument;
  concepts: Concept[];
  /** Saves the outline; group folds the save into an earlier Undo step, base is the version it was edited from.
   * Defaults to saving a note. Resolves to what was saved (with its new version). */
  save?: (blocks: NoteBlock[], group?: number, base?: string) => Promise<unknown>;
  /** Opens this again as it is saved now, dropping what's on screen (it was changed somewhere else). */
  onReload?: () => void;
  /** Creates a concept cited as [[name]]. Without it, unknown names simply stay unlinked text. */
  createConcept?: (concept: NewConcept) => Promise<Concept>;
  titleLabel?: string;
  /** Shown above the title (e.g. a concept's type) and below the outline (e.g. its backlinks). */
  header?: ReactNode;
  children?: ReactNode;
  /** Put the cursor in the title, e.g. right after "New note". */
  focusTitle?: boolean;
  onRename: (name: string) => Promise<void>;
  onOpenConcept: (conceptId: number) => void;
  onError: (message: string | null) => void;
  /** Reveal and briefly highlight one bullet, e.g. when arriving from a concept's backlinks. */
  highlight?: { blockId: string; requestId: number };
  /** Sends a special bullet's branch into the file system (journal notes). Without it there are no special bullets. */
  onPromote?: (blockId: string, request: Omit<PromoteRequest, 'block_id'>) => Promise<NoteDetail | void>;
  /** Folders, for guessing and completing where a new concept goes. */
  entries?: KnowledgeEntry[];
  /** Names for note and flowchart links, and what opening one does. */
  items?: ItemNames;
  /** A journal note: lines are plain text unless made a bullet with "- ". */
  freeText?: boolean;
  onOpenItem?: (item: 'note' | 'flowchart', id: number) => void;
  /**
   * Draws the flowchart a /flowchart line builds (on a concept page). Given it, a flowchart's step lines are shown as
   * that drawing while none of them is being edited; editLine opens one of its lines for editing.
   */
  renderFlowchart?: (lineId: string, editLine: (blockId: string) => void) => ReactNode;
  /** After each save lands (a /flowchart block's drawing follows the saved text). */
  /** After each save, with what the server sent back. */
  onSaved?: (saved?: Partial<NoteDetail>) => void;
};

type Picker = { blockId: string; start: number; query: string; caret: number; active: number };
/** A cited [[name]] becoming a concept: its labelled lines sit under the citing line until done. `typed`
 * when it was just typed there, so editing goes back to it afterwards (rather than from a click on an unlinked name). */
type Draft = { blockId: string; name: string; typed: boolean };

/** A note with only its starting empty bullet is saved as an empty outline. */
/** While one of a ◇ line's labelled lines is being written, what's being edited is "form:" and that line's id. */
const FORM = 'form:';
const lineOf = (id: string | null) => (id?.startsWith(FORM) ? id.slice(FORM.length) : id);

const payloadOf = (blocks: NoteBlock[]) => (blocks.length === 1 && !blocks[0].text && !blocks[0].depth ? [] : blocks);

/**
 * Outline editor. Each bullet shows its text with maths and concept chips; the bullet being edited becomes a
 * plain textarea with the raw text, so formatting and [[links]] stay simple to type. Changes save on their own a
 * moment after typing stops, and every save until focus leaves the note joins one Undo step.
 */
export function NoteEditor({ note, concepts, save: saveBlocks, createConcept, titleLabel = 'Note title', header, children, focusTitle, onRename, onOpenConcept, onError, highlight, onPromote, entries = [], items, onOpenItem, freeText = false, renderFlowchart, onSaved, onReload }: Props) {
  const [blocks, setBlocks] = useState<NoteBlock[]>(() => (note.blocks.length ? note.blocks : [freeText ? withStyle(emptyBlock(), 'text') : emptyBlock()]));
  const [title, setTitle] = useState(note.name);
  const [editing, setEditing] = useState<string | null>(null);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  /** Why a ◇ or + line wasn't sent (shown faintly under it), by line; and lines being sent right now. */
  const [lineHints, setLineHints] = useState<Record<string, string>>({});
  const sendingNow = useRef(new Set<string>());
  /** A line just unindented: if that took it out of a ◇ or + line's branch, that line is done and gets sent. */
  const unindented = useRef<{ ancestor: string; line: string } | null>(null);
  const partRequest = useRef<{ id: string; part: ConceptPart | 'first' } | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  /** Where the caret is in the line being written, and which /command the faded guess shows. */
  const [caretAt, setCaretAt] = useState(0);
  const [commandActive, setCommandActive] = useState(0);
  /** The "/" whose menu Esc closed ("blockId:start"); it stays closed until that command is gone. */
  const [slashClosed, setSlashClosed] = useState<string | null>(null);
  const previousEditing = useRef<string | null>(null);
  const pendingSend = useRef<string | null>(null);
  /** While a cited new concept is being written up, a ◇ or + line around it waits to be sent. */
  const drafting = useRef(false);
  drafting.current = draft !== null;
  const inflight = useRef<Promise<unknown>>(Promise.resolve());
  const [flash, setFlash] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const focusRequest = useRef<{ id: string; caret: number | 'end' } | null>(null);
  const latest = useRef(blocks);
  latest.current = blocks;
  const saved = useRef(JSON.stringify(note.blocks));
  const queued = useRef<string | null>(null);
  const pendingWrites = useRef(0);
  const saveFailure = useRef<unknown>(null);
  /** The saved version this outline was edited from, and whether it turned out to have changed somewhere else. */
  const version = useRef(note.version ?? undefined);
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  const stopped = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const group = useRef<{ id?: number }>({});
  const callbacks = useRef({ onError, saveBlocks, onSaved });
  callbacks.current = { onError, saveBlocks, onSaved };

  const byId = useMemo(() => new Map(concepts.map((concept) => [concept.id, concept])), [concepts]);
  const byName = useMemo(() => new Map(concepts.map((concept) => [concept.name.toLowerCase(), concept])), [concepts]);
  // Every line always shows: bullets don't fold. (A "collapsed" flag saved before is simply ignored.)
  // A ◇ line's attributes are the exception: they show on its labelled lines instead.
  const starting = useStartingAttributes();
  const used = useMemo(() => attributesInUse(concepts), [concepts]);
  /** Every attribute of this notebook by name: the ones new concepts start with, then the others in use. */
  const known = useMemo(() => attributeNames(starting, used), [starting, used]);
  const valuesOf = (key: string) => used.find((item) => attributeKey(item.label) === key)?.values ?? [];
  const forms = useMemo(() => {
    const found = new Map<number, Slots>();
    if (freeText && onPromote) {
      blocks.forEach((block, index) => {
        if (block.kind === 'send') found.set(index, conceptSlots(blocks, index, byId, starting, editing));
      });
    }
    return found;
  }, [blocks, byId, starting, editing, freeText, Boolean(onPromote)]);
  const shown = useMemo(() => {
    const labelled = new Set([...forms.values()].flatMap((slots) => slots.attributes.map((item) => item.at)));
    return blocks.map((_, index) => index).filter((index) => !labelled.has(index));
  }, [blocks, forms]);
  /** The lines that make up something on its way to a concept's page: a ◇ or + line and what's under it. */
  const own = useMemo(() => {
    const found = new Set<number>();
    if (freeText && onPromote) blocks.forEach((block, index) => { if (isSendLine(block)) for (let at = index; at < subtreeEnd(blocks, index); at += 1) found.add(at); });
    return found;
  }, [blocks, freeText, Boolean(onPromote)]);
  /** The ◇ lines whose Create row comes after each line: the last of its notes, or the line itself. */
  const finishes = useMemo(() => {
    const after = new Map<number, number[]>();
    for (const [index, slots] of forms) {
      const last = slots.rest.at(-1) ?? index;
      after.set(last, [index, ...(after.get(last) ?? [])]);
    }
    return after;
  }, [forms]);
  /** The ◇ line being written, whichever of its lines that is in: it shows all of them, the others what's filled in. */
  const opened = useMemo(() => {
    const at = blocks.findIndex((block) => block.id === lineOf(editing));
    return at < 0 ? null : [...forms.keys()].filter((index) => index <= at && at < subtreeEnd(blocks, index)).at(-1) ?? null;
  }, [blocks, forms, editing]);
  /** A line as it is edited. A ◇ line shows just its name; its folder has a line of its own. */
  const editableOf = (block: NoteBlock) => (forms.size && block.kind === 'send' ? nameText(toEditable(block.text, byId)) : toEditable(block.text, byId));

  function save() {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    if (stopped.current) return; // waiting for you to pick a version
    const payload = payloadOf(latest.current);
    const serialized = JSON.stringify(payload);
    if (serialized === queued.current || (queued.current === null && serialized === saved.current)) return;
    queued.current = serialized;
    const editingGroup = group.current;
    const write = (next: NoteBlock[], joined?: number): Promise<unknown> => {
      const base = version.current;
      const own = callbacks.current.saveBlocks;
      if (own) return base ? own(next, joined, base) : own(next, joined);
      return api.updateNote(note.id, { blocks: next, ...(base ? { base } : {}) }, joined);
    };
    // A slower earlier request must finish before a newer outline is sent to the server.
    const writeNext = async () => {
      try {
        if (stopped.current) throw saveFailure.current;
        const result = await write(payload, editingGroup.id) as Partial<NoteDetail> | undefined;
        version.current = result?.version ?? undefined;
        saved.current = serialized;
        saveFailure.current = null;
        editingGroup.id ??= historyStore.getSnapshot().undo.at(-1)?.id;
        callbacks.current.onError(null);
        callbacks.current.onSaved?.(result);
      } catch (err) {
        saveFailure.current = err;
        if ((err as { detail?: { code?: string } } | null)?.detail?.code === 'changed_elsewhere') {
          stopped.current = true;
          setChangedElsewhere(true);
        } else callbacks.current.onError(err instanceof Error ? err.message : 'Could not save the note');
      } finally {
        pendingWrites.current -= 1;
        if (pendingWrites.current === 0) queued.current = null;
      }
    };
    const waiting = pendingWrites.current++ > 0;
    inflight.current = waiting ? inflight.current.then(writeNext) : writeNext();
  }
  const saveRef = useRef(save);
  saveRef.current = save;

  /** Keeps what's on screen over the version saved somewhere else. */
  function keepThis() {
    stopped.current = false;
    saveFailure.current = null;
    version.current = undefined;
    saved.current = '';
    setChangedElsewhere(false);
    save();
  }

  // Leaving the page doesn't wait for the pause in typing: what's written goes out right away (and finishes after the
  // tab is gone). The browser asks before closing only when that can't work: the last save failed, or one is queued.
  useEffect(() => {
    const leave = () => saveRef.current();
    const hidden = () => { if (document.visibilityState === 'hidden') leave(); };
    const closing = (event: BeforeUnloadEvent) => {
      leave();
      const text = JSON.stringify(payloadOf(latest.current));
      const unsaved = pendingWrites.current > 0 || text !== saved.current;
      if (unsaved && (stopped.current || saveFailure.current !== null || pendingWrites.current !== 1 || !survivesClosing(text))) event.preventDefault();
    };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', leave);
    window.addEventListener('beforeunload', closing);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('beforeunload', closing);
    };
  }, []);

  /** Saves anything pending and waits for every save to land, so the server sees the outline as shown. */
  async function flush() {
    save();
    await inflight.current;
    if (saveFailure.current) throw saveFailure.current;
  }

  // A ◇ or + line is sent once you've written its branch: when editing moves out of it.
  useEffect(() => {
    const previous = previousEditing.current;
    const line = lineOf(editing);
    previousEditing.current = line;
    if (drafting.current) return;
    if (!onPromote || line === previous) return;
    const list = latest.current;
    const now = line === null ? -1 : list.findIndex((block) => block.id === line);
    const outside = (index: number) => now < index || now >= subtreeEnd(list, index);
    // Enter on a branch's last bullet makes an empty bullet just after it, usually about to be indented into it:
    // that waits for the next move instead of asking straight away.
    const waiting = pendingSend.current;
    pendingSend.current = null;
    if (waiting !== null) {
      const index = list.findIndex((block) => block.id === waiting);
      if (index >= 0 && isSendLine(list[index]) && outside(index)) {
        if (now === subtreeEnd(list, index) && !list[now].text) pendingSend.current = waiting;
        else void sendLine(waiting);
        return;
      }
    }
    if (previous === null) return;
    const from = list.findIndex((block) => block.id === previous);
    if (from < 0) return;
    for (let index = from; index >= 0; index -= 1) {
      if (list[index].depth > list[from].depth) continue;
      const end = subtreeEnd(list, index);
      if (from >= end) continue;
      if (isSendLine(list[index])) {
        if (!outside(index)) return;
        if (now === end && !list[now].text) pendingSend.current = list[index].id;
        else void sendLine(list[index].id);
        return;
      }
      if (list[index].depth === 0) return;
    }
  }, [editing, onPromote]);

  /**
   * Sends a ◇ or + line (and the lines under it) into the file system, once you've moved on from it. If it can't go
   * yet, a faint line under it says why, and it tries again the next time you leave it.
   */
  async function sendLine(blockId: string): Promise<boolean> {
    if (!onPromote || sendingNow.current.has(blockId)) return false;
    const list = latest.current;
    const index = list.findIndex((item) => item.id === blockId);
    if (index < 0 || !isSendLine(list[index])) return false;
    const block = list[index];
    const editable = toEditable(block.text, byId);
    const hint = (text: string | null) => setLineHints((current) => {
      if (!text) { const { [blockId]: _gone, ...rest } = current; return rest; }
      return { ...current, [blockId]: text };
    });
    let request: Omit<PromoteRequest, 'block_id'>;
    let name: string;
    if (block.kind === 'send') {
      const parts = newLineParts(editable);
      name = plainName(parts.name, byId);
      if (!name) { hint('Give it a name first'); return false; }
      if (freeText && byName.has(name.toLowerCase())) { hint(null); return false; } // its last line says so, and offers to add to it
      // Left blank, the folder is the one suggested on its line.
      const folder = parts.folder || guessFolder(list, index, entries);
      request = folder ? { kind: 'concept', name, folder_name: folder, auto: false } : { kind: 'concept', name, folder_id: null, auto: true };
      const ready = freeText ? withoutBlanks(list, conceptSlots(list, index, byId, starting)) : list;
      if (ready !== list) { latest.current = ready; update(ready); }
    } else {
      name = plainName(editable, byId);
      const concept = byName.get(name.toLowerCase());
      if (!name) { hint('Write which concept to add to after the +'); return false; }
      if (!concept) { hint(`No concept called “${name}” · /new makes one`); return false; }
      if (subtreeEnd(list, index) === index + 1) { hint('Add lines under it to send them'); return false; }
      request = { kind: 'concept_addition', concept_id: concept.id };
    }
    sendingNow.current.add(blockId);
    if (block.kind === 'send') setCreating(blockId);
    hint(null);
    try {
      await flush();
      const sent = await onPromote(blockId, request);
      // The branch left; the link it left behind takes its place here, and everything else stays as you have it.
      const link = sent?.blocks.find((item) => item.id === blockId);
      if (sent && link) {
        const current = latest.current;
        const at = current.findIndex((item) => item.id === blockId);
        if (at >= 0) {
          saved.current = JSON.stringify(sent.blocks);
          version.current = sent.version ?? undefined;
          update([...current.slice(0, at), link, ...current.slice(subtreeEnd(current, at))]);
          return true;
        }
      }
      return false;
    } catch (err) {
      const status = (err as { status?: number }).status;
      hint(status === 409 ? `“${name}” already exists · /add adds to it` : err instanceof Error ? err.message : 'Could not send it');
      return false;
    } finally {
      sendingNow.current.delete(blockId);
      setCreating((current) => (current === blockId ? null : current));
    }
  }

  // --- a ◇ line's labelled lines ---

  /** Changes one of them, from what was just written (which may not have been drawn yet). */
  function changeLine(index: number, change: (list: NoteBlock[], slots: Slots) => NoteBlock[]) {
    update(change(latest.current, conceptSlots(latest.current, index, byId, starting)));
  }
  /** Into its notes: the first line of them, or a new one. */
  function goToNotes(index: number) {
    // (From what was just written, which may not have been drawn yet.)
    const list = latest.current;
    const slots = conceptSlots(list, index, byId, starting);
    if (slots.rest.length) { edit(list[slots.rest[0]].id, 'end'); return; }
    const added = addNote(list, index, slots);
    update(added.blocks);
    edit(added.id, 'end');
  }
  function goToPart(blockId: string, part: ConceptPart | 'first') {
    // Already in it: go straight there (nothing would be drawn again to do it after).
    if (editing === `${FORM}${blockId}`) { focusPart(root.current, blockId, part); return; }
    partRequest.current = { id: blockId, part };
    setEditing(`${FORM}${blockId}`);
  }
  /** On with writing it: its first blank attribute, or the line that adds one. */
  const openForm = (index: number) => {
    const blank = forms.get(index)?.attributes.find((item) => !item.value.trim());
    goToPart(blocks[index].id, blank ? `a:${blank.key}` : 'add');
  };
  /** The concept a ◇ line's name already belongs to, if it isn't new after all. */
  const existingFor = (block: NoteBlock) => byName.get(plainName(newLineParts(toEditable(block.text, byId)).name, byId).toLowerCase());
  /** The name is taken: the ◇ line becomes a + line, so what's written under it goes on that concept's page. */
  async function addToExisting(blockId: string) {
    const list = latest.current;
    const index = list.findIndex((item) => item.id === blockId);
    if (index < 0) return;
    const next = withoutBlanks(list, conceptSlots(list, index, byId, starting)).slice();
    next[index] = { ...next[index], kind: 'add', text: nameText(next[index].text) };
    latest.current = next;
    update(next);
    if (subtreeEnd(next, index) > index + 1) await sendLine(blockId);
    edit(blockId, 'end');
  }
  async function createLine(blockId: string) {
    const block = latest.current.find((item) => item.id === blockId);
    if (block?.kind === 'send' && existingFor(block)) { await addToExisting(blockId); return; }
    // Created with the button: you go on writing after the link it leaves. (Moving on by yourself leaves you there.)
    if (await sendLine(blockId)) edit(blockId, 'end');
  }
  /** No concept after all: the name and what was written under it stay as ordinary lines. */
  function cancelLine(index: number) {
    const { kind: _kind, ...rest } = blocks[index];
    const slots = forms.get(index);
    const next = (slots ? withoutBlanks(blocks, slots) : blocks).slice();
    next[index] = { ...rest, text: nameText(rest.text) };
    setLineHints(({ [rest.id]: _gone, ...others }) => others);
    update(normalize(next));
    edit(rest.id, 'end');
  }
  /** The ◇ line whose branch the line at index is in (or is), if any. */
  function newConceptAround(index: number): number | null {
    for (let at = index; at >= 0; at -= 1) {
      if (forms.has(at) && index < subtreeEnd(blocks, at)) return at;
      if (blocks[at].depth === 0) return null;
    }
    return null;
  }

  type LineGhost = { suffix: string; hint: string; accept: () => void; onEnter?: boolean; cycle?: (step: number) => void };

  /** The "/" menu for the line being written: the commands matching what's typed where the caret is. */
  function slashFor(index: number, editable: string, caret: number): SlashMatch | null {
    if (!freeText) return null;
    const block = blocks[index];
    // Inside a flowchart, the commands say what kind of step a line is; elsewhere they send, link, or write one of your attributes.
    const lineStart = flowchartOwner(blocks, index) !== null ? [...STEP_COMMANDS, ...LINK_COMMANDS]
      : block.kind ? [] : [...(onPromote ? SEND_COMMANDS : []), ...LINK_COMMANDS, ...FLOWCHART_COMMANDS, ...attributeCommands(known)];
    const match = slashMatch(editable, caret, lineStart, LINK_COMMANDS, flowchartOwner(blocks, index) === null && !block.kind);
    return match && slashClosed !== `${block.id}:${match.start}` ? match : null;
  }

  /**
   * The part of a line that is a command still being written: a "/…" the menu is open for, or a "[[…" link not yet
   * closed. It shows in another colour (and, at the start of a line, the coding font) until it's done.
   */
  function pendingRange(index: number, editable: string, caret: number): [number, number] | null {
    const slash = slashFor(index, editable, caret);
    if (slash) return [slash.start, slash.start + 1 + slash.typed.length];
    const link = linkQuery(editable, caret);
    return link ? [link.start, caret] : null;
  }

  /** Runs a command from the menu: the "/…" typed is replaced by what the command makes. */
  function runSlash(index: number, editable: string, match: SlashMatch, option: LineCommand) {
    const block = latest.current[index];
    const before = editable.slice(0, match.start);
    const after = editable.slice(match.start + 1 + match.typed.length);
    const next = latest.current.slice();
    setCommandActive(0);
    if (option.does === 'send') {
      next[index] = { ...block, kind: option.kind, text: '' };
      update(next);
      focusRequest.current = { id: block.id, caret: 0 };
      return;
    }
    const inserted = option.does === 'link' ? '[['
      : option.does === 'attribute' ? `/${option.command}: `
        : option.does === 'flowchart' || (option.does === 'step' && option.command !== 'stop') ? `/${option.command} `
          : `/${option.command}`;
    const text = `${before}${inserted}${after}`;
    next[index] = { ...block, text: toStored(text, byName) };
    update(next);
    const caret = before.length + inserted.length;
    focusRequest.current = { id: block.id, caret };
    setCaretAt(caret);
    if (inserted.endsWith('[[')) setPicker({ blockId: block.id, start: caret - 2, query: '', caret, active: 0 });
  }

  /** The faded completion for a ◇ or + line being written, if any: the concept it names, when there is one. */
  function lineGhost(index: number, editable: string): LineGhost | null {
    if (!freeText) return null;
    const block = blocks[index];
    const replace = (text: string, patch: Partial<NoteBlock> = {}) => {
      const next = latest.current.slice();
      next[index] = { ...next[index], ...patch, text: toStored(text, byName) };
      update(next);
      focusRequest.current = { id: block.id, caret: 'end' };
    };
    if (!block.kind) return null;
    if (block.kind === 'send') {
      const existing = byName.get(plainName(editable, byId).toLowerCase());
      return existing ? { suffix: '', hint: `“${existing.name}” is already a concept · Tab adds to it`, accept: () => replace(existing.name, { kind: 'add' }) } : null;
    }
    const concept = completeConcept(editable, concepts);
    if (!concept || concept.name.toLowerCase() === editable.trim().toLowerCase()) return null;
    return { suffix: concept.name.slice(editable.trim().length), hint: `add to “${concept.name}”`, accept: () => replace(concept.name) };
  }

  function setKind(blockId: string, kind: 'send' | 'add' | undefined) {
    update(latest.current.map((block) => {
      if (block.id !== blockId) return block;
      const { kind: _old, ...rest } = block;
      return kind ? { ...rest, kind } : rest;
    }));
  }

  useEffect(() => () => saveRef.current(), []);

  useEffect(() => {
    const check = unindented.current;
    if (!check) return;
    unindented.current = null;
    const list = latest.current;
    const ancestor = list.findIndex((item) => item.id === check.ancestor);
    const line = list.findIndex((item) => item.id === check.line);
    if (ancestor >= 0 && line >= 0 && isSendLine(list[ancestor]) && (line < ancestor || line >= subtreeEnd(list, ancestor))) void sendLine(check.ancestor);
  }, [blocks]);

  /** The ◇ or + line whose branch holds the line at index, if any. */
  function sendAncestor(list: NoteBlock[], index: number): string | null {
    let depth = list[index].depth;
    for (let at = index - 1; at >= 0 && depth > 0; at -= 1) {
      if (list[at].depth >= depth) continue;
      if (isSendLine(list[at])) return list[at].id;
      depth = list[at].depth;
    }
    return null;
  }
  function noteUnindent(list: NoteBlock[], index: number) {
    const ancestor = freeText ? sendAncestor(list, index) : null;
    unindented.current = ancestor ? { ancestor, line: list[index].id } : null;
  }

  // The line being written can be aligned from the top bar.
  useEffect(() => {
    const block = editing === null ? undefined : blocks.find((item) => item.id === editing);
    if (!block) { lineFormat.set(null); return undefined; }
    const target = { align: (block.align ?? 'left') as Align, apply: (align: Align) => setAlign(block.id, align) };
    lineFormat.set(target);
    return () => { if (lineFormat.get() === target) lineFormat.set(null); };
  }, [editing, blocks]);

  function setAlign(blockId: string, align: Align) {
    update(latest.current.map((item) => {
      if (item.id !== blockId) return item;
      const { align: _old, ...rest } = item;
      return align === 'left' ? rest : { ...rest, align };
    }));
    focusRequest.current = { id: blockId, caret: 'end' };
  }
  useEffect(() => {
    if (!focusTitle) return;
    titleInput.current?.focus();
    titleInput.current?.select();
  }, [focusTitle]);

  // Arriving at a bullet: it flashes briefly.
  useEffect(() => {
    if (!highlight) return undefined;
    const at = latest.current.findIndex((item) => item.id === highlight.blockId);
    const owner = renderFlowchart && at >= 0 ? flowchartOwner(latest.current, at) : null;
    setFlash(owner !== null ? latest.current[owner].id : highlight.blockId);
    const timeout = window.setTimeout(() => setFlash(null), 1800);
    return () => window.clearTimeout(timeout);
  }, [highlight?.blockId, highlight?.requestId]);

  useEffect(() => {
    if (flash) root.current?.querySelector<HTMLElement>(`[data-block-row="${flash}"]`)?.scrollIntoView?.({ block: 'center' });
  }, [flash]);

  useLayoutEffect(() => {
    const wanted = partRequest.current;
    if (wanted) {
      partRequest.current = null;
      focusPart(root.current, wanted.id, wanted.part);
    }
    const request = focusRequest.current;
    if (!request) return;
    const element = root.current?.querySelector<HTMLTextAreaElement>(`textarea[data-block-id="${request.id}"]`);
    if (!element) return;
    focusRequest.current = null;
    element.focus();
    const caret = request.caret === 'end' ? element.value.length : Math.min(request.caret, element.value.length);
    element.setSelectionRange(caret, caret);
    setCaretAt(caret);
  });

  // A line can change by itself (a link shows its name once its concept has loaded), which moves the caret.
  useLayoutEffect(() => {
    const element = root.current?.querySelector<HTMLTextAreaElement>('textarea[data-block-id]');
    if (element && element === document.activeElement) setCaretAt(element.selectionStart);
  }, [concepts]);

  useLayoutEffect(() => {
    const element = root.current?.querySelector<HTMLTextAreaElement>('textarea[data-block-id]');
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  });

  function update(next: NoteBlock[]) {
    latest.current = next;
    setBlocks(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => saveRef.current(), SAVE_DELAY_MS);
  }

  function edit(id: string, caret: number | 'end' = 'end') {
    focusRequest.current = { id, caret };
    setEditing(id);
  }

  /**
   * A click on the page's empty space puts the cursor where you'd expect: below the last line, at its end; beside a
   * line (in the margin, or over its bullet), in that line. Clicks on the title, on text, or on what's shown under the
   * outline (a concept page's mentions) keep their own behaviour.
   */
  function clickEmptySpace(event: MouseEvent<HTMLDivElement>) {
    if (event.button !== 0 || !root.current) return;
    const target = event.target as HTMLElement;
    const outline = root.current.querySelector<HTMLElement>('.note-outline');
    const row = target.closest<HTMLElement>('[data-block-row]');
    const empty = target === root.current || target === outline || (row !== null && (target === row || target.matches('.note-toggle-space, .note-bullet, .note-bullet-none')));
    if (!empty || !outline) return;
    const rows = [...outline.querySelectorAll<HTMLElement>('[data-block-row]')];
    if (!rows.length) return;
    const y = event.clientY;
    const below = root.current.querySelector<HTMLElement>('[data-note-after]')?.getBoundingClientRect().top ?? Infinity;
    const last = rows[rows.length - 1];
    const hit = row ?? rows.find((item) => { const box = item.getBoundingClientRect(); return y >= box.top && y <= box.bottom; })
      ?? (y > last.getBoundingClientRect().bottom && y < below ? last : null);
    const id = hit?.dataset.blockRow;
    if (!hit || !id) return;
    event.preventDefault();
    // Level with a line and left of its text: the start of the line. Anywhere else: its end.
    const text = hit.querySelector<HTMLElement>('.note-text, .note-input-wrap');
    const level = y <= hit.getBoundingClientRect().bottom;
    edit(id, level && text !== null && event.clientX < text.getBoundingClientRect().left ? 0 : 'end');
  }

  function leaveEditor(event: FocusEvent<HTMLDivElement>) {
    if (root.current?.contains(event.relatedTarget as Node | null)) return;
    save();
    group.current = {};
  }

  async function commitTitle() {
    const name = title.trim();
    if (!name) { setTitle(note.name); return; }
    if (name === note.name) return;
    try { await onRename(name); onError(null); }
    catch (err) { setTitle(note.name); onError(err instanceof Error ? err.message : 'Could not rename the note'); }
  }

  function setText(index: number, editable: string, caret: number) {
    const block = blocks[index];
    const next = blocks.slice();
    setCaretAt(caret);
    setCommandActive((current) => (editable.includes('/') ? current : 0));
    if (`${block.id}:${slashStart(editable, caret)}` !== slashClosed) setSlashClosed(null);
    // "/new " or "/add " typed in full makes the line a ◇ (new concept) or + (add to a concept) line at once.
    const command = freeText && onPromote && !block.kind ? typedCommand(editable) : null;
    if (command) {
      next[index] = { ...block, kind: command.kind, text: toStored(command.rest, byName) };
      update(next);
      focusRequest.current = { id: block.id, caret: command.rest.length };
      return;
    }
    // A ◇ line is just the name. "concept{Folder}" typed after it, the older way of writing it, goes to its folder line.
    if (forms.has(index)) {
      const typed = newLineParts(editable);
      const folder = typed.open < 0 ? newLineParts(block.text).folder : typed.folder;
      next[index] = { ...block, text: withFolder(toStored(typed.open < 0 ? editable : typed.name, byName), folder) };
      update(next);
      if (typed.open >= 0 && !typed.closed) { goToPart(block.id, 'folder'); return; }
      const link = linkQuery(editable, caret);
      setPicker(link ? { blockId: block.id, start: link.start, query: link.query, caret, active: 0 } : null);
      return;
    }
    const shortcut = freeText ? lineShortcut(block, editable) : null;
    if (shortcut) {
      next[index] = { ...withStyle(block, shortcut.style), text: toStored(editable.slice(shortcut.length), byName) };
      update(next);
      focusRequest.current = { id: block.id, caret: Math.max(0, caret - shortcut.length) };
      return;
    }
    const text = toStored(editable, byName);
    next[index] = { ...block, text };
    update(next);
    // "/uses [[" reads back as "/uses: [[": the caret stays after what was typed.
    const shift = editable.startsWith('/') && !/^\/[^[]*:/.test(editable) ? toEditable(text, byId).length - editable.length : 0;
    if (shift) { focusRequest.current = { id: block.id, caret: caret + shift }; setCaretAt(caret + shift); }
    const open = linkQuery(editable, caret);
    setPicker(open ? { blockId: block.id, start: open.start + shift, query: open.query, caret: caret + shift, active: 0 } : null);
  }

  /** The [[ completion: matching concepts, close spellings, then a new concept when the name isn't one yet. */
  function pickerOptions(query: string): LinkOption[] {
    return linkOptions(concepts, query, Boolean(createConcept));
  }

  /** Accepts a suggestion: the typed [[name becomes the link; a new name also opens its labelled lines. */
  function choose(index: number, element: HTMLTextAreaElement, option: LinkOption) {
    if (!picker) return;
    const { value } = element;
    const caret = element.selectionStart;
    const name = option.kind === 'concept' ? option.concept.name : option.name;
    const inserted = `[[${name}]]`;
    const rest = value.slice(caret).replace(/^\]\]/, '');
    const next = blocks.slice();
    const text = toStored(value.slice(0, picker.start) + inserted + rest, byName);
    next[index] = { ...blocks[index], text: forms.has(index) ? withFolder(text, newLineParts(blocks[index].text).folder) : text };
    update(next);
    setPicker(null);
    if (option.kind === 'concept') {
      focusRequest.current = { id: blocks[index].id, caret: picker.start + inserted.length };
      return;
    }
    setDraftError(null);
    setDraft({ blockId: blocks[index].id, name, typed: true });
  }

  /** Replaces the cited [[name]] with a link to the concept. */
  function linkDraft(target: Draft, concept: Concept) {
    setDraft(null);
    const index = latest.current.findIndex((item) => item.id === target.blockId);
    if (index < 0) return;
    const current = latest.current[index];
    const text = current.text.replace(`[[${target.name}]]`, `[[c:${concept.id}]]`);
    const next = latest.current.slice();
    next[index] = { ...current, text };
    update(next);
    if (!target.typed) return;
    const names = new Map(byId).set(concept.id, concept);
    const at = toEditable(text, names).indexOf(`[[${concept.name}]]`);
    edit(current.id, at < 0 ? 'end' : at + concept.name.length + 4);
  }

  /** The concepts linked in what's written so far help to guess its folder. */
  function guessForDraft(target: Draft, written: CitedDraft) {
    const index = blocks.findIndex((item) => item.id === target.blockId);
    const text = linksStored([...written.attributes.map((item) => item.value), written.notes].join('\n'), byName);
    const linked = [...text.matchAll(/\[\[c:(\d+)\]\]/g)].map((match) => Number(match[1]));
    return index < 0 ? null : guessFolder(blocks, index, entries, linked);
  }

  /** The labelled lines are done: create the concept, with them as its page. The line citing it keeps the link. */
  async function finishDraft(written: CitedDraft) {
    const target = draft;
    if (!target || !createConcept) return;
    const index = latest.current.findIndex((item) => item.id === target.blockId);
    const folder = written.folder.trim() || guessForDraft(target, written);
    setDraftBusy(true);
    setDraftError(null);
    try {
      const concept = await createConcept({
        name: target.name,
        blocks: pageFrom(written.attributes, written.notes, byName),
        ...(folder ? { folder_name: folder } : {}),
        near: index < 0 ? [] : nearbyConcepts(latest.current, index),
      });
      linkDraft(target, concept);
    } catch (err) {
      setDraftError(err instanceof Error ? err.message : 'Could not create the concept');
    } finally {
      setDraftBusy(false);
    }
  }

  /** No concept after all: the name stays as plain [[text]], with what was written so far under it. */
  function cancelDraft(written: CitedDraft) {
    const target = draft;
    setDraft(null);
    const index = latest.current.findIndex((item) => item.id === target?.blockId);
    if (!target || index < 0) return;
    const block = latest.current[index];
    const kept = pageFrom(written.attributes, written.notes, byName);
    if (kept.length) {
      const next = latest.current.slice();
      next.splice(index + 1, 0, ...kept.map((item) => withStyle({ ...item, depth: block.depth + 1 }, freeText ? 'text' : undefined)));
      update(next);
    }
    if (!target.typed) return;
    const at = toEditable(block.text, byId).indexOf(`[[${target.name}]]`);
    edit(block.id, at < 0 ? 'end' : at + target.name.length + 4);
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>, index: number) {
    const element = event.currentTarget;
    const { value, selectionStart: caret, selectionEnd } = element;
    const block = blocks[index];
    const position = shown.indexOf(index);
    const around = forms.size ? newConceptAround(index) : null;
    if (around !== null && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void createLine(blocks[around].id);
      return;
    }
    const options = picker?.blockId === block.id ? pickerOptions(picker.query) : [];

    if (options.length && picker) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setPicker({ ...picker, active: (picker.active + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length });
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        choose(index, element, options[picker.active] ?? options[0]);
        return;
      }
    }
    const slash = !(options.length && picker) ? slashFor(index, value, caret) : null;
    if (slash) {
      const count = slash.options.length;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        setCommandActive((current) => (current + (event.key === 'ArrowDown' ? 1 : -1) + count) % count);
        return;
      }
      if ((event.key === 'Tab' && !event.shiftKey) || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault();
        runSlash(index, value, slash, slash.options[commandActive % count]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setSlashClosed(`${block.id}:${slash.start}`);
        return;
      }
    }
    const ghost = !slash && !(options.length && picker) && !value.slice(caret).trim() ? lineGhost(index, value) : null;
    if (ghost) {
      if ((event.key === 'Tab' && !event.shiftKey) || (event.key === 'Enter' && ghost.onEnter && !event.shiftKey)) {
        event.preventDefault();
        ghost.accept();
        return;
      }
      if (ghost.cycle && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        ghost.cycle(event.key === 'ArrowDown' ? 1 : -1);
        return;
      }
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (picker) { setPicker(null); return; }
      setEditing(null);
      requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-block-view="${block.id}"]`)?.focus());
      return;
    }
    if (event.altKey && event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      update(move(blocks, index, event.key === 'ArrowUp' ? -1 : 1));
      focusRequest.current = { id: block.id, caret };
      return;
    }
    // From a ◇ line's name into its labelled lines, and from the first of its notes back up to them.
    if (forms.has(index) && ((event.key === 'Tab' && !event.shiftKey && value.trim()) || (event.key === 'Enter' && !event.shiftKey) || event.key === 'ArrowDown')) {
      event.preventDefault();
      goToPart(block.id, 'first');
      return;
    }
    if (around !== null && around !== index && caret === 0 && selectionEnd === 0 && forms.get(around)!.rest[0] === index && (event.key === 'ArrowUp' || (event.key === 'Backspace' && !value && !hasChildren(blocks, index)))) {
      event.preventDefault();
      if (event.key === 'Backspace') update(blocks.filter((_, at) => at !== index));
      goToPart(blocks[around].id, 'add');
      return;
    }
    // Tab with no notes written goes on to the folder, next to Create.
    if (event.key === 'Tab' && !event.shiftKey && !value && around !== null && around !== index && forms.get(around)!.rest.length === 1) {
      event.preventDefault();
      update(blocks.filter((_, at) => at !== index));
      goToPart(blocks[around].id, 'folder');
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      if (event.shiftKey) noteUnindent(blocks, index);
      update(event.shiftKey ? outdent(blocks, index) : indent(blocks, index));
      focusRequest.current = { id: block.id, caret };
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      // Enter on an empty line steps out of the list: an indented line moves out a level, and in a journal note an
      // empty bullet at the left edge becomes plain text, so you can go on writing outside the bullets.
      if (!value && block.depth > 0) {
        noteUnindent(blocks, index);
        update(outdent(blocks, index));
        focusRequest.current = { id: block.id, caret: 0 };
        return;
      }
      if (!value && freeText && isBullet(block) && block.kind !== 'send') {
        const next = blocks.slice();
        next[index] = withStyle(block, 'text');
        update(next);
        focusRequest.current = { id: block.id, caret: 0 };
        return;
      }
      // In a journal note the new line keeps the line's look: text stays text, bullets stay bullets.
      const nextStyle = isBullet(block) ? undefined : 'text';
      if (caret === 0 && selectionEnd === 0 && value) {
        const inserted = insertBefore(blocks, index);
        if (freeText) inserted[index] = withStyle(inserted[index], nextStyle);
        update(inserted);
        focusRequest.current = { id: block.id, caret: 0 };
        return;
      }
      // Split the stored text at the same point as the edited text, so a link before the caret stays intact.
      const storedCaret = toStored(value.slice(0, caret), byName).length;
      const result = split(blocks, index, storedCaret);
      if (freeText) result.blocks[result.focus] = withStyle(result.blocks[result.focus], nextStyle);
      // Like a code editor after a ":", Enter at the end of a question in a flowchart (or of the /flowchart line)
      // indents the next line, ready for its branches (or its first step).
      const opens = caret === value.length && (flowchartLine(block.text) !== null || (flowchartOwner(blocks, index) !== null && value.trimEnd().endsWith('?')));
      if (opens) result.blocks[result.focus] = { ...result.blocks[result.focus], depth: block.depth + 1 };
      if (block.align) result.blocks[result.focus] = { ...result.blocks[result.focus], align: block.align };
      update(result.blocks);
      edit(result.blocks[result.focus].id, 0);
      return;
    }
    if (event.key === 'Backspace' && caret === 0 && selectionEnd === 0) {
      // At the very start of a line, Backspace undoes one thing at a time before joining lines: the ★ mark, then the
      // indent (one level per press), then, in a journal note, the bullet (leaving plain text).
      const markerOff = freeText && isSendLine(block);
      const unindent = !markerOff && block.depth > 0;
      const unbullet = !markerOff && !unindent && freeText && isBullet(block);
      if (markerOff || unindent || unbullet) {
        event.preventDefault();
        if (unindent) {
          noteUnindent(blocks, index);
          update(outdent(blocks, index));
        } else {
          const next = blocks.slice();
          if (markerOff) {
            const { kind: _kind, ...rest } = block;
            next[index] = forms.has(index) ? { ...rest, text: nameText(rest.text) } : rest;
          } else {
            next[index] = withStyle(block, 'text');
          }
          update(next);
        }
        focusRequest.current = { id: block.id, caret: 0 };
        return;
      }
      const previous = position > 0 ? shown[position - 1] : null;
      if (previous === null) return;
      event.preventDefault();
      // A ◇ line's own text is only its name: a line after it doesn't join it.
      if (value && forms.has(previous)) { goToPart(blocks[previous].id, 'folder'); return; }
      if (!value) {
        update(normalize(blocks.filter((_, at) => at !== index)));
        edit(blocks[previous].id, 'end');
        return;
      }
      const merged = mergeIntoPrevious(blocks, index, previous);
      update(merged.blocks);
      edit(blocks[previous].id, toEditable(blocks[previous].text, byId).length);
      return;
    }
    if (event.key === 'ArrowUp' && !event.shiftKey && !value.slice(0, caret).includes('\n') && position > 0) {
      event.preventDefault();
      edit(blocks[shown[position - 1]].id, 'end');
      return;
    }
    if (event.key === 'ArrowDown' && !event.shiftKey && !value.slice(caret).includes('\n') && position < shown.length - 1) {
      event.preventDefault();
      edit(blocks[shown[position + 1]].id, 0);
    }
  }

  // Each flowchart's block (its /flowchart line and the lines under it), by every line in it, and whether one of
  // its lines is being edited (then they show as text, with the drawing after them).
  const flowRegions = useMemo(() => {
    const regions = new Map<number, { start: number; end: number; open: boolean; names: string[] }>();
    if (!renderFlowchart) return regions;
    for (let index = 0; index < blocks.length; index += 1) {
      if (flowchartLine(blocks[index].text) === null || regions.has(index)) continue;
      const end = flowchartEnd(blocks, index);
      const open = blocks.slice(index, end).some((item) => item.id === editing);
      const names = flowStepNames(blocks.slice(index + 1, end).map((item) => ({ text: toEditable(item.text, byId), depth: item.depth })));
      const region = { start: index, end, open, names };
      for (let at = index; at < end; at += 1) regions.set(at, region);
    }
    return regions;
  }, [blocks, editing, byId, renderFlowchart]);

  return (
    <div ref={root} className="note-editor" data-testid="note-editor" onBlur={leaveEditor} onMouseDown={clickEmptySpace}>
      {header}
      <input
        ref={titleInput}
        className="note-title"
        aria-label={titleLabel}
        value={title}
        maxLength={140}
        onChange={(event) => setTitle(event.target.value)}
        onBlur={() => void commitTitle()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); void commitTitle(); edit(blocks[shown[0]].id, 'end'); }
          if (event.key === 'Escape') { setTitle(note.name); event.currentTarget.blur(); }
        }}
      />
      {changedElsewhere && (
        <div className="note-changed" role="alert">
          <span>This was changed somewhere else since you opened it, so your last changes here aren't saved.</span>
          <button type="button" className="flow-btn" onClick={keepThis}>Keep this one</button>
          {onReload && <button type="button" className="flow-btn" onClick={onReload}>Show the other one</button>}
        </div>
      )}
      <div className="note-outline" role="list" aria-label="Outline">
        {shown.map((index) => {
          const block = blocks[index];
          const isEditing = editing === block.id;
          const options = isEditing && picker?.blockId === block.id ? pickerOptions(picker.query) : [];
          const editableText = isEditing ? editableOf(block) : '';
          const slots = forms.get(index);
          const pending = isEditing ? pendingRange(index, editableText, caretAt) : null;
          const named = isEditing ? attributeEnd(editableText) : 0;
          const commandLine = pending !== null && pending[0] === 0 && editableText.startsWith('/');
          const flowName = flowchartLine(block.text);
          // A flowchart's lines are drawn as the flowchart while none of them is being edited.
          const region = renderFlowchart ? flowRegions.get(index) : undefined;
          if (region && region.start !== index && !region.open) return null;
          // Inside a flowchart, a step written with its kind ("/io Read the order"): the kind shows as a command.
          const inFlow = Boolean(region) && region!.start !== index;
          const attribute = inFlow ? null : attributeLine(block.text);
          const relation = flowName !== null ? { label: 'flowchart', rest: flowName } : attribute;
          const stepKind = inFlow ? /^\/(start|end|process|decision|io|data|external|sub|stop)\b\s*/i.exec(block.text) : null;
          // A step, branch or arrow line of a flowchart (not its /flowchart line): coloured like code.
          const flowLine = inFlow;
          const parent = flowLine ? blocks.slice(0, index).reverse().find((item) => item.depth < block.depth) : undefined;
          const parentText = parent ? toEditable(parent.text, byId).trim() : '';
          const flowBranch = flowLine && (parentText.endsWith('?') || /^\/decision\b/i.test(parentText) || /(->|→)\s*[^>]*\?\s*$/.test(parentText));
          const flowNames = flowLine ? region!.names : [];
          const flowTokenView = (token: FlowToken, position: number, shown: boolean) => (
            token.kind === 'arrow' ? <span key={position} className="flow-token-arrow">{shown ? ` ${token.text.includes('→') || token.text.includes('->') ? '→' : token.text} ` : token.text}</span>
              : token.kind === 'label' ? <span key={position} className={`flow-token-label flow-token-${token.tone}`}>{token.text}</span>
                : token.kind === 'back' ? <Fragment key={position}><span className="flow-token-back">{token.text}</span><span className={findsStep(token.target, flowNames) ? 'flow-token-target' : 'flow-token-target flow-token-missing'} title={findsStep(token.target, flowNames) ? undefined : `No step called “${token.target}”`}>{token.target}</span></Fragment>
                  : <Fragment key={position}>{shown ? segments(token.text, byId, items).map((segment, at) => (segment.kind === 'concept' ? <span key={at} className="note-concept" data-concept={segment.id}>{segment.name}</span> : segment.kind === 'math' ? <MathText key={at} tex={segment.tex} display={false} /> : <span key={at}>{'text' in segment ? segment.text : segment.name}</span>)) : token.text}</Fragment>
          );
          const drawing = region && renderFlowchart && (region.open ? index === region.end - 1 : index === region.start)
            ? <Fragment key={`flowchart-${blocks[region.start].id}`}>{renderFlowchart(blocks[region.start].id, (id) => edit(id, 'end'))}</Fragment> : null;
          return (
            <Fragment key={block.id}>
            <div className={`note-block${flash === block.id ? ' note-block-flash' : ''}${freeText && !isBullet(block) ? ' note-block-text' : ''}${isSendLine(block) ? ' note-block-send' : ''}${own.has(index) ? ' concept-own' : ''}${flowLine ? ' note-block-flow' : ''}`} role="listitem" aria-level={block.depth + 1} style={{ paddingLeft: block.depth * 22, ...(flowLine ? { '--guides': `${block.depth * 22}px` } : {}) } as CSSProperties} data-testid="note-block" data-block-row={block.id}>
              <span className="note-toggle-space" />
              {isSendLine(block) ? (
                <span className={`note-marker note-marker-${block.kind}`} role="img" aria-label={block.kind === 'send' ? 'New concept line' : 'Add-to-concept line'}>
                  {block.kind === 'send' ? NEW_MARKER : ADD_MARKER}
                </span>
              ) : freeText && block.style ? (
                <span className="note-bullet-none" aria-hidden="true" />
              ) : <span className="note-bullet" aria-hidden="true" />}
              {isEditing ? (
                <div className="note-input-wrap">
                  {!pending && flowLine && (
                    <div className="note-ghost note-pending-line" style={block.align ? { textAlign: block.align } : undefined} aria-hidden="true">
                      {flowTokens(editableText, flowBranch).map((token, position) => flowTokenView(token, position, false))}
                    </div>
                  )}
                  {!pending && !flowLine && named > 0 && (
                    <div className="note-ghost note-pending-line" style={block.align ? { textAlign: block.align } : undefined} aria-hidden="true">
                      <span className="note-attribute-typed">{editableText.slice(0, named)}</span>{editableText.slice(named)}
                    </div>
                  )}
                  {pending && (
                    // The line drawn over its textarea (whose own text is hidden), so the unfinished command can differ.
                    <div className={`note-ghost note-pending-line${commandLine ? ' note-ghost-command' : ''}`} style={block.align ? { textAlign: block.align } : undefined} aria-hidden="true">
                      {editableText.slice(0, pending[0])}
                      <span className="note-pending">{editableText.slice(pending[0], pending[1])}</span>
                      {editableText.slice(pending[1])}
                    </div>
                  )}
                  <textarea
                    className={`note-input${commandLine ? ' note-input-command' : ''}${pending || flowLine || named ? ' note-input-overlaid' : ''}`}
                    style={block.align ? { textAlign: block.align } : undefined}
                    data-block-id={block.id}
                    aria-label="Bullet text"
                    rows={1}
                    value={editableText}
                    placeholder={slots ? 'Name of the concept' : undefined}
                    onChange={(event) => setText(index, event.target.value, event.target.selectionStart)}
                    onSelect={(event) => setCaretAt(event.currentTarget.selectionStart)}
                    onKeyDown={(event) => keyDown(event, index)}
                    onBlur={(event) => {
                      setPicker(null);
                      // Going to a ◇ line's labelled lines, or to another window for a moment, isn't moving on.
                      if ((event.relatedTarget as Element | null)?.closest?.('[data-concept-form]') || !movedOn(event)) return;
                      setEditing((current) => (current === block.id ? null : current));
                    }}
                  />
                  {options.length > 0 && picker && (
                    <LinkGhost
                      value={editableText}
                      caret={picker.caret}
                      query={picker.query}
                      options={options}
                      active={picker.active}
                      onAccept={() => {
                        const element = root.current?.querySelector<HTMLTextAreaElement>(`textarea[data-block-id="${block.id}"]`);
                        if (element) choose(index, element, options[picker.active] ?? options[0]);
                      }}
                    />
                  )}
                  {!(options.length > 0 && picker) && (() => {
                    const editable = editableText;
                    const slash = slashFor(index, editable, caretAt);
                    if (slash) {
                      return <SlashMenu options={slash.options} active={commandActive % slash.options.length} onActive={setCommandActive} onChoose={(option) => runSlash(index, editable, slash, option)} />;
                    }
                    const ghost = slots ? null : lineGhost(index, editable); // a taken name is said on its last line
                    return ghost ? <FadedSuffix value={editable} caret={caretAt} suffix={ghost.suffix} hint={ghost.hint} onAccept={ghost.accept} /> : null;
                  })()}
                </div>
              ) : (
                <div
                  className="note-text"
                  style={block.align ? { textAlign: block.align } : undefined}
                  tabIndex={0}
                  data-block-view={block.id}
                  aria-label={block.text ? undefined : 'Empty bullet'}
                  onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); edit(block.id); } }}
                  onMouseDown={(event) => { if (!(event.target as HTMLElement).closest('button')) { event.preventDefault(); edit(block.id); } }}
                >
                  {relation && <span className={attribute ? 'note-attribute' : 'note-relation'}>{relation.label}</span>}
                  {stepKind && <span className="note-slash">/{stepKind[1]}</span>}
                  {block.text && flowLine && !stepKind ? flowTokens(toEditable(block.text, byId), flowBranch).map((token, position) => flowTokenView(token, position, true))
                    : block.text ? segments(relation ? relation.rest : stepKind ? block.text.slice(stepKind[0].length) : slots ? nameText(block.text) : block.text, byId, items).map((segment, position) =>
                    segment.kind === 'concept' ? (
                      <button key={position} type="button" tabIndex={-1} className="note-concept" data-concept={segment.id} onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.stopPropagation(); onOpenConcept(segment.id); }}>{segment.name}</button>
                    ) : segment.kind === 'unlinked' ? (
                      createConcept && segment.text !== 'Missing concept' ? (
                        <button key={position} type="button" tabIndex={-1} className="note-unlinked" title="Not a concept yet: click to create it" onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.stopPropagation(); setDraftError(null); setDraft({ blockId: block.id, name: segment.text, typed: false }); }}>{segment.text}</button>
                      ) : <span key={position} className="note-unlinked" title="No concept with this name">{segment.text}</span>
                    ) : segment.kind === 'item' ? (
                      <button key={position} type="button" tabIndex={-1} className="note-concept note-item" onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.stopPropagation(); onOpenItem?.(segment.item, segment.id); }}>{segment.name}</button>
                    ) : segment.kind === 'math' ? <MathText key={position} tex={segment.tex} display={segment.display} />
                        : <span key={position}>{segment.text}</span>,
                  ) : slots ? <span className="concept-form-unnamed">Name of the concept</span> : null}
                </div>
              )}
            </div>
            {slots && (
              <ConceptLineForm
                blockId={block.id}
                depth={block.depth}
                name={toEditable(nameText(block.text), byId)}
                attributes={slots.attributes}
                open={opened === index}
                onOpen={() => openForm(index)}
                known={known}
                valuesOf={valuesOf}
                concepts={concepts}
                hasNotes={slots.rest.length > 0}
                onFocus={() => setEditing(`${FORM}${block.id}`)}
                onBlur={() => setEditing((current) => (current === `${FORM}${block.id}` ? null : current))}
                onChange={(key, text) => changeLine(index, (list, now) => writeAttribute(list, index, now, key, text, byName))}
                onAdd={(label) => changeLine(index, (list, now) => addAttribute(list, index, now, label))}
                onRemove={(key) => changeLine(index, (list, now) => removeAttribute(list, now, key))}
                onLeave={(way) => { if (way === 'next') goToNotes(index); else edit(block.id, 'end'); }}
                onDone={() => setEditing(null)}
                onCreate={() => void createLine(block.id)}
              />
            )}
            {lineHints[block.id] && isSendLine(block) && !slots && <div className="note-line-hint" role="status" style={{ paddingLeft: block.depth * 22 + 28 }}>{lineHints[block.id]}</div>}
            {draft?.blockId === block.id && createConcept && (
              <CitedConceptForm
                key={draft.name}
                name={draft.name}
                depth={block.depth}
                concepts={concepts}
                entries={entries}
                starting={starting}
                known={known}
                valuesOf={valuesOf}
                guess={(written) => guessForDraft(draft, written)}
                busy={draftBusy}
                error={draftError}
                onCreate={(written) => void finishDraft(written)}
                onCancel={cancelDraft}
                onPick={(concept) => linkDraft(draft, concept)}
              />
            )}
            {drawing}
            {(finishes.get(index) ?? []).slice().reverse().map((at) => (
              <ConceptLineFinish
                key={`create-${blocks[at].id}`}
                formId={blocks[at].id}
                open={opened === at}
                onOpen={() => openForm(at)}
                folder={newLineParts(blocks[at].text).folder ?? ''}
                entries={entries}
                folderGuess={guessFolder(blocks, at, entries)}
                onFolder={(text) => changeLine(at, (list) => setFolder(list, at, text))}
                existing={existingFor(blocks[at])?.name}
                onAddToExisting={() => void addToExisting(blocks[at].id)}
                onBack={() => goToPart(blocks[at].id, 'add')}
                onDone={() => setEditing(null)}
                depth={blocks[at].depth}
                busy={creating === blocks[at].id}
                error={lineHints[blocks[at].id]}
                onCreate={() => void createLine(blocks[at].id)}
                onCancel={() => cancelLine(at)}
                onFocus={() => setEditing(`${FORM}${blocks[at].id}`)}
                onBlur={() => setEditing((current) => (current === `${FORM}${blocks[at].id}` ? null : current))}
              />
            ))}
            </Fragment>
          );
        })}
      </div>
      {children && <div data-note-after="">{children}</div>}
    </div>
  );
}
