import { BookOpen, CalendarDays, ChevronDown, ChevronRight, CornerLeftUp, Folder, NotebookText, PanelLeftClose, PanelLeftOpen, Plus, Workflow } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type ReactNode, type FocusEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';

import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { InlineCreatePanel, NewFlowchartForm, NewFolderForm } from './FlowForms';
import { resolveDrop, type DragItem, type DropTarget, type DropZone, type SidebarMove } from './sidebarDnd';
import type { RecallLevel } from './recallNeed';
import type { Concept, Flowchart, KnowledgeEntry, Note } from '../types';
import { ItemDialog, type SidebarItem } from '../workspace/ItemDialogs';
import { NEW_NOTE_SHORTCUT } from '../workspace/shortcuts';

export type CreationRequest = { kind: 'folder'; parentId: number | null } | { kind: 'flowchart'; parentId: number | null };

type Props = {
  entries: KnowledgeEntry[];
  flowcharts: Flowchart[];
  concepts: Concept[];
  currentFlowchartId: number | null;
  currentFolderId: number | null;
  creationRequest: CreationRequest | null;
  onRequestCreation: (request: CreationRequest | null) => void;
  onOpenFlowchart: (flowchartId: number) => void;
  onSelectConcept: (conceptId: number) => void;
  onEntryCreated: (entry: KnowledgeEntry) => void;
  onFlowchartCreated: (flowchart: Flowchart) => void;
  /** Adds a "New step" node to this flowchart immediately — no form first. The canvas/inspector is where it gets edited. */
  onAddStep: (flowchartId: number) => void;
  /** Persists a drag-and-drop reorganization. Without it the rows are not draggable. */
  onMoveItem?: (move: SidebarMove) => void;
  /** True while a move is being saved; dragging is paused so two moves never overlap. */
  moveDisabled?: boolean;
  onRenameItem?: (item: SidebarItem, name: string) => Promise<void>;
  onTrashItem?: (item: SidebarItem) => Promise<void>;
  onTrashConcept?: (conceptId: number) => Promise<void>;
  onMoveTo?: (item: SidebarItem, folderId: number | null, entryId?: number | null) => Promise<void>;
  revealFolderId?: number;
  revealRequestId?: number;
  allowCreationRoot?: boolean;
  /**
   * Flowcharts the user put in the recall list, with how badly each needs revisiting (null: no steps yet). Only
   * passed while the optional recall setting is on; those rows get a faint green / yellow / red tint.
   */
  recallLevels?: ReadonlyMap<number, RecallLevel | null>;
  /** Adds a flowchart to, or removes it from, the recall list. Without it the menu offers neither. */
  onToggleRecall?: (flowchartId: number, add: boolean) => void;
  /** The Journal's notes (as much of it as is loaded). Without onCreateNote there is no "New note". */
  notes?: Note[];
  /** The notes Files shows: each in the folder it was filed in, and unsorted ones under the Inbox. */
  filesNotes?: Note[];
  /** Sorts a note that was put somewhere by hand automatically again. */
  onSortNote?: (noteId: number) => void;
  currentNoteId?: number | null;
  onOpenNote?: (noteId: number) => void;
  onCreateNote?: (folderId: number | null) => void;
  /** Shown at the top of the sidebar in place of a title (the vault switcher). */
  header?: ReactNode;
  /** More of the Journal is there to load; reaching the end of the list (or "Older notes") asks for it. */
  hasMoreNotes?: boolean;
  onLoadMoreNotes?: () => void;
  /** Hidden for now (pulled away, or while you write); it comes back when the page says so. */
  hidden?: boolean;
  /** Dragging the sidebar's edge almost shut hides it. */
  onPullAway?: () => void;
  /** Given, the sidebar has a Journal view: notes outside folders, in time order, instead of an "Unfiled" group.
   * (The app opens on today's note itself, so there is no Today button.) */
  onOpenToday?: () => void;
};

const recallHint = (level: RecallLevel | null) => (level ? `In recall · needs review: ${level}` : 'In recall · no steps yet');

type FolderNode = {
  entry: KnowledgeEntry; children: FolderNode[]; flowcharts: Flowchart[]; concepts: KnowledgeEntry[]; notes: Note[]; conceptCount: number; flowchartCount: number;
  /** Arrived without being opened yet, anywhere inside: flowcharts, concept files, and whether a note did. */
  newFlowcharts: number; newConcepts: number; newNote: boolean;
  /** When something was last added anywhere inside (ms), for the Recent order. */
  latest: number;
};

/** How the Files view orders folders and what's in them: by when something was last added, or as arranged. */
export type FilesSort = 'recent' | 'manual';
export const FILES_SORT_KEY = 'semanticStudy.filesSort';
const time = (value?: string | null) => { const parsed = value ? Date.parse(value) : NaN; return Number.isNaN(parsed) ? 0 : parsed; };
type MenuTarget = { kind: 'root' } | SidebarItem;
type DropHint = { target: DropTarget; zone: DropZone; state: 'valid' | 'invalid' | 'noop' };

/** How long a dragged item must hover over a collapsed folder before it opens. */
const AUTO_EXPAND_MS = 600;

const sameTarget = (a: DropTarget, b: DropTarget) => a.kind === b.kind && (a.kind === 'root' || a.id === (b as { id: number }).id);

/** Which part of a row the pointer is over. A flowchart can only go *into* a folder row; a folder can also be
 * placed before/after one (outer quarters of the row). */
function dropZone(event: ReactDragEvent<HTMLElement>, dragKind: DragItem['kind'], targetKind: 'folder' | 'flowchart'): DropZone {
  if (targetKind === 'folder' && dragKind === 'flowchart') return 'into';
  const rect = event.currentTarget.getBoundingClientRect();
  if (rect.height === 0) return targetKind === 'folder' ? 'into' : 'before';
  const ratio = (event.clientY - rect.top) / rect.height;
  if (targetKind === 'flowchart') return ratio < 0.5 ? 'before' : 'after';
  return ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'into';
}

