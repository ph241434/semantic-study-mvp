import { AlignCenter, AlignLeft, AlignRight, ArrowLeft, Brain, Plus, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

import { api } from '../api/client';
import { ConceptCard, EdgeInspector, NodeInspector, type EdgePatch, type NodePatch } from '../flowchart/FlowInspector';
import { dayLabel, FlowNavigator, type CreationRequest } from '../flowchart/FlowNavigator';
import type { RecallNodeState } from '../flowchart/flowAdapter';
import { FlowchartCanvas } from '../flowchart/FlowchartCanvas';
import { RecallReviewList } from '../flowchart/RecallReviewList';
import { needLevel } from '../flowchart/recallNeed';
import { applyFlowchartMove, applyFolderMove, type SidebarMove } from '../flowchart/sidebarDnd';
import { createViewStateStore, type FlowchartViewState, type FlowchartViewStateStore } from '../flowchart/viewStateStore';
import type { Concept, FlowEdgeType, FlowNode, Flowchart, FlowchartDetail, KnowledgeEntry, Note, NoteBlock, NoteDetail, PromoteRequest, ConceptRecallItem, RecallReviewItem, Relationship } from '../types';
import { emitWorkspaceChange, registerHistoryContext, subscribeWorkspaceChanges } from '../workspace/history';
import { useRecallAttributes } from '../workspace/attributeSetting';
import { useRecallEnabled } from '../workspace/recallSetting';
import { NotebookBar } from '../workspace/VaultSwitcher';
import { useLineFormat, type Align } from '../notes/lineFormat';
import { isNewNoteShortcut, isSidebarShortcut, SIDEBAR_SHORTCUT } from '../workspace/shortcuts';
import { OriginLine } from '../notes/OriginLine';
import { NoteEditor } from '../notes/NoteEditor';
import type { NewConcept } from '../notes/newConcept';
import { stepLine } from '../notes/outline';
import { ConceptHover } from '../concepts/ConceptHover';
import { ConceptPage } from '../concepts/ConceptPage';
import { ConceptDashboard } from '../concepts/ConceptDashboard';
import { ConceptRecall } from '../concepts/ConceptRecall';
import { FlowchartBox } from '../concepts/FlowchartBox';

type Props = {
  entries: KnowledgeEntry[];
  /** Kept by the app so a flowchart's pan / zoom / positions survive leaving and returning to this screen. */
  viewStates?: FlowchartViewStateStore;
  /** Optimistically merges a folder created from the sidebar into the app-wide entries list. */
  onEntryCreated?: (entry: KnowledgeEntry) => void;
  /** Replaces the given entries (matched by id) in the app-wide entries list — used when folders are moved. */
  onEntriesChanged?: (entries: KnowledgeEntry[]) => void;
  workspaceTools?: ReactNode;
  /** Open today's daily note when the workspace starts (the app does; tests of the canvas don't). */
  startInJournal?: boolean;
  searchTarget?: { flowchartId?: number; nodeId?: number; folderId?: number; noteId?: number; conceptId?: number; requestId: number };
};

type Selection = { kind: 'node'; id: number } | { kind: 'edge'; id: number } | null;

/** A memory recall test of one flowchart. setup: choose which steps to hide; testing: reveal and answer; done: summary. */
type Recall = { flowchartId: number; phase: 'setup' | 'testing' | 'done'; states: Map<number, RecallNodeState> };

/** How many Journal notes load at a time. */
export const NOTES_PAGE = 60;

/** The notes in a, then those in b it doesn't already have (by id). */
const SIDEBAR_HIDDEN_KEY = 'semanticStudy.sidebarHidden';

function mergeNotes(a: Note[], b: Note[]): Note[] {
  const seen = new Set(a.map((item) => item.id));
  return [...a, ...b.filter((item) => !seen.has(item.id))];
}

/** A journal note's preset name: its date and the time it was started, on the 24-hour clock ("11/4/2026 19:36"). */
export const timedName = (when: Date) => `${dayLabel(when)} ${clockTime(when.getHours(), when.getMinutes())}`;
const clockTime = (hour: number, minute: number) => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

/** The flowchart to show first: the requested one, else the oldest top-level (not a "detail") flowchart. */
export function pickInitialFlowchart(flowcharts: Flowchart[], requestedId: number | null): Flowchart | null {
  if (!flowcharts.length) return null;
  return (
    flowcharts.find((item) => item.id === requestedId) ??
    flowcharts.filter((item) => item.used_by_count === 0).sort((a, b) => a.id - b.id)[0] ??
    flowcharts[0]
  );
}

/**
 * Hierarchical flowchart workspace. Every flowchart is its own directed graph; opening a step's detailed flowchart
 * pushes onto `path` (the breadcrumb) and Back pops it. A parent is restored from `viewStates`, not laid out again.
 * The default screen is deliberately quiet: navigator, breadcrumb, canvas and two buttons. Everything else appears
 * only when something is selected.
 */
export function FlowchartPage({
  entries,
  viewStates: externalViewStates,
  onEntryCreated,
  onEntriesChanged,
  workspaceTools,
  searchTarget,
  startInJournal = false,
}: Props) {
  const ownViewStates = useRef(createViewStateStore());
  const viewStates = externalViewStates ?? ownViewStates.current;

  const [flowcharts, setFlowcharts] = useState<Flowchart[]>([]);
  // Bumped each time the open note saves, so a flowchart drawn in it follows the text.
  const [noteSaves, setNoteSaves] = useState(0);
  const [concepts, setConcepts] = useState<Concept[]>([]);
  const [relationships, setRelationships] = useState<Relationship[]>([]);
  const [listLoaded, setListLoaded] = useState(false);
  const [path, setPath] = useState<number[]>([]);
  const [detail, setDetail] = useState<FlowchartDetail | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [conceptId, setConceptId] = useState<number | null>(null);
  const [creationRequest, setCreationRequest] = useState<CreationRequest | null>(null);
  /** The one node currently in inline label-edit mode on the canvas, if any — set right after "Add step". */
  const [editingNodeId, setEditingNodeId] = useState<number | null>(null);
  const [layoutRevision, setLayoutRevision] = useState(0);
  const [restoreRequest, setRestoreRequest] = useState<{ id: number; view?: FlowchartViewState }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** True while a sidebar move is being saved; a second drag has to wait for the first to settle. */
  const [moving, setMoving] = useState(false);
  const moveInFlight = useRef(false);
  const selections = useRef(new Map<number, Selection>());
  const recallEnabled = useRecallEnabled();
  const [recall, setRecall] = useState<Recall | null>(null);
  const [recallMenuOpen, setRecallMenuOpen] = useState(false);
  // Nothing moves out of the way by itself. Ctrl+B hides the sidebar and brings it back (remembered on this computer);
  // the top bar can be pulled up, and comes back when the mouse goes to the top edge of the window.
  const [sidebarHidden, setSidebarHidden] = useState(() => { try { return localStorage.getItem(SIDEBAR_HIDDEN_KEY) === 'true'; } catch { return false; } });
  const showSidebar = useCallback((show: boolean) => {
    setSidebarHidden(!show);
    try { localStorage.setItem(SIDEBAR_HIDDEN_KEY, String(!show)); } catch { /* Storage is optional. */ }
  }, []);
  const [topBarHidden, setTopBarHidden] = useState(false);
  const lineFormatTarget = useLineFormat();
  // After the top bar goes away, the edge only brings it back once the mouse has been away from the edge first
  // (otherwise pulling it up to the top of the window would bring it straight back).
  const edgeArmed = useRef(true);
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (!isSidebarShortcut(event) || (event.target as HTMLElement | null)?.closest?.('[role="dialog"]')) return;
      event.preventDefault();
      if (event.repeat) return;
      showSidebar(sidebarHidden);
      if (!sidebarHidden) emitWorkspaceChange({ changes: { entries: false, flowcharts: false, diagram_ids: [] }, notice: `Sidebar hidden · ${SIDEBAR_SHORTCUT} brings it back` });
    }
    function move(event: MouseEvent) {
      if (event.clientY > 40) edgeArmed.current = true;
      else if (event.clientY <= 10 && edgeArmed.current) setTopBarHidden(false);
    }
    window.addEventListener('keydown', key);
    window.addEventListener('mousemove', move);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('mousemove', move); };
  }, [sidebarHidden, showSidebar]);
  /** Pulling the top bar up (from anywhere that isn't a control) hides it. */
  function pullTopBar(event: ReactPointerEvent<HTMLElement>) {
    if ((event.target as HTMLElement).closest('button,input,select,textarea,a,[role="menu"]')) return;
    const start = event.clientY;
    const move = (next: PointerEvent) => {
      if (start - next.clientY > 18) { edgeArmed.current = false; setTopBarHidden(true); stop(); }
    };
    const stop = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  }
  const [reviewListOpen, setReviewListOpen] = useState(false);
  const [reviewItems, setReviewItems] = useState<RecallReviewItem[]>([]);
  /** The concepts recall can ask about, the ones due first. */
  const [recallConcepts, setRecallConcepts] = useState<ConceptRecallItem[]>([]);
  const recallNames = useRecallAttributes();
  /** Concepts being tested, one after another, in place of what was open (which is still there afterwards). */
  const [conceptTest, setConceptTest] = useState<{ ids: number[]; dueOnly: boolean } | null>(null);
  const [dashboardOpen, setDashboardOpen] = useState(false);
  /** A concept test or the dashboard is showing, over whatever is open. A test started from the dashboard returns to it. */
  const overPage = conceptTest !== null || dashboardOpen;

  const currentId = path.length ? path[path.length - 1] : null;
  const live = useRef({ currentId, selection, detail, flowcharts });
  live.current = { currentId, selection, detail, flowcharts };

  useEffect(() => registerHistoryContext(() => ({ flowchartId: live.current.currentId, selection: live.current.selection, view: live.current.currentId !== null ? viewStates.get(live.current.currentId) : undefined })), [viewStates]);

  // --- outline notes: a note opens in place of the canvas; opening any flowchart closes it --------------------------

  const [notes, setNotes] = useState<Note[]>([]);
  const [openNoteId, setOpenNoteId] = useState<number | null>(null);
  const [noteDetail, setNoteDetail] = useState<NoteDetail | null>(null);
  /** Bumped when the open note changed outside the editor (undo / redo), so the editor starts again from the saved note. */
  const [noteRevision, setNoteRevision] = useState(0);
  const [newNoteId, setNewNoteId] = useState<number | null>(null);
  /** Counts loads of the open note; the editor restarts from each freshly loaded copy (keyed on this). */
  const [noteLoad, setNoteLoad] = useState(0);
  /** A bullet to reveal in the open note, and a step to centre in the open flowchart, e.g. from concept backlinks. */
  const [noteHighlight, setNoteHighlight] = useState<{ blockId: string; requestId: number } | undefined>();
  const [stepFocus, setStepFocus] = useState<{ nodeId: number; requestId: number } | undefined>();
  const liveNote = useRef(openNoteId);
  liveNote.current = openNoteId;
  /** A concept's own page, open in place of the canvas (never together with a note). */
  const [openConceptId, setOpenConceptId] = useState<number | null>(null);
  const [conceptLoad, setConceptLoad] = useState(0);
  /** Pages as fetched or saved here, each with the version it is. */
  const [conceptPages, setConceptPages] = useState<ReadonlyMap<number, { blocks: NoteBlock[]; version?: string | null }>>(() => new Map());
  useEffect(() => {
    if (openConceptId === null || conceptPages.has(openConceptId)) return undefined;
    const listed = concepts.find((item) => item.id === openConceptId);
    if (!listed || listed.blocks !== null) return undefined; // already has its page (or isn't loaded yet)
    let active = true;
    api.concept(openConceptId)
      .then((fresh) => { if (active) setConceptPages((pages) => new Map(pages).set(fresh.id, { blocks: fresh.blocks ?? [], version: fresh.version })); })
      .catch((err) => { if (active) setError(err instanceof Error ? err.message : 'Could not open the concept'); });
    return () => { active = false; };
  }, [openConceptId, concepts, conceptPages]);
  const [conceptHighlight, setConceptHighlight] = useState<{ blockId: string; requestId: number } | undefined>();
  const liveConcept = useRef(openConceptId);
  liveConcept.current = openConceptId;

  // The Journal loads a page of notes at a time, newest first; scrolling to the end of the list loads the next.
  const [notesMore, setNotesMore] = useState(false);
  const notesLoaded = useRef(0);
  const loadingNotes = useRef(false);
  useEffect(() => {
    let active = true;
    api.notes({ offset: 0, limit: NOTES_PAGE }).then((list) => {
      if (!active) return;
      setNotes((current) => mergeNotes(list, current));
      notesLoaded.current = list.length;
      setNotesMore(list.length === NOTES_PAGE);
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  function loadMoreNotes() {
    if (!notesMore || loadingNotes.current) return;
    loadingNotes.current = true;
    api.notes({ offset: notesLoaded.current, limit: NOTES_PAGE }).then((list) => {
      setNotes((current) => mergeNotes(current, list));
      notesLoaded.current += list.length;
      setNotesMore(list.length === NOTES_PAGE);
    }).catch(() => undefined).finally(() => { loadingNotes.current = false; });
  }

  useEffect(() => {
    if (openNoteId === null) { setNoteDetail(null); return undefined; }
    let active = true;
    api.note(openNoteId)
      .then((next) => {
        if (!active) return;
        setNoteDetail(next);
        setNoteLoad((count) => count + 1);
        setError(null);
        // An older note opened from search or a link joins the list even if its page isn't loaded yet.
        const { blocks: _blocks, ...listed } = next;
        setNotes((current) => (current.some((item) => item.id === next.id) ? current : [...current, listed]));
      })
      .catch((err) => { if (active) { setOpenNoteId(null); setError(err instanceof Error ? err.message : 'Could not open the note'); } });
    return () => { active = false; };
  }, [openNoteId, noteRevision]);

  useEffect(() => subscribeWorkspaceChanges((change) => {
    if (!change.changes.notes && !change.changes.entries) return;
    // Refresh as much of the Journal as is loaded; a note open from further back is checked on its own.
    void api.notes({ offset: 0, limit: Math.max(NOTES_PAGE, notesLoaded.current) }).then(async (list) => {
      const open = liveNote.current;
      const extra = open !== null && !list.some((item) => item.id === open) ? await api.note(open).then(({ blocks: _blocks, ...listed }) => listed).catch(() => null) : null;
      setNotes(extra ? [...list, extra] : list);
      notesLoaded.current = list.length;
      if (open === null) return;
      if (!list.some((item) => item.id === open) && !extra) { setOpenNoteId(null); return; }
      if (change.changes.notes && change.replay) setNoteRevision((revision) => revision + 1);
      else setNoteDetail((current) => { const listed = list.find((item) => item.id === current?.id); return current && listed ? { ...current, ...listed } : current; });
    }).catch(() => undefined);
  }), []);

  function openNote(noteId: number) {
    setOpenConceptId(null);
    setOpenNoteId(noteId);
    setSelection(null);
    setConceptId(null);
    setRecall(null);
    setConceptTest(null);
    setDashboardOpen(false);
    setEditingNodeId(null);
  }

  function openConcept(conceptId: number, blockId?: string) {
    setOpenNoteId(null);
    setOpenConceptId(conceptId);
    // Always fetched as it is now: lines may have been added to it (from the Journal, or in another tab) since last time.
    setConceptPages((pages) => { const rest = new Map(pages); rest.delete(conceptId); return rest; });
    setConceptLoad((count) => count + 1);
    setConceptHighlight(blockId ? { blockId, requestId: Date.now() } : undefined);
    setSelection(null);
    setConceptId(null);
    setRecall(null);
    setConceptTest(null);
    setDashboardOpen(false);
    setEditingNodeId(null);
  }

  // Del moves whatever you're looking at to Trash: the selected step or arrow, else the open note, concept page or
  // flowchart. Ctrl+Z (anywhere outside a text field) brings it back.
  const removeShown = useRef<() => void>(() => undefined);
  removeShown.current = () => {
    if (overPage) return; // what's open is behind it
    if (selection?.kind === 'node') { void deleteNode(selection.id).catch((err) => setError(err.message)); return; }
    if (selection?.kind === 'edge') { void deleteEdge(selection.id).catch((err) => setError(err.message)); return; }
    if (writtenOn && openNoteId === null && openConceptId === null) {
      // Built from its text, so it goes when its text does.
      emitWorkspaceChange({ changes: { entries: false, flowcharts: false, diagram_ids: [] }, notice: `This flowchart is written in “${writtenOn.name}”. Delete its lines there to remove it.` });
      return;
    }
    const shown = openNoteId !== null ? { name: noteDetail?.name ?? 'Note', trash: () => api.trashNote(openNoteId) }
      : openConceptId !== null ? { name: concepts.find((item) => item.id === openConceptId)?.name ?? 'Concept', trash: () => api.trashConcept(openConceptId) }
        : currentId !== null ? { name: detail?.flowchart.name ?? 'Flowchart', trash: () => api.deleteFlowchart(currentId) } : null;
    if (!shown) return;
    void shown.trash()
      .then(() => emitWorkspaceChange({ changes: { entries: false, flowcharts: false, diagram_ids: [] }, notice: `Moved “${shown.name}” to Trash · Ctrl+Z to undo` }))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not move it to Trash'));
  };
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.key !== 'Delete' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('input,textarea,select,[contenteditable="true"],[role="dialog"],[role="menu"]')) return;
      event.preventDefault();
      removeShown.current();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  // Alt+N, from anywhere but a dialog: a new general note in the journal, its title ready to type over.
  const newNote = useRef<() => void>(() => undefined);
  newNote.current = () => void createNote(null);
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (!isNewNoteShortcut(event)) return;
      if ((event.target as HTMLElement | null)?.closest?.('[role="dialog"]')) return;
      event.preventDefault();
      newNote.current();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  // Opening something marks it as seen: its green dot and its folders' +n go.
  useEffect(() => {
    if (openNoteId !== null && notes.some((item) => item.id === openNoteId && item.is_new)) {
      setNotes((current) => current.map((item) => (item.id === openNoteId ? { ...item, is_new: false } : item)));
      void api.seen('note', openNoteId).catch(() => undefined);
    }
  }, [openNoteId, notes]);
  useEffect(() => {
    if (openConceptId === null) return;
    const files = entries.filter((entry) => entry.concept_id === openConceptId && entry.is_new);
    if (!files.length) return;
    onEntriesChanged?.(files.map((entry) => ({ ...entry, is_new: false })));
    void api.seen('concept', openConceptId).catch(() => undefined);
  }, [openConceptId, entries]);
  useEffect(() => {
    if (currentId === null || openNoteId !== null || openConceptId !== null) return;
    if (!flowcharts.some((item) => item.id === currentId && item.is_new)) return;
    setFlowcharts((current) => current.map((item) => (item.id === currentId ? { ...item, is_new: false } : item)));
    void api.seen('flowchart', currentId).catch(() => undefined);
  }, [currentId, openNoteId, openConceptId, flowcharts]);

  /** Citing [[a new name]] in a note or concept page creates the concept (with whatever details were given). */
  async function createConcept(details: NewConcept): Promise<Concept> {
    const created = await api.createWorkspaceConcept(details);
    setConcepts((current) => [...current.filter((item) => item.id !== created.id), { ...created, blocks: null }].sort((a, b) => a.name.localeCompare(b.name)));
    if (details.blocks.length) api.relationships().then(setRelationships).catch(() => undefined);
    return created;
  }

  /** Saving a concept page also changes its description and relationships, so both lists are refreshed. */
  async function saveConceptPage(conceptId: number, blocks: NoteBlock[], group?: number, base?: string) {
    const saved = await (base ? api.updateConceptPage(conceptId, blocks, group, base) : api.updateConceptPage(conceptId, blocks, group));
    setConcepts((current) => current.map((item) => (item.id === saved.id ? { ...saved, blocks: null } : item)));
    // (Only while its page is loaded: one being opened again waits for its own fetch.)
    setConceptPages((pages) => (pages.has(saved.id) || liveConcept.current !== saved.id ? new Map(pages).set(saved.id, { blocks: saved.blocks ?? blocks, version: saved.version }) : pages));
    api.relationships().then(setRelationships).catch(() => undefined);
    // A /flowchart block builds its flowchart as the page saves: pick up new ones (and their ids) for the drawings.
    api.flowcharts().then(setFlowcharts).catch(() => undefined);
    return saved;
  }

  // Undo / redo of a concept edit: show the page as saved now (or close it if the concept went to Trash).
  useEffect(() => subscribeWorkspaceChanges((change) => {
    const open = liveConcept.current;
    if (!change.changes.concepts || !change.replay || open === null) return;
    void api.concept(open)
      .then((fresh) => { setConcepts((current) => current.map((item) => (item.id === fresh.id ? { ...fresh, blocks: null } : item))); setConceptPages((pages) => new Map(pages).set(fresh.id, { blocks: fresh.blocks ?? [], version: fresh.version })); setConceptLoad((count) => count + 1); })
      .catch(() => setOpenConceptId(null));
  }), []);

  /** Today's daily note, by the browser's local date; created on first use. */
  async function openToday() {
    const now = new Date();
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    try {
      // A new daily note is named like any new note: the date and the time it was started.
      const note = await api.journalToday(day, timedName(now));
      setNotes((current) => (current.some((item) => item.id === note.id) ? current : [...current, note]));
      openNote(note.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open today's note");
    }
  }

  /** Sends a special bullet's branch into the file system, then shows the note as it is now. */
  /** Sends a ◇ or + line's branch into the file system. The editor swaps in the link left behind itself, so you keep
   * writing where you are; a notice says where it went. */
  async function promoteBullet(noteId: number, blockId: string, request: Omit<PromoteRequest, 'block_id'>) {
    const result = await api.promote(noteId, { ...request, block_id: blockId });
    setNotes((current) => current.map((item) => (item.id === result.note.id ? { ...item, send_count: result.note.send_count, first_line: result.note.first_line, updated_at: result.note.updated_at } : item)));
    const folder = entries.find((entry) => entry.id === result.folder_id)?.name;
    const said = result.kind === 'concept_addition' ? `Added to “${result.item_name}”` : `Sent “${result.item_name}”${folder ? ` to ${folder}` : ''}`;
    emitWorkspaceChange({ changes: { entries: false, flowcharts: false, diagram_ids: [] }, notice: `${result.notice ? `${result.notice}. ` : ''}${said} · Ctrl+Z to undo` });
    return result.note;
  }

  const itemNames = useMemo(() => ({
    notes: new Map(notes.map((item) => [item.id, item.name])),
    flowcharts: new Map(flowcharts.map((item) => [item.id, item.name])),
  }), [notes, flowcharts]);

  async function createNote(folderId: number | null) {
    // A general note is named by when it was started, so several on one day stay apart; its title opens selected.
    const now = new Date();
    const name = folderId === null ? timedName(now) : 'Untitled note';
    try {
      const note = await api.createNote({ name, folder_id: folderId });
      setNotes((current) => [...current, note]);
      setNewNoteId(note.id);
      openNote(note.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the note');
    }
  }

  useEffect(() => {
    if (searchTarget?.noteId) openNote(searchTarget.noteId);
    if (searchTarget?.conceptId) openConcept(searchTarget.conceptId);
  }, [searchTarget]);

  useEffect(() => {
    if (!searchTarget?.flowchartId) return;
    setOpenNoteId(null);
    setOpenConceptId(null);
    setPath([searchTarget.flowchartId]);
    setSelection(searchTarget.nodeId ? { kind: 'node', id: searchTarget.nodeId } : null);
    setConceptId(null);
  }, [searchTarget]);

  useEffect(() => {
    let active = true;
    let revision = 0;
    const unsubscribe = subscribeWorkspaceChanges((change) => {
      // A notice alone changes nothing here, and must not cancel a refresh already under way.
      const { entries: entriesChanged, flowcharts: chartsChanged, concepts: conceptsChanged, notes: notesChanged, diagram_ids: diagrams } = change.changes;
      if (!change.replay && !entriesChanged && !chartsChanged && !conceptsChanged && !notesChanged && !diagrams.length) return;
      const run = ++revision;
      void (async () => {
        const current = live.current;
        const cached = current.currentId !== null ? viewStates.get(current.currentId) : undefined;
        if (change.changes.concepts) {
          const [nextConcepts, nextRelationships] = await Promise.all([api.concepts({ pages: false }), api.relationships()]);
          if (!active || run !== revision) return;
          setConcepts(nextConcepts); setRelationships(nextRelationships);
          // A concept page closes when its concept went to Trash.
          if (liveConcept.current !== null && !nextConcepts.some((item) => item.id === liveConcept.current)) setOpenConceptId(null);
        }
        const list = change.changes.flowcharts ? await api.flowcharts() : current.flowcharts;
        if (!active || run !== revision) return;
        if (change.changes.flowcharts) setFlowcharts(list);
        const context = change.changes.diagram_ids.length ? change.context : undefined;
        let target = context?.flowchartId ?? current.currentId;
        if (target !== null && !list.some((item) => item.id === target)) target = pickInitialFlowchart(list, null)?.id ?? null;
        if (target === null) { setDetail(null); setPath([]); setSelection(null); return; }
        const diagramChanged = change.changes.diagram_ids.includes(target);
        if (diagramChanged || target !== current.currentId) {
          const next = await api.flowchart(target);
          if (!active || run !== revision || live.current.currentId !== current.currentId) return;
          const selected = context ? context.selection : live.current.selection;
          setSelection(selected && (selected.kind === 'node' ? next.nodes.some((node) => node.id === selected.id) : next.edges.some((edge) => edge.id === selected.id)) ? selected : null);
          const view = context?.flowchartId === target ? context.view : !change.replay && target === current.currentId ? cached : undefined;
          if (view) viewStates.save(target, view);
          else viewStates.clear(target);
          setDetail(next);
          setRestoreRequest({ id: Date.now(), view });
        } else if (change.changes.flowcharts) {
          const chart = list.find((item) => item.id === target);
          if (chart) setDetail((value) => value ? { ...value, flowchart: chart } : value);
        }
        if (target !== current.currentId) setPath([target]);
        setError(null);
      })().catch((err) => { if (active && run === revision) setError(err instanceof Error ? err.message : 'Could not refresh the workspace'); });
    });
    return () => { active = false; unsubscribe(); };
  }, [viewStates]);

  const loadFlowcharts = useCallback(async () => {
    try {
      const list = await api.flowcharts();
      setFlowcharts(list);
      return list;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load flowcharts');
      return [];
    } finally {
      setListLoaded(true);
    }
  }, []);

  useEffect(() => {
    let active = true;
    void loadFlowcharts().then((list) => {
      if (!active) return;
      const requested = Number(new URLSearchParams(window.location.search).get('flowchart')) || null;
      const first = pickInitialFlowchart(list, requested);
      if (first) setPath((current) => (current.length ? current : [first.id]));
      // Journal first: start on today's note unless a link or search result asked for something else.
      if (startInJournal && requested === null && !searchTarget) void openToday();
    });
    api.concepts({ pages: false }).then((list) => active && setConcepts(list)).catch(() => undefined);
    api.relationships().then((list) => active && setRelationships(list)).catch(() => undefined);
    return () => {
      active = false;
    };
  }, [loadFlowcharts]);

  const loadDetail = useCallback(async (flowchartId: number) => {
    setLoading(true);
    try {
      const next = await api.flowchart(flowchartId);
      setDetail(next);
      setError(null);
      return next;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the flowchart');
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (currentId === null) return undefined;
    let active = true;
    setLoading(true);
    api
      .flowchart(currentId)
      .then((next) => {
        if (!active) return;
        setDetail(next);
        setError(null);
      })
      .catch((err) => active && setError(err instanceof Error ? err.message : 'Could not load the flowchart'))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [currentId]);

  /** The flowcharts in the recall list (only ones the user added), ranked. Drives the menu, badge and sidebar tint. */
  const loadReviewItems = useCallback(() => {
    api.recallReviewList().then(setReviewItems).catch(() => undefined);
    api.recallConcepts().then(setRecallConcepts).catch(() => undefined);
  }, []);

  // Recall is optional: while it is off nothing is fetched or logged, and a running test ends.
  useEffect(() => {
    if (!recallEnabled) { setRecall(null); setRecallMenuOpen(false); setReviewListOpen(false); setReviewItems([]); setRecallConcepts([]); setConceptTest(null); setDashboardOpen(false); return; }
    loadReviewItems();
  }, [recallEnabled, recallNames, currentId, loadReviewItems]);

  useEffect(() => { setConceptTest(null); setDashboardOpen(false); }, [currentId, openNoteId, openConceptId]);

  /** The due concepts offered at once: after days away, a short list to finish rather than all of them. */
  const dueConcepts = useMemo(() => recallConcepts.filter((item) => item.due > 0), [recallConcepts]);

  function testConcepts(ids: number[], dueOnly: boolean) {
    setRecallMenuOpen(false);
    setRecall(null);
    setSelection(null);
    setConceptId(null);
    setEditingNodeId(null);
    setConceptTest({ ids, dueOnly });
  }

  function openDashboard() {
    setRecallMenuOpen(false);
    setRecall(null);
    setSelection(null);
    setConceptId(null);
    setEditingNodeId(null);
    setConceptTest(null);
    setDashboardOpen(true);
  }

  useEffect(() => {
    if (recall && recall.flowchartId !== currentId) setRecall(null);
  }, [recall, currentId]);

  const recommendations = useMemo(
    () => reviewItems.filter((item) => item.due).sort((a, b) => (a.last_seen_at ?? '').localeCompare(b.last_seen_at ?? '') || a.flowchart_id - b.flowchart_id),
    [reviewItems],
  );
  const recallLevels = useMemo(
    () => (recallEnabled ? new Map(reviewItems.map((item) => [item.flowchart_id, item.total_steps ? needLevel(item.need) : null])) : undefined),
    [recallEnabled, reviewItems],
  );

  async function setInRecall(flowchartId: number, add: boolean) {
    try {
      if (add) await api.addToRecall(flowchartId);
      else await api.removeFromRecall(flowchartId);
      loadReviewItems();
    } catch (err) {
      setError(err instanceof Error ? err.message : add ? 'Could not add the flowchart to recall' : 'Could not remove the flowchart from recall');
      throw err;
    }
  }

  const names = useMemo(() => new Map(flowcharts.map((item) => [item.id, item.name])), [flowcharts]);
  const nodesById = useMemo(() => new Map((detail?.nodes ?? []).map((node) => [node.id, node])), [detail]);
  const selectedNode = selection?.kind === 'node' ? nodesById.get(selection.id) ?? null : null;
  const selectedEdge = selection?.kind === 'edge' ? detail?.edges.find((edge) => edge.id === selection.id) ?? null : null;
  const conceptCard = conceptId !== null ? concepts.find((item) => item.id === conceptId) ?? null : null;

  // --- navigation: every flowchart is a clean, independent graph view -------------------------------------------------

  const navigateTo = (nextPath: number[]) => {
    setOpenNoteId(null);
    setOpenConceptId(null);
    setConceptTest(null);
    setDashboardOpen(false);
    if (currentId !== null) selections.current.set(currentId, selection);
    const target = nextPath.length ? nextPath[nextPath.length - 1] : null;
    setSelection(target !== null ? selections.current.get(target) ?? null : null);
    setConceptId(null);
    setPath(nextPath);
  };
  const openFlowchart = (flowchartId: number) => navigateTo([flowchartId]);
  // A flowchart written on a concept page or in a note: drawn from its lines there, so it's only changed there.
  const writtenOn: { name: string; open: () => void } | null = !detail ? null
    : detail.flowchart.concept_id != null ? { name: concepts.find((item) => item.id === detail.flowchart.concept_id)?.name ?? 'its concept', open: () => openConcept(detail.flowchart.concept_id!, detail.flowchart.source_block_id ? stepLine(detail.flowchart.source_block_id) : undefined) }
      : detail.flowchart.note_id != null ? { name: notes.find((item) => item.id === detail.flowchart.note_id)?.name ?? 'its note', open: () => { openNote(detail.flowchart.note_id!); if (detail.flowchart.source_block_id) setNoteHighlight({ blockId: stepLine(detail.flowchart.source_block_id), requestId: Date.now() }); } }
        : null;
  const enterChild = (flowchartId: number) => navigateTo([...path, flowchartId]);
  const goBack = () => {
    if (path.length > 1) navigateTo(path.slice(0, -1));
  };
  const goToCrumb = (index: number) => {
    if (index < path.length - 1) navigateTo(path.slice(0, index + 1));
  };

  const refreshCurrent = async () => {
    if (currentId !== null) await loadDetail(currentId);
    await loadFlowcharts();
  };

  const patchLocalNode = (node: FlowNode) =>
    setDetail((current) => (current ? { ...current, nodes: current.nodes.map((item) => (item.id === node.id ? node : item)) } : current));

  // --- editing --------------------------------------------------------------------------------------------------------

  async function openDetail(node: FlowNode) {
    try {
      if (node.child_flowchart_id !== null) {
        if (node.child_flowchart_deleted) { setError('This detail flowchart is in Trash. Restore it to open it.'); return; }
        enterChild(node.child_flowchart_id);
        return;
      }
      const child = await api.createDetailedFlowchart(node.id);
      patchLocalNode({ ...node, child_flowchart_id: child.id, child_flowchart_name: child.name, child_flowchart_deleted: false });
      setFlowcharts((current) => [...current, { ...child, used_by_count: 1 }]);
      enterChild(child.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open the detailed flowchart');
    }
  }

  async function connect(sourceId: number, targetId: number) {
    if (!detail) return;
    const source = nodesById.get(sourceId);
    let edgeType: FlowEdgeType = 'normal';
    let label: string | null = null;
    if (source?.node_type === 'decision') {
      const used = detail.edges.filter((edge) => edge.source_node_id === sourceId).map((edge) => edge.edge_type);
      edgeType = used.includes('yes') ? 'no' : 'yes';
      label = edgeType.toUpperCase();
    }
    try {
      const edge = await api.createFlowEdge(detail.flowchart.id, {
        source_node_id: sourceId,
        target_node_id: targetId,
        edge_type: edgeType,
        label,
      });
      setDetail((current) => (current ? { ...current, edges: [...current.edges, edge] } : current));
      setSelection({ kind: 'edge', id: edge.id });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not connect the steps');
    }
  }

  async function saveNode(nodeId: number, patch: NodePatch) {
    const saved = await api.updateFlowNode(nodeId, patch);
    // A new label or type changes the graph's shape, so re-read it and let the canvas lay it out again.
    if (patch.label !== undefined && patch.label !== nodesById.get(nodeId)?.label) await refreshCurrent();
    else if (patch.node_type !== undefined && patch.node_type !== nodesById.get(nodeId)?.node_type) await refreshCurrent();
    else patchLocalNode(saved);
  }

  async function deleteNode(nodeId: number) {
    await api.deleteFlowNode(nodeId);
    setSelection(null);
    await refreshCurrent();
  }

  async function saveEdge(edgeId: number, patch: EdgePatch) {
    const saved = await api.updateFlowEdge(edgeId, patch);
    setDetail((current) =>
      current ? { ...current, edges: current.edges.map((edge) => (edge.id === saved.id ? saved : edge)) } : current,
    );
  }

  async function deleteEdge(edgeId: number) {
    await api.deleteFlowEdge(edgeId);
    setSelection(null);
    await refreshCurrent();
  }

  const saveNodePosition = (nodeId: number, position: { x: number; y: number }) => {
    const node = nodesById.get(nodeId);
    if (node) patchLocalNode({ ...node, x: position.x, y: position.y });
    void api.updateFlowNode(nodeId, { x: position.x, y: position.y }).catch(() => setError('Could not save the node position'));
  };

  async function reorganize() {
    if (currentId === null) return;
    try {
      await api.reorganizeFlowchart(currentId);
      viewStates.clear(currentId);
      await loadDetail(currentId);
      setLayoutRevision((revision) => revision + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not reorganize');
    }
  }

  // --- memory recall (optional) ----------------------------------------------------------------------------------------

  const logView = (nodeId: number) => {
    if (!recallEnabled) return;
    // Views are logged everywhere so a flowchart added later starts with its real history; only a flowchart that is
    // already in recall needs its sidebar tint refreshed.
    const tracked = currentId !== null && Boolean(recallLevels?.has(currentId));
    void api.recordViews([nodeId]).then(() => { if (tracked) loadReviewItems(); }).catch(() => undefined);
  };

  async function startRecall(flowchartId: number) {
    setRecallMenuOpen(false);
    setReviewListOpen(false);
    try {
      const plan = await api.recallPlan(flowchartId);
      if (flowchartId !== currentId || pageOpen) openFlowchart(flowchartId);
      setSelection(null);
      setConceptId(null);
      setEditingNodeId(null);
      setRecall({ flowchartId: plan.flowchart_id, phase: 'setup', states: new Map(plan.hidden_node_ids.map((id) => [id, 'hidden'])) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start the recall test');
    }
  }

  function clickRecallNode(nodeId: number) {
    if (!recall) return;
    const states = new Map(recall.states);
    if (recall.phase === 'setup') {
      if (states.has(nodeId)) states.delete(nodeId);
      else states.set(nodeId, 'hidden');
    } else if (recall.phase === 'testing' && states.get(nodeId) === 'hidden') {
      states.set(nodeId, 'pending');
      logView(nodeId);
    } else return;
    setRecall({ ...recall, states });
  }

  function answerRecall(nodeId: number, knew: boolean) {
    setRecall((current) => {
      if (!current || current.states.get(nodeId) !== 'pending') return current;
      const states = new Map(current.states).set(nodeId, knew ? 'knew' : 'missed');
      const finished = [...states.values()].every((state) => state === 'knew' || state === 'missed');
      return { ...current, states, phase: finished ? 'done' : current.phase };
    });
    void api.recordRecallResult(nodeId, knew).then(loadReviewItems).catch((err) => setError(err instanceof Error ? err.message : 'Could not save the answer'));
  }

  const recallCounts = recall
    ? [...recall.states.values()].reduce((counts, state) => ({ ...counts, [state]: counts[state] + 1 }), { hidden: 0, pending: 0, knew: 0, missed: 0 })
    : null;

  const crumbs = path.map((id) => ({
    id,
    name: names.get(id) ?? (detail?.flowchart.id === id ? detail.flowchart.name : `Flowchart ${id}`),
  }));
  const noteOpen = openNoteId !== null;
  // The concept list comes without pages; an open concept's page is fetched (and kept) when it opens.
  const listedConcept = openConceptId !== null ? concepts.find((item) => item.id === openConceptId) ?? null : null;
  const loadedPage = openConceptId !== null ? conceptPages.get(openConceptId) ?? (listedConcept?.blocks ? { blocks: listedConcept.blocks, version: listedConcept.version } : null) : null;
  const conceptPage = listedConcept && loadedPage ? { ...listedConcept, ...loadedPage } : null;
  /** A note, concept page, concept test or the dashboard is showing in place of the flowchart canvas. */
  const pageOpen = noteOpen || openConceptId !== null || overPage;
  const dueCount = recommendations.length + Math.min(dueConcepts.length, RECALL_AT_ONCE);
  const emptyWorkspace = listLoaded && flowcharts.length === 0 && currentId === null && !pageOpen;

  async function handleFlowchartCreated(flowchart: Flowchart) {
    await loadFlowcharts();
    openFlowchart(flowchart.id);
  }

  /**
   * Creates a "New step" node immediately — no form first. The canvas is the primary editor: the node appears
   * there right away, selected, and immediately editable inline (its label input is autofocused); the existing
   * NodeInspector remains available for description/type/concept once the inline rename is done. A new node
   * always changes the flowchart's shape, so `refreshCurrent()` (and the relayout it triggers by changing
   * FlowchartCanvas's structural signature) is unavoidable here — there's no way to add a node without it, and
   * that's true today for any shape-changing edit (see `saveNode` below), not something this feature introduces.
   * The node is created with no x/y, so the existing automatic-layout fallback places it, same as any other
   * auto-positioned node; no extra placement logic is needed (see the final report for why viewport-relative
   * placement was not attempted).
   */
  async function addStep(flowchartId: number) {
    try {
      const node = await api.createFlowNode(flowchartId, { label: 'New step' });
      if (flowchartId !== currentId) {
        // Not currently open: jump to it, same as left-clicking that flowchart in the sidebar already does.
        openFlowchart(flowchartId);
        void loadFlowcharts();
      } else {
        await refreshCurrent();
      }
      setSelection({ kind: 'node', id: node.id });
      setEditingNodeId(node.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the step');
    }
  }

  async function renameNode(nodeId: number, label: string) {
    try {
      await saveNode(nodeId, { label });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the step name');
    } finally {
      setEditingNodeId(null);
    }
  }

  function cancelEditNode() {
    setEditingNodeId(null);
  }

  /**
   * Persists a sidebar drag-and-drop. The sidebar shows the result at once; the backend's answer then replaces the
   * guess, or — if the request fails — the affected rows go back to exactly where they were. Only organization
   * changes (folder / parent / order), so the open flowchart, its selection and the canvas are left alone.
   */
  async function moveSidebarItem(move: SidebarMove, propagateError = false) {
    if (moveInFlight.current) { if (propagateError) throw new Error('Another move is still saving.'); return; }
    moveInFlight.current = true;
    setMoving(true);
    try {
      if (move.kind === 'flowchart') {
        const optimistic = applyFlowchartMove(flowcharts, move);
        const before = new Map(flowcharts.filter((item, index) => optimistic[index] !== item).map((item) => [item.id, item]));
        setFlowcharts(optimistic);
        try {
          const saved = new Map((await api.moveFlowchart(move.id, { folder_id: move.folderId, position: move.position })).map((item) => [item.id, item]));
          setFlowcharts((current) => current.map((item) => saved.get(item.id) ?? item));
          const moved = saved.get(move.id);
          if (moved) {
            setDetail((current) =>
              current && current.flowchart.id === moved.id
                ? { ...current, flowchart: { ...current.flowchart, folder_id: moved.folder_id, sort_order: moved.sort_order } }
                : current,
            );
          }
          setError(null);
        } catch (err) {
          setFlowcharts((current) =>
            current.map((item) => {
              const original = before.get(item.id);
              return original ? { ...item, folder_id: original.folder_id, sort_order: original.sort_order } : item;
            }),
          );
          setError(err instanceof Error ? err.message : 'Could not move the flowchart');
          if (propagateError) throw err;
        }
      } else {
        const optimistic = applyFolderMove(entries, move);
        const before = entries.filter((entry, index) => optimistic[index] !== entry);
        onEntriesChanged?.(optimistic.filter((entry, index) => entries[index] !== entry));
        try {
          onEntriesChanged?.(await api.moveKnowledgeEntry(move.id, { parent_id: move.parentId, position: move.position }));
          setError(null);
        } catch (err) {
          onEntriesChanged?.(before);
          setError(err instanceof Error ? err.message : 'Could not move the folder');
          if (propagateError) throw err;
        }
      }
    } finally {
      moveInFlight.current = false;
      setMoving(false);
    }
  }

  return (
    <div className="proto-app flow-app" data-testid="flowchart-page">
      <header className={`proto-topbar flow-topbar${topBarHidden ? ' flow-topbar-hidden' : ''}`} aria-hidden={topBarHidden || undefined} onPointerDown={pullTopBar}>
        <NotebookBar />
        {crumbs.length > 1 && !pageOpen ? <nav className="proto-breadcrumb" aria-label="Flowchart breadcrumb" data-testid="flow-breadcrumb">
          {crumbs.map((crumb, index) => (
            <span key={`${crumb.id}-${index}`} className="proto-breadcrumb-segment">
              {index > 0 && <span className="proto-breadcrumb-separator">{'›'}</span>}
              <button
                type="button"
                className={`proto-breadcrumb-item${index === crumbs.length - 1 ? ' proto-breadcrumb-item-current' : ''}`}
                onClick={() => goToCrumb(index)}
                disabled={index === crumbs.length - 1}
              >
                {crumb.name}
              </button>
            </span>
          ))}
        </nav> : <div className="flow-topbar-spacer" data-testid="flow-breadcrumb" />}
        <div className="flow-toolbar">
          {pageOpen && !overPage && (
            <div className="flow-align" role="group" aria-label="Align the line">
              {([['left', AlignLeft, 'Align left'], ['center', AlignCenter, 'Center'], ['right', AlignRight, 'Align right']] as [Align, typeof AlignLeft, string][]).map(([align, Icon, label]) => (
                <button key={align} type="button" className="flow-icon-btn" aria-label={label} title={lineFormatTarget ? label : `${label} (click into a line first)`}
                  aria-pressed={lineFormatTarget?.align === align} disabled={!lineFormatTarget}
                  onMouseDown={(event) => event.preventDefault()} onClick={() => lineFormatTarget?.apply(align)}>
                  <Icon size={16} />
                </button>
              ))}
            </div>
          )}
          {workspaceTools}
          {(loading || error) && <span className={`flow-status${error ? ' flow-status-error' : ''}`}>{error ?? 'Loading…'}</span>}
          {path.length > 1 && !pageOpen && (
            <button type="button" className="flow-tool-btn" onClick={goBack} aria-label="Back to parent flowchart" title="Back to parent flowchart">
              <ArrowLeft size={15} />
            </button>
          )}
          {recallEnabled && (
            <div className="flow-recall-anchor">
              <button type="button" className="flow-tool-btn" onClick={() => { if (!recallMenuOpen) loadReviewItems(); setRecallMenuOpen((open) => !open); }} aria-expanded={recallMenuOpen} aria-haspopup="true" title="Memory recall">
                <Brain size={15} /> Recall
                {dueCount > 0 && <span className="flow-recall-count" aria-label={`${dueCount} due for review`}>{dueCount}</span>}
              </button>
              {recallMenuOpen && (
                <RecallMenu
                  recommendations={recommendations}
                  concept={openConceptId === null || overPage ? null : { canTest: recallConcepts.some((item) => item.concept_id === openConceptId), onTest: () => testConcepts([openConceptId], false) }}
                  dueConcepts={dueConcepts}
                  onTestConcepts={(ids) => testConcepts(ids, true)}
                  choseAttributes={recallNames.length > 0}
                  canTest={Boolean(detail && detail.nodes.length) && !recall}
                  onTest={() => detail && void startRecall(detail.flowchart.id)}
                  onOpenDashboard={openDashboard}
                  onOpenReviewList={() => { setRecallMenuOpen(false); setReviewListOpen(true); }}
                  inRecall={detail && !pageOpen ? Boolean(recallLevels?.has(detail.flowchart.id)) : null}
                  onToggleRecall={(add) => { if (detail) void setInRecall(detail.flowchart.id, add).catch(() => undefined); }}
                  onOpenFlowchart={(id) => { setRecallMenuOpen(false); openFlowchart(id); }}
                  onOpenConcept={(id) => { setRecallMenuOpen(false); setSelection(null); setConceptId(id); }}
                  onClose={() => setRecallMenuOpen(false)}
                />
              )}
            </div>
          )}
          {!pageOpen && writtenOn && (
            <button type="button" className="flow-tool-btn" onClick={writtenOn.open} title="This flowchart is written as text: edit its lines there">
              Edit in {writtenOn.name}
            </button>
          )}
          {!pageOpen && <>
            {!writtenOn && (
              <button type="button" className="flow-tool-btn" onClick={() => detail && void addStep(detail.flowchart.id)} disabled={!detail || Boolean(recall)}>
                <Plus size={15} /> Add step
              </button>
            )}
            <button type="button" className="flow-tool-btn" onClick={() => void reorganize()} disabled={!detail || Boolean(recall)} title="Run the automatic layout again">
              <RefreshCw size={15} /> Reorganize
            </button>
          </>}
        </div>
      </header>

      <div className="flow-body">
        <FlowNavigator
          entries={entries}
          flowcharts={flowcharts.filter((chart) => chart.concept_id == null && chart.note_id == null)}
          concepts={concepts}
          currentFlowchartId={pageOpen ? null : currentId}
          currentFolderId={noteOpen ? noteDetail?.folder_id ?? null : openConceptId !== null ? null : detail?.flowchart.folder_id ?? null}
          notes={notes}
          currentNoteId={openNoteId}
          onOpenNote={openNote}
          onCreateNote={(folderId) => void createNote(folderId)}
          onOpenToday={() => void openToday()}
          hasMoreNotes={notesMore}
          onLoadMoreNotes={loadMoreNotes}
          hidden={sidebarHidden}
          onShow={() => showSidebar(true)}
          creationRequest={creationRequest}
          onRequestCreation={setCreationRequest}
          onOpenFlowchart={openFlowchart}
          onSelectConcept={(id) => openConcept(id)}
          onEntryCreated={(entry) => onEntryCreated?.(entry)}
          onFlowchartCreated={(flowchart) => void handleFlowchartCreated(flowchart)}
          onAddStep={(flowchartId) => void addStep(flowchartId)}
          recallLevels={recallLevels}
          onToggleRecall={recallEnabled ? (id, add) => void setInRecall(id, add).catch(() => undefined) : undefined}
          onMoveItem={(move) => void moveSidebarItem(move)}
          moveDisabled={moving}
          allowCreationRoot
          revealFolderId={searchTarget?.folderId}
          revealRequestId={searchTarget?.requestId}
          onRenameItem={async (item, name) => { if (item.kind === 'concept') await api.renameConcept(item.id, name); else if (item.kind === 'folder') await api.renameFolder(item.id, name); else if (item.kind === 'note') await api.renameNote(item.id, name); else await api.renameFlowchart(item.id, name); }}
          onTrashItem={async (item) => { if (item.kind === 'folder') await api.trashFolder(item.id); else if (item.kind === 'note') await api.trashNote(item.id); else await api.deleteFlowchart(item.id); }}
          onTrashConcept={(id) => api.trashConcept(id)}
          onMoveTo={async (item, folderId, entryId) => {
            if (item.kind === 'concept') { await api.moveConcept(item.id, { folder_id: folderId, entry_id: entryId }); return; }
            if (item.kind === 'note') { await api.moveNote(item.id, { folder_id: folderId, position: null }); return; }
            await moveSidebarItem(item.kind === 'folder' ? { kind: 'folder', id: item.id, parentId: folderId, position: null } : { kind: 'flowchart', id: item.id, folderId, position: null }, true);
          }}
        />

        <main className="flow-stage">
          {conceptTest && (
            <ConceptRecall
              conceptIds={conceptTest.ids}
              dueOnly={conceptTest.dueOnly}
              concepts={concepts}
              items={itemNames}
              onPreviewConcept={setConceptId}
              onOpenPage={(id) => openConcept(id)}
              onAnswered={loadReviewItems}
              onClose={() => { setConceptTest(null); setConceptId(null); }}
            />
          )}
          {dashboardOpen && !conceptTest && (
            <ConceptDashboard
              testCount={Math.min(dueConcepts.length, RECALL_AT_ONCE)}
              onTest={() => testConcepts(dueConcepts.slice(0, RECALL_AT_ONCE).map((item) => item.concept_id), true)}
              onPreviewConcept={setConceptId}
              onClose={() => { setDashboardOpen(false); setConceptId(null); }}
            />
          )}
          <div className="flow-page" hidden={overPage}>
          {noteOpen && (noteDetail && noteDetail.id === openNoteId ? (
            <NoteEditor
              key={`${noteDetail.id}-${noteLoad}`}
              note={noteDetail}
              concepts={concepts}
              focusTitle={newNoteId === noteDetail.id}
              highlight={noteHighlight}
              onRename={async (name) => { await api.renameNote(noteDetail.id, name); }}
              onOpenConcept={(id) => setConceptId(id)}
              createConcept={createConcept}
              onError={setError}
              header={<OriginLine kind="note" itemId={noteDetail.id} onOpen={(noteId, blockId) => { openNote(noteId); setNoteHighlight({ blockId, requestId: Date.now() }); }} />}
              onPromote={(blockId, request) => promoteBullet(noteDetail.id, blockId, request)}
              renderFlowchart={(lineId, editLine) => (
                <FlowchartBox
                  flowchartId={flowcharts.find((chart) => chart.note_id === noteDetail.id && chart.source_block_id === lineId)?.id ?? null}
                  lineId={lineId}
                  revision={`${noteSaves}-${flowcharts.length}`}
                  onEditLine={editLine}
                  onOpen={openFlowchart}
                />
              )}
              onReload={() => setNoteRevision((revision) => revision + 1)}
              onSaved={(saved) => { const line = saved?.first_line; if (line !== undefined) setNotes((current) => current.map((item) => (item.id === noteDetail.id && item.first_line !== line ? { ...item, first_line: line } : item))); setNoteSaves((count) => count + 1); api.flowcharts().then(setFlowcharts).catch(() => undefined); }}
              freeText
              entries={entries}
              items={itemNames}
              onOpenItem={(item, id) => { if (item === 'note') openNote(id); else openFlowchart(id); }}
            />
          ) : <p className="flow-status">Loading…</p>)}
          {openConceptId !== null && (conceptPage ? (
            <ConceptPage
              key={`${conceptPage.id}-${conceptLoad}`}
              concept={conceptPage}
              concepts={concepts}
              entries={entries}
              relationships={relationships}
              save={(blocks, group, base) => saveConceptPage(conceptPage.id, blocks, group, base)}
              onReload={() => openConcept(conceptPage.id)}
              createConcept={createConcept}
              onRename={async (name) => { await api.renameConcept(conceptPage.id, name); }}
              onPreviewConcept={(id) => setConceptId(id)}
              onError={setError}
              highlight={conceptHighlight}
              onOpenNote={(noteId, blockId) => { openNote(noteId); setNoteHighlight({ blockId, requestId: Date.now() }); }}
              onOpenStep={(flowchartId, nodeId) => { openFlowchart(flowchartId); setSelection({ kind: 'node', id: nodeId }); setStepFocus({ nodeId, requestId: Date.now() }); }}
              onOpenConceptPage={(id, blockId) => openConcept(id, blockId)}
              flowcharts={flowcharts.filter((chart) => chart.concept_id === conceptPage.id)}
              onOpenFlowchart={openFlowchart}
            />
          ) : <p className="flow-status">Loading…</p>)}
          </div>
          {detail && !pageOpen && (
            <FlowchartCanvas
              detail={detail}
              viewStates={viewStates}
              layoutRevision={layoutRevision}
              selectedNodeId={selection?.kind === 'node' ? selection.id : null}
              selectedEdgeId={selection?.kind === 'edge' ? selection.id : null}
              editingNodeId={editingNodeId}
              restoreRequest={restoreRequest}
              focusRequest={[
                searchTarget?.nodeId && searchTarget.flowchartId === detail.flowchart.id ? { nodeId: searchTarget.nodeId, requestId: searchTarget.requestId } : undefined,
                stepFocus && detail.nodes.some((node) => node.id === stepFocus.nodeId) ? stepFocus : undefined,
              ].filter((item) => item !== undefined).sort((a, b) => b.requestId - a.requestId)[0]}
              onSelectNode={(id) => {
                if (recall) { clickRecallNode(id); return; }
                logView(id);
                // Written on a concept page, a step is changed there: selecting one shows the concept it links.
                if (writtenOn) { setSelection(null); setConceptId(nodesById.get(id)?.concept_id ?? null); return; }
                setConceptId(null);
                setSelection({ kind: 'node', id });
              }}
              onSelectEdge={(id) => {
                if (recall || writtenOn) return;
                setConceptId(null);
                setSelection({ kind: 'edge', id });
              }}
              onClearSelection={() => {
                setSelection(null);
                setConceptId(null);
              }}
              onOpenDetail={(id) => {
                if (recall) return;
                const node = nodesById.get(id);
                if (node && node.child_flowchart_id !== null) void openDetail(node);
              }}
              onNodeMoved={saveNodePosition}
              onConnect={(source, target) => void connect(source, target)}
              onRenameNode={(nodeId, label) => void renameNode(nodeId, label)}
              onCancelEditNode={cancelEditNode}
              readOnly={Boolean(writtenOn)}
              recall={recall?.states}
              onRecallAnswer={answerRecall}
            />
          )}

          {recall && recallCounts && !pageOpen && (
            <div className="flow-recall-banner" role="status" data-testid="recall-banner">
              {recall.phase === 'setup' && <>
                <span>{recallCounts.hidden} {recallCounts.hidden === 1 ? 'step' : 'steps'} hidden. Click a step to hide or show it.</span>
                <button type="button" className="flow-btn flow-btn-primary" disabled={!recallCounts.hidden} onClick={() => setRecall({ ...recall, phase: 'testing' })}>Start test</button>
                <button type="button" className="flow-btn" onClick={() => setRecall(null)}>Cancel</button>
              </>}
              {recall.phase === 'testing' && <>
                <span>Recall each hidden step, then click it to check. {recallCounts.hidden + recallCounts.pending} left.</span>
                <button type="button" className="flow-btn" onClick={() => setRecall(null)}>End test</button>
              </>}
              {recall.phase === 'done' && <>
                <span>You knew {recallCounts.knew} of {recallCounts.knew + recallCounts.missed}.</span>
                <button type="button" className="flow-btn flow-btn-primary" onClick={() => setRecall(null)}>Done</button>
              </>}
            </div>
          )}

          {emptyWorkspace && (
            <div className="flow-empty">
              <button type="button" className="flow-btn flow-btn-primary" onClick={() => setCreationRequest({ kind: 'flowchart', parentId: null })}>
                <Plus size={15} /> Create your first flowchart
              </button>
            </div>
          )}
          {detail && !pageOpen && detail.nodes.length === 0 && !loading && (
            <div className="flow-empty">
              <button type="button" className="flow-btn flow-btn-primary" onClick={() => void addStep(detail.flowchart.id)}>
                <Plus size={15} /> Add the first step
              </button>
            </div>
          )}

          {/* Suppressed while this node is being renamed inline: the inspector's own "Step name" field only
              syncs from the node on mount, so keeping both open at once could show it a stale label. Hiding it
              during the inline edit forces a fresh mount (with the saved label) once the rename finishes. */}
          {selectedNode && editingNodeId !== selectedNode.id && !recall && (
            <NodeInspector
              key={selectedNode.id}
              node={selectedNode}
              concepts={concepts}
              relationships={relationships}
              onSave={saveNode}
              onDelete={deleteNode}
              onOpenDetail={(node) => void openDetail(node)}
              onClose={() => setSelection(null)}
              onPreviewConcept={(id) => { setSelection(null); setConceptId(id); }}
              createConcept={(name) => createConcept({ name, blocks: [] })}
            />
          )}
          {selectedEdge && !recall && (
            <EdgeInspector
              key={selectedEdge.id}
              edge={selectedEdge}
              sourceLabel={nodesById.get(selectedEdge.source_node_id)?.label ?? '?'}
              targetLabel={nodesById.get(selectedEdge.target_node_id)?.label ?? '?'}
              onSave={saveEdge}
              onDelete={deleteEdge}
              onClose={() => setSelection(null)}
            />
          )}
          {conceptCard && !selectedNode && !selectedEdge && (
            <ConceptCard
              concept={conceptCard}
              concepts={concepts}
              relationships={relationships}
              onClose={() => setConceptId(null)}
              onOpenPage={() => openConcept(conceptCard.id)}
              onOpenConceptPage={(id, blockId) => openConcept(id, blockId)}
              onOpenNote={(noteId, blockId) => { openNote(noteId); setNoteHighlight({ blockId, requestId: Date.now() }); }}
              onOpenStep={(flowchartId, nodeId) => {
                if (flowchartId !== currentId || pageOpen) openFlowchart(flowchartId);
                setConceptId(null);
                setSelection({ kind: 'node', id: nodeId });
                setStepFocus({ nodeId, requestId: Date.now() });
              }}
            />
          )}
          <ConceptHover concepts={concepts} relationships={relationships} except={conceptId} />
        </main>
      </div>
      {reviewListOpen && (
        <RecallReviewList
          onClose={() => setReviewListOpen(false)}
          onOpenFlowchart={(id) => { setReviewListOpen(false); openFlowchart(id); }}
          onOpenConcept={(id) => { setReviewListOpen(false); setSelection(null); setConceptId(id); }}
          onTest={(id) => void startRecall(id)}
          onRemove={(id) => setInRecall(id, false)}
        />
      )}
    </div>
  );
}

/** How many due concepts are offered at a time. The rest come up once these are done. */
const RECALL_AT_ONCE = 10;

/**
 * The Recall button's popover: test the open concept or flowchart, add a flowchart to (or remove it from) recall, or
 * go through what is due for review, or see how reviews have gone.
 */
function RecallMenu({ concept, dueConcepts, onTestConcepts, choseAttributes, recommendations, canTest, onTest, onOpenDashboard, onOpenReviewList, inRecall, onToggleRecall, onOpenFlowchart, onOpenConcept, onClose }: {
  /** The open concept page, and whether recall has anything to ask about it; null when none is open. */
  concept: { canTest: boolean; onTest: () => void } | null;
  dueConcepts: ConceptRecallItem[];
  onTestConcepts: (conceptIds: number[]) => void;
  /** Whether any attributes are chosen for recall in Settings. */
  choseAttributes: boolean;
  recommendations: RecallReviewItem[];
  canTest: boolean;
  onTest: () => void;
  onOpenDashboard: () => void;
  onOpenReviewList: () => void;
  /** Whether the open flowchart is in recall; null when no flowchart is open. */
  inRecall: boolean | null;
  onToggleRecall: (add: boolean) => void;
  onOpenFlowchart: (flowchartId: number) => void;
  onOpenConcept: (conceptId: number) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
    function onPointerDown(event: MouseEvent) {
      const target = event.target as Element;
      if (!target.closest?.('.flow-recall-anchor')) close.current();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); close.current(); }
    }
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const offered = dueConcepts.slice(0, RECALL_AT_ONCE);
  return (
    <div ref={ref} className="flow-recall-menu" role="dialog" aria-label="Memory recall">
      {concept && (concept.canTest
        ? <button type="button" className="flow-btn flow-btn-primary" onClick={concept.onTest}>Test this concept</button>
        : choseAttributes && <p>Nothing on this page is under an attribute recall asks about (Settings › Ask about).</p>)}
      {inRecall !== null && <button type="button" className="flow-btn flow-btn-primary" disabled={!canTest} onClick={onTest}>Test this flowchart</button>}
      {inRecall !== null && (
        <button type="button" className="flow-btn" onClick={() => onToggleRecall(!inRecall)}>
          {inRecall ? 'Remove this flowchart from recall' : 'Add this flowchart to recall'}
        </button>
      )}
      {!choseAttributes && <p>To be asked about concepts, choose attributes in Settings › Ask about.</p>}
      {offered.length > 0 && <>
        <h3>Concepts due</h3>
        <button type="button" className="flow-btn" onClick={() => onTestConcepts(offered.map((item) => item.concept_id))}>Test {offered.length === 1 ? '1 concept' : `${offered.length} concepts`}</button>
        <ul aria-label="Concepts due">
          {offered.map((item) => <li key={item.concept_id}><button type="button" className="flow-recall-flowchart" onClick={() => onTestConcepts([item.concept_id])}>{item.name}</button></li>)}
        </ul>
        {dueConcepts.length > offered.length && <p>{dueConcepts.length - offered.length} more after these.</p>}
      </>}
      {recommendations.length > 0 && <h3>Flowcharts due</h3>}
      {recommendations.length ? (
        <ul>
          {recommendations.map((item) => (
            <li key={item.flowchart_id}>
              <button type="button" className="flow-recall-flowchart" onClick={() => onOpenFlowchart(item.flowchart_id)}>{item.name}</button>
              {item.concepts.length > 0 && (
                <span className="flow-recall-concepts">
                  {item.concepts.map((concept) => <button type="button" key={concept.id} onClick={() => onOpenConcept(concept.id)}>{concept.name}</button>)}
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : !offered.length && (
        <p>Nothing is due. Concepts come back here when it's time to recall them again, and flowcharts you added to recall once you haven't looked at them in a while.</p>
      )}
      <button type="button" className="flow-btn flow-recall-review" onClick={onOpenDashboard}>Dashboard</button>
      <button type="button" className="flow-btn" onClick={onOpenReviewList}>Review list</button>
    </div>
  );
}