/** Builds the folder tree from the real KnowledgeEntry hierarchy. Every persisted folder is rendered, at whatever
 * depth and however many flowcharts it holds (including none) — the sidebar mirrors the database, like a real
 * filesystem, so a folder stays visible across a refresh or a restart because it exists, not because of what it
 * currently contains. */
export function buildFolderTree(entries: KnowledgeEntry[], flowcharts: Flowchart[], notes: Note[] = [], sort: FilesSort = 'manual'): { folders: FolderNode[]; unfiled: Flowchart[]; unfiledConcepts: KnowledgeEntry[] } {
  const byParent = new Map<number | null, KnowledgeEntry[]>();
  for (const entry of entries) {
    if (entry.entry_type !== 'folder') continue;
    byParent.set(entry.parent_id, [...(byParent.get(entry.parent_id) ?? []), entry]);
  }
  const recent = sort === 'recent';
  const sortEntries = (list: KnowledgeEntry[]) => list.slice().sort((a, b) => (recent ? time(b.created_at) - time(a.created_at) : 0) || a.sort_order - b.sort_order || a.id - b.id);
  const ordered = (list: Flowchart[]) => list.slice().sort((a, b) => (recent ? time(b.created_at) - time(a.created_at) : 0) || a.sort_order - b.sort_order || a.id - b.id);

  const build = (parentId: number | null): FolderNode[] =>
    sortEntries(byParent.get(parentId) ?? []).map((entry) => {
      const children = build(entry.id);
      const charts = ordered(flowcharts.filter((item) => item.folder_id === entry.id));
      const concepts = sortEntries(entries.filter((item) => item.parent_id === entry.id && item.entry_type === 'concept'));
      const descendants = new Set<number>([entry.id]);
      const collect = (items: FolderNode[]) => items.forEach((item) => { descendants.add(item.entry.id); collect(item.children); });
      collect(children);
      const ownNotes = notes.filter((note) => note.folder_id === entry.id)
        .sort((a, b) => (recent ? time(b.created_at) - time(a.created_at) : 0) || a.sort_order - b.sort_order || a.id - b.id);
      return { entry, children, flowcharts: charts, concepts, notes: ownNotes,
        conceptCount: new Set(entries.filter((item) => descendants.has(item.parent_id ?? -1) && item.concept_id !== null).map((item) => item.concept_id)).size,
        flowchartCount: charts.length + children.reduce((count, child) => count + child.flowchartCount, 0),
        newFlowcharts: charts.filter((item) => item.is_new).length + children.reduce((count, child) => count + child.newFlowcharts, 0),
        newConcepts: concepts.filter((item) => item.is_new).length + children.reduce((count, child) => count + child.newConcepts, 0),
        newNote: ownNotes.some((note) => note.is_new) || children.some((child) => child.newNote),
        latest: Math.max(time(entry.created_at), ...charts.map((item) => time(item.created_at)), ...concepts.map((item) => time(item.created_at)),
          ...ownNotes.map((note) => time(note.created_at)), ...children.map((child) => child.latest)),
      };
    });
  const arrange = (nodes: FolderNode[]): FolderNode[] => (recent ? nodes.slice().sort((a, b) => b.latest - a.latest || a.entry.sort_order - b.entry.sort_order) : nodes)
    .map((node) => ({ ...node, children: arrange(node.children) }));

  const knownFolders = new Set(entries.filter((entry) => entry.entry_type === 'folder').map((entry) => entry.id));
  return {
    folders: arrange(build(null)),
    unfiled: ordered(flowcharts.filter((item) => item.folder_id === null || !knownFolders.has(item.folder_id))),
    unfiledConcepts: sortEntries(entries.filter((entry) => entry.entry_type === 'concept' && (entry.parent_id === null || !knownFolders.has(entry.parent_id)))),
  };
}

function localDay(value: string): Date {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  return new Date(year, month - 1, day);
}

const pad = (value: number) => String(value).padStart(2, '0');
/** The day a journal note belongs to: a daily note's own day, a general note's day it was started. */
function journalDay(note: Note): Date {
  if (note.journal_date) return localDay(note.journal_date);
  const started = new Date(note.created_at);
  return Number.isNaN(started.getTime()) ? new Date() : started;
}

/** A day's date as month/day/year, like a daily note's own name. */
export const dayLabel = (day: Date) => `${day.getMonth() + 1}/${day.getDate()}/${day.getFullYear()}`;

export type JournalDay = { key: string; label: string; notes: Note[] };

/** Journal notes by the exact date they belong to, newest first: each date, then every note of that day under it. */
export function journalDays(notes: Note[]): JournalDay[] {
  const sorted = notes.slice().sort((a, b) => journalDay(b).getTime() - journalDay(a).getTime() || b.created_at.localeCompare(a.created_at));
  const days: JournalDay[] = [];
  for (const note of sorted) {
    const day = journalDay(note);
    const key = `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
    let current = days.at(-1);
    if (current?.key !== key) {
      current = { key, label: dayLabel(day), notes: [] };
      days.push(current);
    }
    current.notes.push(note);
  }
  return days;
}

/** Which of the sidebar's two file systems is shown: the journal, or the files (folders, flowcharts, concepts). */
export type SidebarView = 'journal' | 'files';
export const SIDEBAR_VIEW_KEY = 'semanticStudy.sidebarView';

/** The folder's own id plus every ancestor above it, nearest first. Used to auto-expand a path to a target folder. */
function ancestorFolderIds(entries: KnowledgeEntry[], folderId: number | null): number[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const ids: number[] = [];
  let current = folderId;
  while (current !== null) {
    ids.push(current);
    current = byId.get(current)?.parent_id ?? null;
  }
  return ids;
}

/** Navigation only: projects (folders), their flowcharts, and the concept registry. It is never a graph. */
export function FlowNavigator({
  entries,
  flowcharts,
  concepts,
  currentFlowchartId,
  currentFolderId,
  creationRequest,
  onRequestCreation,
  onOpenFlowchart,
  onSelectConcept,
  onEntryCreated,
  onFlowchartCreated,
  onAddStep,
  onMoveItem,
  moveDisabled = false,
  onRenameItem,
  onTrashItem,
  onTrashConcept,
  onMoveTo,
  revealFolderId,
  revealRequestId,
  allowCreationRoot = false,
  recallLevels,
  onToggleRecall,
  notes = [],
  filesNotes = [],
  onSortNote,
  currentNoteId = null,
  onOpenNote,
  onCreateNote,
  header,
  hidden = false,
  onPullAway,
  hasMoreNotes = false,
  onLoadMoreNotes,
  onOpenToday,
}: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<{ x: number; y: number; target: MenuTarget; creationOnly?: boolean } | null>(null);
  const [dialog, setDialog] = useState<{ mode: 'rename' | 'move'; item: SidebarItem } | null>(null);
  const [trashError, setTrashError] = useState<string | null>(null);
  const trashInFlight = useRef(false);
  const treeRef = useRef<HTMLDivElement>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [savedWidth, setSavedWidth] = useState<number | null>(() => {
    try { const value = Number(localStorage.getItem('semanticStudy.sidebarWidth')); return Number.isFinite(value) && value >= 180 && value <= 420 ? value : null; }
    catch { return null; }
  });
  const maxWidth = Math.min(420, Math.max(180, viewportWidth - 320));
  const width = viewportWidth < 500 ? 190 : Math.min(maxWidth, Math.max(180, savedWidth ?? (viewportWidth <= 820 ? 190 : 236)));
  const resizeCleanup = useRef<(() => void) | null>(null);
  const typeahead = useRef({ text: '', time: 0 });
  // The dragged item is kept in a ref as well: dragover/drop handlers must see it immediately, before a re-render.
  const dragRef = useRef<DragItem | null>(null);
  const [drag, setDrag] = useState<DragItem | null>(null);
  const [hint, setHint] = useState<DropHint | null>(null);
  const expandTimer = useRef<{ key: string; id: number } | null>(null);
  const canDrag = Boolean(onMoveItem) && !moveDisabled;

  const [filesSort, setFilesSort] = useState<FilesSort>(() => {
    try { return localStorage.getItem(FILES_SORT_KEY) === 'recent' ? 'recent' : 'manual'; } catch { return 'manual'; }
  });
  function chooseSort(next: FilesSort) {
    setFilesSort(next);
    try { localStorage.setItem(FILES_SORT_KEY, next); } catch { /* not remembered */ }
  }
  const tree = useMemo(() => buildFolderTree(entries, flowcharts, filesNotes, filesSort), [entries, flowcharts, filesNotes, filesSort]);
  // Notes Files couldn't sort into a folder yet: listed under the Inbox.
  const unsortedNotes = useMemo(() => {
    const folders = new Set(entries.filter((entry) => entry.entry_type === 'folder').map((entry) => entry.id));
    return filesNotes.filter((note) => note.folder_id === null || !folders.has(note.folder_id))
      .sort((a, b) => time(b.created_at) - time(a.created_at) || a.id - b.id);
  }, [entries, filesNotes]);
  const notesByFolder = useMemo(() => {
    const folders = new Set(entries.filter((entry) => entry.entry_type === 'folder').map((entry) => entry.id));
    const grouped = new Map<number | null, Note[]>();
    const recentFirst = filesSort === 'recent';
    for (const note of notes.slice().sort((a, b) => (recentFirst ? time(b.created_at) - time(a.created_at) : 0) || a.sort_order - b.sort_order || a.id - b.id)) {
      const key = note.folder_id !== null && folders.has(note.folder_id) ? note.folder_id : null;
      grouped.set(key, [...(grouped.get(key) ?? []), note]);
    }
    return grouped;
  }, [entries, notes, filesSort]);
  // The Journal lists every note by its date, filed into a folder or not.
  const unfiledNotes = useMemo(() => [...notesByFolder.values()].flat(), [notesByFolder]);
  const journalMode = Boolean(onOpenToday);
  const days = useMemo(() => journalDays(unfiledNotes), [unfiledNotes]);
  const [view, setView] = useState<SidebarView>(() => {
    try { return localStorage.getItem(SIDEBAR_VIEW_KEY) === 'files' ? 'files' : 'journal'; } catch { return 'journal'; }
  });
  const showing: SidebarView = journalMode ? view : 'files';
  // When the end of the Journal list scrolls into view, the next page loads by itself.
  const moreNotes = useRef<HTMLButtonElement>(null);
  const loadMore = useRef(onLoadMoreNotes);
  loadMore.current = onLoadMoreNotes;
  useEffect(() => {
    const target = moreNotes.current;
    if (!target || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((seen) => { if (seen.some((item) => item.isIntersecting)) loadMore.current?.(); }, { root: treeRef.current, rootMargin: '200px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMoreNotes, days.length, showing]);
  function chooseView(next: SidebarView) {
    setView(next);
    try { localStorage.setItem(SIDEBAR_VIEW_KEY, next); } catch { /* the choice just isn't remembered */ }
  }
  // Opening something shows the file system it lives in: a journal note in the journal, anything filed in the files.
  const shownItem = useRef<{ note: number | null; flowchart: number | null }>({ note: null, flowchart: null });
  useEffect(() => {
    if (!journalMode) return;
    const last = shownItem.current;
    if (currentNoteId !== null && currentNoteId !== last.note) {
      const note = notes.find((item) => item.id === currentNoteId) ?? filesNotes.find((item) => item.id === currentNoteId);
      if (!note) return; // not listed yet: try again once it is
      // A note is in the Journal and maybe in Files too: opened from Files, Files stays; otherwise the Journal shows.
      const inFiles = filesNotes.some((item) => item.id === currentNoteId);
      setView((current) => (current === 'files' && inFiles ? 'files' : 'journal'));
    } else if (currentNoteId === null && currentFlowchartId !== null && currentFlowchartId !== last.flowchart) {
      setView('files');
    }
    shownItem.current = { note: currentNoteId, flowchart: currentFlowchartId };
  }, [journalMode, currentNoteId, currentFlowchartId, notes, filesNotes]);
  const toggle = (key: string) =>
    setClosed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // A folder/flowchart creation request may be triggered from outside the sidebar (nav header button), or target a
  // folder that's currently collapsed. Reveal the navigator and open a path down to the target so the inline
  // form triggered by it is actually visible, without touching anything the graph/canvas cares about.
  useEffect(() => {
    if (!creationRequest) return;
    setCollapsed(false);
    setView('files');
    const ids = ancestorFolderIds(entries, creationRequest.parentId);
    if (ids.length === 0) return;
    setClosed((current) => {
      const next = new Set(current);
      ids.forEach((id) => next.delete(`folder-${id}`));
      return next;
    });
  }, [creationRequest, entries]);

  useEffect(() => () => window.clearTimeout(expandTimer.current?.id), []);
  useEffect(() => {
    const resize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => { window.removeEventListener('resize', resize); resizeCleanup.current?.(); };
  }, []);
  useEffect(() => {
    if (revealFolderId === undefined) return;
    setCollapsed(false);
    const ids = ancestorFolderIds(entries, revealFolderId);
    setClosed((current) => new Set([...current].filter((key) => !ids.some((id) => key === `folder-${id}`))));
    setFocusedKey(`folder-${revealFolderId}`);
    const frame = requestAnimationFrame(() => {
      const element = treeRef.current?.querySelector<HTMLElement>(`[data-tree-key="folder-${revealFolderId}"]`);
      element?.focus(); element?.scrollIntoView?.({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [revealFolderId, revealRequestId, entries]);

  function resizeSidebar(next: number) {
    const value = Math.round(Math.max(180, Math.min(maxWidth, next)));
    setSavedWidth(value);
    try { localStorage.setItem('semanticStudy.sidebarWidth', String(value)); } catch { /* Storage is optional. */ }
  }

  function focusItem(element: HTMLElement | undefined | null) {
    if (!element) return;
    setFocusedKey(element.dataset.treeKey ?? null);
    element.focus();
  }

  function treeKey(event: KeyboardEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest('input,select,textarea,[role="dialog"],[role="menu"]')) return;
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-tree-key]');
    if (!target) return;
    const items = Array.from(treeRef.current?.querySelectorAll<HTMLElement>('[data-tree-key]') ?? []);
    const index = items.indexOf(target);
    const primary = target.querySelector<HTMLButtonElement>(':scope > .flow-nav-entry > .flow-nav-row');
    const expanded = target.getAttribute('aria-expanded');
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') focusItem(items[Math.max(0, Math.min(items.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]);
    else if (event.key === 'Home' || event.key === 'End') focusItem(event.key === 'Home' ? items[0] : items.at(-1));
    else if (event.key === 'ArrowRight') { if (expanded === 'false') primary?.click(); else if (expanded === 'true' && items[index + 1] && target.contains(items[index + 1])) focusItem(items[index + 1]); }
    else if (event.key === 'ArrowLeft') { if (expanded === 'true') primary?.click(); else focusItem(target.parentElement?.closest<HTMLElement>('[data-tree-key]')); }
    else if (event.key === 'Enter' || event.key === ' ') primary?.click();
    else if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
      const kind = target.dataset.itemKind;
      if (kind !== 'folder' && kind !== 'flowchart' && kind !== 'concept' && kind !== 'note') return;
      if (kind === 'concept' && !target.dataset.conceptId) return;
      const rect = target.getBoundingClientRect();
      setMenu({ x: rect.left + 10, y: rect.top + 24, target: { kind, id: Number(kind === 'concept' ? target.dataset.conceptId : target.dataset.itemId), name: target.dataset.label ?? '', ...(kind === 'concept' ? { entryId: Number(target.dataset.itemId) } : {}) } });
    } else if (event.key === 'F2' && onRenameItem) {
      const kind = target.dataset.itemKind;
      if (kind !== 'folder' && kind !== 'flowchart' && kind !== 'concept' && kind !== 'note') return;
      if (kind === 'concept' && !target.dataset.conceptId) return;
      setDialog({ mode: 'rename', item: { kind, id: Number(kind === 'concept' ? target.dataset.conceptId : target.dataset.itemId), name: target.dataset.label ?? '' } });
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = Date.now();
      typeahead.current = { text: (now - typeahead.current.time < 600 ? typeahead.current.text : '') + event.key.toLowerCase(), time: now };
      focusItem([...items.slice(index + 1), ...items.slice(0, index + 1)].find((item) => item.dataset.label?.toLowerCase().startsWith(typeahead.current.text)));
    } else return;
    event.preventDefault(); event.stopPropagation();
  }

  const inboxFolder = tree.folders.find((node) => node.entry.name === 'Inbox') ?? null;
  const otherFolders = tree.folders.filter((node) => node !== inboxFolder);
  const looseCount = tree.unfiled.length + tree.unfiledConcepts.length + unsortedNotes.length;
  const inboxEmpty = !looseCount && (!inboxFolder || (!inboxFolder.flowcharts.length && !inboxFolder.concepts.length && !inboxFolder.children.length));
  const hasInbox = Boolean(inboxFolder) || looseCount > 0;
  // The first row shown: the top of the Inbox list, else the first folder.
  const firstFileKey = inboxFolder?.flowcharts[0] ? `flowchart-${inboxFolder.flowcharts[0].id}`
      : inboxFolder?.children[0] ? `folder-${inboxFolder.children[0].entry.id}`
        : inboxFolder?.concepts[0] ? `concept-${inboxFolder.concepts[0].id}`
          : tree.unfiled[0] ? `flowchart-${tree.unfiled[0].id}`
            : tree.unfiledConcepts[0] ? `concept-${tree.unfiledConcepts[0].id}`
              : otherFolders[0] ? `folder-${otherFolders[0].entry.id}` : null;
  const firstKey = showing === 'journal' ? (days[0] ? `note-${days[0].notes[0].id}` : null) : firstFileKey;
  useEffect(() => {
    if (focusedKey && !treeRef.current?.querySelector(`[data-tree-key="${focusedKey}"]`)) setFocusedKey(firstKey);
  }, [closed, entries, flowcharts, focusedKey, firstKey]);
  const itemProps = (kind: 'folder' | 'flowchart' | 'concept' | 'note', id: number, name: string, depth: number) => ({
    role: 'treeitem', 'aria-level': depth + 1, 'aria-labelledby': `flow-name-${kind}-${id}`,
    'data-tree-key': `${kind}-${id}`, 'data-item-kind': kind, 'data-item-id': id, 'data-label': name,
    tabIndex: (focusedKey ?? firstKey) === `${kind}-${id}` ? 0 : -1,
    onFocus: (event: FocusEvent<HTMLDivElement>) => { if (event.target.closest('[data-tree-key]') === event.currentTarget) setFocusedKey(`${kind}-${id}`); },
  });

  if (collapsed) {
    return (
      <button type="button" className="flow-nav-toggle" onClick={() => setCollapsed(false)} title="Show navigator" aria-label="Show navigator">
        <PanelLeftOpen size={16} />
      </button>
    );
  }

  function openMenu(event: ReactMouseEvent, target: MenuTarget) {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, target });
  }

  async function trashItem(item: SidebarItem) {
    if (trashInFlight.current || (item.kind === 'concept' ? !onTrashConcept : !onTrashItem)) return;
    trashInFlight.current = true;
    setTrashError(null);
    try { if (item.kind === 'concept') await onTrashConcept!(item.id); else await onTrashItem!(item); }
    catch (err) { setTrashError(err instanceof Error ? err.message : 'Could not move to Trash'); }
    finally { trashInFlight.current = false; }
  }

  function menuItems(target: MenuTarget, fromPlus = false): ContextMenuItem[] {
    const actions = target.kind === 'root' ? [] : [
      ...(onRenameItem ? [{ label: 'Rename', onSelect: () => setDialog({ mode: 'rename', item: target }) }] : []),
      // A note moved by hand stays where it's put, until "Sort automatically" hands it back to filing by its concepts.
      ...(onMoveTo ? [{ label: 'Move to…', onSelect: () => setDialog({ mode: 'move', item: target }) }] : []),
      ...(target.kind === 'note' && onSortNote && filesNotes.some((note) => note.id === target.id && note.filed_by_hand) ? [{ label: 'Sort automatically', onSelect: () => onSortNote(target.id) }] : []),
      ...((target.kind === 'concept' ? onTrashConcept : onTrashItem) ? [{ label: 'Move to Trash', onSelect: () => void trashItem(target) }] : []),
    ];
    if (target.kind === 'concept' || target.kind === 'note') return actions;
    if (target.kind === 'flowchart') {
      const inRecall = Boolean(recallLevels?.has(target.id));
      const recallItem = onToggleRecall ? [{ label: inRecall ? 'Remove from recall' : 'Add to recall', onSelect: () => onToggleRecall(target.id, !inRecall) }] : [];
      return [{ label: 'Add step', onSelect: () => onAddStep(target.id) }, ...recallItem, ...actions];
    }
    const parentId = target.kind === 'folder' ? target.id : null;
    return [
      { label: 'New folder', onSelect: () => onRequestCreation({ kind: 'folder', parentId }) },
      { label: 'New flowchart', onSelect: () => onRequestCreation({ kind: 'flowchart', parentId }) },
      // A note is a general note of the journal (Alt+N, from anywhere); folders hold concepts and flowcharts.
      ...(onCreateNote && (parentId === null || fromPlus) ? [{ label: 'New note', onSelect: () => onCreateNote(null), ...(journalMode ? { shortcut: NEW_NOTE_SHORTCUT } : {}) }] : []),
      ...actions,
    ];
  }

  // --- drag and drop: native HTML5, so a plain click never starts a drag and a drag never fires a click ----------

  const cancelAutoExpand = () => {
    window.clearTimeout(expandTimer.current?.id);
    expandTimer.current = null;
  };

  const endDrag = () => {
    cancelAutoExpand();
    dragRef.current = null;
    setDrag(null);
    setHint(null);
  };

  const showHint = (next: DropHint | null) =>
    setHint((current) =>
      current && next && sameTarget(current.target, next.target) && current.zone === next.zone && current.state === next.state ? current : next,
    );

  function startDrag(event: ReactDragEvent<HTMLElement>, item: DragItem, name: string) {
    if (!canDrag) {
      event.preventDefault();
      return;
    }
    event.stopPropagation();
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', name);
    dragRef.current = item;
    setDrag(item);
    setMenu(null);
  }

  function resolve(event: ReactDragEvent<HTMLElement>, target: DropTarget) {
    const item = dragRef.current;
    if (!item) return null;
    const zone = target.kind === 'root' ? 'into' : dropZone(event, item.kind, target.kind);
    return { zone, resolution: resolveDrop(item, target, zone, entries, flowcharts) };
  }

  function dragOver(event: ReactDragEvent<HTMLElement>, target: DropTarget) {
    const resolved = resolve(event, target);
    if (!resolved) return; // not one of our rows being dragged (e.g. a file from the desktop)
    event.stopPropagation();
    const { zone, resolution } = resolved;
    if (resolution.valid) {
      event.preventDefault(); // only a valid target accepts the drop; otherwise the browser shows "not allowed"
      event.dataTransfer.dropEffect = 'move';
    }
    showHint({ target, zone: resolution.valid ? resolution.zone : zone, state: resolution.valid ? 'valid' : resolution.reason });

    const key = target.kind === 'folder' ? `folder-${target.id}` : null;
    if (key && closed.has(key) && resolution.valid) {
      if (expandTimer.current?.key !== key) {
        cancelAutoExpand();
        const id = window.setTimeout(() => {
          expandTimer.current = null;
          setClosed((current) => {
            const next = new Set(current);
            next.delete(key);
            return next;
          });
        }, AUTO_EXPAND_MS);
        expandTimer.current = { key, id };
      }
    } else if (expandTimer.current) {
      cancelAutoExpand();
    }
  }

  function dragLeave(event: ReactDragEvent<HTMLElement>, target: DropTarget) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    if (target.kind === 'folder' && expandTimer.current?.key === `folder-${target.id}`) cancelAutoExpand();
    setHint((current) => (current && sameTarget(current.target, target) ? null : current));
  }

  function drop(event: ReactDragEvent<HTMLElement>, target: DropTarget) {
    const resolved = resolve(event, target);
    if (!resolved) return;
    event.preventDefault();
    event.stopPropagation();
    endDrag();
    if (!resolved.resolution.valid || !onMoveItem) return;
    const { move } = resolved.resolution;
    const destination = move.kind === 'flowchart' ? move.folderId : move.parentId;
    if (destination !== null) {
      // Show where the item landed.
      setClosed((current) => {
        if (!current.has(`folder-${destination}`)) return current;
        const next = new Set(current);
        next.delete(`folder-${destination}`);
        return next;
      });
    }
    onMoveItem(move);
  }

  const dropProps = (target: DropTarget) => ({
    onDragOver: (event: ReactDragEvent<HTMLElement>) => dragOver(event, target),
    onDragLeave: (event: ReactDragEvent<HTMLElement>) => dragLeave(event, target),
    onDrop: (event: ReactDragEvent<HTMLElement>) => drop(event, target),
  });

  const dragClasses = (target: DropTarget) => {
    const dragging = drag && target.kind !== 'root' && drag.kind === target.kind && drag.id === target.id ? ' flow-nav-dragging' : '';
    if (!hint || !sameTarget(hint.target, target) || hint.state === 'noop') return dragging;
    return `${dragging} ${hint.state === 'invalid' ? 'flow-nav-drop-invalid' : `flow-nav-drop-${hint.zone}`}`;
  };

  const flowchartRow = (flowchart: Flowchart, depth: number) => (
    <div key={flowchart.id} {...itemProps('flowchart', flowchart.id, flowchart.name, depth)} aria-selected={flowchart.id === currentFlowchartId}>
    <div className="flow-nav-entry">
    <button
      key={flowchart.id}
      type="button"
      tabIndex={-1}
      className={`flow-nav-row flow-nav-file${flowchart.id === currentFlowchartId ? ' flow-nav-active' : ''}${dragClasses({ kind: 'flowchart', id: flowchart.id })}${recallLevels?.has(flowchart.id) ? ` flow-nav-recall flow-nav-recall-${(recallLevels.get(flowchart.id) ?? 'empty').toLowerCase()}` : ''}`}
      title={recallLevels?.has(flowchart.id) ? recallHint(recallLevels.get(flowchart.id) ?? null) : undefined}
      style={{ paddingLeft: 12 + depth * 14 }}
      onClick={() => onOpenFlowchart(flowchart.id)}
      onContextMenu={(event) => openMenu(event, { kind: 'flowchart', id: flowchart.id, name: flowchart.name })}
      draggable={canDrag}
      onDragStart={(event) => startDrag(event, { kind: 'flowchart', id: flowchart.id }, flowchart.name)}
      onDragEnd={endDrag}
      {...dropProps({ kind: 'flowchart', id: flowchart.id })}
    >
      <Workflow size={14} aria-hidden="true" className={flowchart.is_new ? 'flow-nav-icon-new' : undefined} />
      <span className="flow-nav-name" id={`flow-name-flowchart-${flowchart.id}`}>{flowchart.name}</span>
      {flowchart.is_new && <span className="sr-only"> (new)</span>}
      {recallLevels?.has(flowchart.id) && <span className="flow-nav-recall-label">{recallHint(recallLevels.get(flowchart.id) ?? null)}</span>}
    </button>
    </div>
    </div>
  );

  const noteRow = (note: Note, depth: number) => (
    <div key={`note-${note.id}`} {...itemProps('note', note.id, note.name, depth)} aria-selected={note.id === currentNoteId} onDragOver={(event) => event.stopPropagation()} onDrop={(event) => { event.preventDefault(); event.stopPropagation(); }}>
      <div className="flow-nav-entry">
        <button
          type="button"
          tabIndex={-1}
          className={`flow-nav-row flow-nav-file flow-nav-note${note.id === currentNoteId ? ' flow-nav-active' : ''}${note.is_new ? ' flow-nav-note-new' : ''}`}
          style={{ paddingLeft: 12 + depth * 14 }}
          onClick={() => onOpenNote?.(note.id)}
          onContextMenu={(event) => openMenu(event, { kind: 'note', id: note.id, name: note.name })}
        >
          {note.journal_date ? <CalendarDays size={14} className={note.is_new ? 'flow-nav-icon-new' : undefined} /> : <NotebookText size={14} className={note.is_new ? 'flow-nav-icon-new' : undefined} />}
          <span className="flow-nav-name" id={`flow-name-note-${note.id}`}>{note.name}</span>
          {note.is_new && <span className="sr-only"> (new)</span>}
          {(note.send_count ?? 0) > 0 && <span className="flow-nav-new-count" title={`${note.send_count} ${note.send_count === 1 ? 'line' : 'lines'} waiting to be sent`}>{note.send_count}</span>}
        </button>
      </div>
    </div>
  );

  const conceptRow = (entry: KnowledgeEntry, depth: number) => (
    <div key={entry.id} {...itemProps('concept', entry.id, entry.name, depth)} data-concept-id={entry.concept_id ?? undefined} onDragOver={(event) => event.stopPropagation()} onDrop={(event) => { event.preventDefault(); event.stopPropagation(); }}>
      <div className="flow-nav-entry">
        <button type="button" tabIndex={-1} className="flow-nav-row flow-nav-file flow-nav-concept" style={{ paddingLeft: 12 + depth * 14 }} onClick={() => entry.concept_id !== null && onSelectConcept(entry.concept_id)} onContextMenu={(event) => {
          event.preventDefault(); event.stopPropagation();
          if (entry.concept_id !== null) openMenu(event, { kind: 'concept', id: entry.concept_id, entryId: entry.id, name: entry.name });
        }}><BookOpen size={14} className={entry.is_new ? 'flow-nav-icon-new' : undefined} /><span id={`flow-name-concept-${entry.id}`} className="flow-nav-name">{entry.name}</span>{entry.is_new && <span className="sr-only"> (new)</span>}</button>
      </div>
    </div>
  );

  /** A date, as a plain heading, and that day's notes under it. */
  const dayGroup = (day: JournalDay) => (
    <div key={day.key} role="group" aria-label={day.label} className="flow-nav-day-group">
      <div className="flow-nav-day" aria-hidden="true">{day.label}</div>
      {day.notes.map((note) => noteRow(note, 0))}
    </div>
  );

  const folderRow = (node: FolderNode, depth: number) => {
    const key = `folder-${node.entry.id}`;
    const isClosed = closed.has(key);
    return (
      <div key={key} {...itemProps('folder', node.entry.id, node.entry.name, depth)} aria-expanded={!isClosed} aria-description={`${node.flowchartCount} flowcharts and ${node.conceptCount} concepts including subfolders${node.newFlowcharts + node.newConcepts ? `, ${node.newFlowcharts + node.newConcepts} new` : ''}`}>
        <div className="flow-nav-entry">
        <button
          type="button"
          tabIndex={-1}
          className={`flow-nav-row flow-nav-folder${dragClasses({ kind: 'folder', id: node.entry.id })}`}
          style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => toggle(key)}
          onContextMenu={(event) => openMenu(event, { kind: 'folder', id: node.entry.id, name: node.entry.name })}
          draggable={canDrag}
          onDragStart={(event) => startDrag(event, { kind: 'folder', id: node.entry.id }, node.entry.name)}
          onDragEnd={endDrag}
          {...dropProps({ kind: 'folder', id: node.entry.id })}
        >
          {isClosed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          <Folder size={14} />
          <span className="flow-nav-name" id={`flow-name-folder-${node.entry.id}`}>{node.entry.name}</span>
          <span className="flow-nav-counts" aria-hidden="true" title={`${node.flowchartCount} flowcharts / ${node.conceptCount} concepts, including subfolders${node.newFlowcharts + node.newConcepts ? ` (${node.newFlowcharts + node.newConcepts} new)` : ''}`}>
            {node.flowchartCount}/{node.conceptCount}
            {node.newFlowcharts + node.newConcepts > 0 && <span className="flow-nav-new-count">{node.newFlowcharts + node.newConcepts}</span>}
          </span>
        </button>
        </div>
        {creationRequest?.kind === 'folder' && creationRequest.parentId === node.entry.id && (
          <div style={{ paddingLeft: 8 + (depth + 1) * 14 }}>
            <InlineCreatePanel title="New folder" onCancel={() => onRequestCreation(null)}>
              <NewFolderForm
                parentId={node.entry.id}
                parentName={node.entry.name}
                allowRoot={allowCreationRoot}
                onCreated={(entry) => {
                  onRequestCreation(null);
                  onEntryCreated(entry);
                }}
              />
            </InlineCreatePanel>
          </div>
        )}
        {creationRequest?.kind === 'flowchart' && creationRequest.parentId === node.entry.id && (
          <div style={{ paddingLeft: 8 + (depth + 1) * 14 }}>
            <InlineCreatePanel title="New flowchart" onCancel={() => onRequestCreation(null)}>
              <NewFlowchartForm
                folderId={node.entry.id}
                folderName={node.entry.name}
                allowRoot={allowCreationRoot}
                onCreated={(flowchart) => {
                  onRequestCreation(null);
                  onFlowchartCreated(flowchart);
                }}
              />
            </InlineCreatePanel>
          </div>
        )}
        {!isClosed && (
          <div role="group">
            {node.flowcharts.map((flowchart) => flowchartRow(flowchart, depth + 1))}
            {node.children.map((child) => folderRow(child, depth + 1))}
            {node.concepts.map((entry) => conceptRow(entry, depth + 1))}
            {node.notes.map((note) => noteRow(note, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <nav className={`flow-nav${hidden ? ' flow-nav-hidden' : ''}`} style={{ width }} aria-hidden={hidden || undefined} aria-label="Projects and flowcharts" data-testid="flow-navigator">
      <div className="flow-nav-header">
        <span className="flow-nav-header-main">{header}</span>
        <span className="flow-nav-header-actions">
          <button
            type="button"
            onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); setMenu({ x: rect.left, y: rect.bottom, creationOnly: true, target: currentFolderId === null ? { kind: 'root' } : { kind: 'folder', id: currentFolderId, name: entries.find((entry) => entry.id === currentFolderId)?.name ?? 'Folder' } }); }}
            aria-haspopup="menu"
            aria-expanded={Boolean(menu?.creationOnly)}
            title={journalMode ? `New item · ${NEW_NOTE_SHORTCUT} makes a new note` : 'New item'}
            aria-label="New item"
          >
            <Plus size={15} />
          </button>
          <button type="button" onClick={() => setCollapsed(true)} title="Hide navigator" aria-label="Hide navigator">
            <PanelLeftClose size={15} />
          </button>
        </span>
      </div>
      {journalMode && (
        <div className="flow-nav-views" role="tablist" aria-label="Sidebar view">
          <button type="button" role="tab" aria-selected={showing === 'journal'} className={showing === 'journal' ? 'flow-nav-view-active' : undefined} onClick={() => chooseView('journal')}>
            <CalendarDays size={13} aria-hidden="true" />Journal
          </button>
          <button type="button" role="tab" aria-selected={showing === 'files'} className={showing === 'files' ? 'flow-nav-view-active' : undefined} onClick={() => chooseView('files')}>
            <Folder size={13} aria-hidden="true" />Files
          </button>
        </div>
      )}
      <div
        ref={treeRef}
        role="tree"
        aria-label={showing === 'journal' ? 'Journal' : 'Folders, flowcharts, and concepts'}
        onKeyDown={treeKey}
        className={`flow-nav-scroll${drag ? ' flow-nav-drag-active' : ''}`}
        data-testid="flow-nav-scroll"
        onContextMenu={showing === 'files' ? (event) => openMenu(event, { kind: 'root' }) : undefined}
        {...dropProps({ kind: 'root' })}
      >
        {showing === 'journal' ? (
          <>
            {days.length === 0 && <p className="flow-nav-empty">No notes yet. {NEW_NOTE_SHORTCUT} starts one.</p>}
            {days.map(dayGroup)}
            {hasMoreNotes && <button type="button" ref={moreNotes} className="flow-nav-more" onClick={onLoadMoreNotes}>Older notes</button>}
          </>
        ) : (<>
        <div className="flow-nav-sort" role="group" aria-label="Order folders">
          <button type="button" aria-pressed={filesSort === 'recent'} onClick={() => chooseSort('recent')} title="Folders with the newest additions first">Recent</button>
          <button type="button" aria-pressed={filesSort === 'manual'} onClick={() => chooseSort('manual')} title="Folders in the order you arranged them">Manual</button>
        </div>
        {creationRequest?.kind === 'folder' && creationRequest.parentId === null && (
          <InlineCreatePanel title="New folder" onCancel={() => onRequestCreation(null)}>
            <NewFolderForm
              parentId={null}
              parentName={null}
              onCreated={(entry) => {
                onRequestCreation(null);
                onEntryCreated(entry);
              }}
            />
          </InlineCreatePanel>
        )}
        {creationRequest?.kind === 'flowchart' && creationRequest.parentId === null && (
          <InlineCreatePanel title="New flowchart" onCancel={() => onRequestCreation(null)}>
            <NewFlowchartForm
              folderId={null}
              folderName={null}
              onCreated={(flowchart) => {
                onRequestCreation(null);
                onFlowchartCreated(flowchart);
              }}
            />
          </InlineCreatePanel>
        )}
        {/* The Inbox is a plain heading, not a folder: under it, everything not sorted into a folder yet. */}
        {hasInbox && (
          <div className="flow-nav-inbox" role="group" aria-label="Inbox">
            <div className="flow-nav-inbox-head" aria-hidden="true">Inbox</div>
            {inboxFolder?.flowcharts.map((flowchart) => flowchartRow(flowchart, 0))}
            {inboxFolder?.children.map((child) => folderRow(child, 0))}
            {inboxFolder?.concepts.map((entry) => conceptRow(entry, 0))}
            {tree.unfiled.map((flowchart) => flowchartRow(flowchart, 0))}
            {unsortedNotes.map((note) => noteRow(note, 0))}
            {tree.unfiledConcepts.map((entry) => conceptRow(entry, 0))}
            {inboxEmpty && <p className="flow-nav-empty">Nothing to sort.</p>}
          </div>
        )}
        {hasInbox && otherFolders.length > 0 && <div className="flow-nav-divider" role="separator" />}
        {otherFolders.length === 0 && !hasInbox && <p className="flow-nav-empty">No flowcharts yet.</p>}
        {otherFolders.map((node) => folderRow(node, 0))}

        </>)}
        {drag && (
          <div className={`flow-nav-root-drop${dragClasses({ kind: 'root' })}`} data-testid="flow-nav-root-drop">
            <CornerLeftUp size={13} />
            <span>Top level</span>
          </div>
        )}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.creationOnly ? menuItems(menu.target, true).slice(0, onCreateNote ? 3 : 2) : menuItems(menu.target)} onClose={() => setMenu(null)} />}
      {trashError && <p role="alert" className="flow-error">{trashError}</p>}
      {dialog && <ItemDialog {...dialog} entries={entries} onClose={() => setDialog(null)} onRename={(name) => onRenameItem!(dialog.item, name)} onMove={(folderId, entryId) => dialog.item.kind === 'concept' ? onMoveTo!(dialog.item, folderId, entryId) : onMoveTo!(dialog.item, folderId)} />}
      {viewportWidth >= 500 && <div className="flow-nav-resize" role="separator" aria-label="Resize sidebar" aria-orientation="vertical" aria-valuemin={180} aria-valuemax={maxWidth} aria-valuenow={width} tabIndex={0} onKeyDown={(event) => {
        if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventDefault(); resizeSidebar(event.key === 'Home' ? 180 : event.key === 'End' ? maxWidth : width + (event.key === 'ArrowRight' ? 16 : -16)); }
      }} onPointerDown={(event) => {
        event.preventDefault(); resizeCleanup.current?.();
        const start = event.clientX, initial = width;
        const move = (next: PointerEvent) => {
          const pulled = initial + next.clientX - start;
          // Pulled most of the way shut, the sidebar goes away instead of getting narrower.
          if (onPullAway && pulled < 120) { stop(); onPullAway(); return; }
          resizeSidebar(pulled);
        };
        const stop = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); window.removeEventListener('pointercancel', stop); resizeCleanup.current = null; };
        resizeCleanup.current = stop;
        window.addEventListener('pointermove', move); window.addEventListener('pointerup', stop); window.addEventListener('pointercancel', stop);
      }} />}
    </nav>
  );
}
