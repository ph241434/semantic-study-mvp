import { CircleHelp, FileText, Folder, Network, NotebookText, Redo2, RotateCcw, Search, Settings, Trash2, Undo2, X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';

import { api } from '../api/client';
import type { TrashItem, WorkspaceSearchResult } from '../types';
import { historyStore, replayHistory } from './history';

export function WorkspaceDialog({ title, onClose, children, restoreFocus, initialFocus, className = '' }: { title: string; onClose: () => void; children: ReactNode; restoreFocus?: () => boolean; initialFocus?: RefObject<HTMLElement | null>; className?: string }) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const restore = useRef(restoreFocus);
  restore.current = restoreFocus;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const treeKey = previous?.closest<HTMLElement>('[data-tree-key]')?.dataset.treeKey;
    const focusable = () => Array.from(panel.current?.querySelectorAll<HTMLElement>('button, input, select, textarea, [tabindex="0"]') ?? []).filter((element) => element.tabIndex >= 0 && !element.hasAttribute('disabled'));
    (initialFocus?.current ?? panel.current?.querySelector<HTMLElement>('input:not([disabled]),select:not([disabled]),textarea:not([disabled])') ?? focusable()[0])?.focus({ preventScroll: true });
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); close.current(); }
      if (event.key === 'Tab') {
        const items = focusable();
        if (!items.length) { event.preventDefault(); return; }
        if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1)?.focus(); }
        else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0].focus(); }
      }
    }
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('keydown', key);
      if (restore.current && !restore.current()) return;
      const target = previous?.isConnected ? previous : treeKey ? document.querySelector<HTMLElement>(`[data-tree-key="${treeKey}"]`) ?? document.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') : null;
      target?.focus();
    };
  }, []);
  return (
    <div className="workspace-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={panel} className={`workspace-dialog ${className}`} role="dialog" aria-modal="true" aria-label={title}>
        <header><h2>{title}</h2><button type="button" className="flow-icon-btn" onClick={onClose} aria-label={`Close ${title}`} title="Close"><X size={17} /></button></header>
        {children}
      </div>
    </div>
  );
}

const SEARCH_SHORTCUT = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K';

export function WorkspaceToolbar({ onSearch, onTrash, onHelp, onSettings }: { onSearch: () => void; onTrash: () => void; onHelp?: () => void; onSettings?: () => void }) {
  const state = useSyncExternalStore(historyStore.subscribe, historyStore.getSnapshot);
  const callbacks = useRef({ onSearch });
  callbacks.current = { onSearch };
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key.toLowerCase() === 'k') { event.preventDefault(); callbacks.current.onSearch(); return; }
      const target = event.target as HTMLElement;
      if (target?.closest?.('input,textarea,select,[contenteditable="true"],[role="dialog"]')) return;
      const redo = event.key.toLowerCase() === 'y' || (event.key.toLowerCase() === 'z' && event.shiftKey);
      if (redo || event.key.toLowerCase() === 'z') {
        event.preventDefault();
        void replayHistory(redo, api.replayWorkspace);
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return (
    <div className="workspace-tools" role="group" aria-label="Workspace actions">
      <button className="flow-icon-btn workspace-search-btn" type="button" onClick={onSearch} aria-label="Search workspace" title={`Search everything (${SEARCH_SHORTCUT})`}><Search size={17} /><kbd className="workspace-kbd" aria-hidden="true">{SEARCH_SHORTCUT}</kbd></button>
      <button className="flow-icon-btn" type="button" disabled={!state.undo.length || state.busy || Boolean(state.pendingEdits)} onClick={() => void replayHistory(false, api.replayWorkspace)} aria-label="Undo" title={state.undo.length ? `Undo: ${state.undo.at(-1)?.label}` : 'Undo'}><Undo2 size={17} /></button>
      <button className="flow-icon-btn" type="button" disabled={!state.redo.length || state.busy || Boolean(state.pendingEdits)} onClick={() => void replayHistory(true, api.replayWorkspace)} aria-label="Redo" title={state.redo.length ? `Redo: ${state.redo.at(-1)?.label}` : 'Redo'}><Redo2 size={17} /></button>
      <button className="flow-icon-btn" type="button" onClick={onTrash} aria-label="Open Trash" title="Trash"><Trash2 size={17} /></button>
      {onSettings && <button className="flow-icon-btn" type="button" onClick={onSettings} aria-label="Settings" title="Settings"><Settings size={17} /></button>}
      {onHelp && <button className="flow-icon-btn" type="button" onClick={onHelp} aria-label="Help" title="Help"><CircleHelp size={17} /></button>}
      {state.error && <span className="workspace-history-error" role="alert">{state.error}</span>}
    </div>
  );
}

export function WorkspaceSearch({ onClose, onSelect }: { onClose: () => void; onSelect: (result: WorkspaceSearchResult) => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<WorkspaceSearchResult[]>([]);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const choosing = useRef(false);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setResults([]); setSelected(0); setError(null);
    if (!query.trim()) { setLoading(false); return () => controller.abort(); }
    setLoading(true);
    const timeout = window.setTimeout(() => {
      void api.workspaceSearch(query.trim(), controller.signal).then((next) => {
        if (active) setResults(next);
      }).catch((err) => {
        if (active && err?.name !== 'AbortError') setError(err instanceof Error ? err.message : 'Search failed');
      }).finally(() => { if (active) setLoading(false); });
    }, 200);
    return () => { active = false; window.clearTimeout(timeout); controller.abort(); };
  }, [query]);
  function choose(result: WorkspaceSearchResult) { choosing.current = true; onSelect(result); onClose(); }
  return (
    <WorkspaceDialog title="Search workspace" onClose={onClose} restoreFocus={() => !choosing.current}>
      <input ref={input} className="flow-input workspace-search" placeholder="Search folders, flowcharts, notes, concepts, and steps" aria-label="Search workspace" role="combobox" aria-expanded={results.length > 0} aria-controls="workspace-results" aria-autocomplete="list" aria-activedescendant={results[selected] ? `search-result-${results[selected].kind}-${results[selected].id}` : undefined} value={query} onChange={(event) => setQuery(event.target.value)} maxLength={200} onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          const next = Math.max(0, Math.min(results.length - 1, selected + (event.key === 'ArrowDown' ? 1 : -1)));
          setSelected(next);
          const result = results[next];
          if (result) document.getElementById(`search-result-${result.kind}-${result.id}`)?.scrollIntoView?.({ block: 'nearest' });
        }
        if (event.key === 'Enter' && results[selected]) { event.preventDefault(); choose(results[selected]); }
      }} />
      <div id="workspace-results" className="workspace-results" role="listbox" aria-label="Search results" aria-busy={loading}>
        {results.map((result, index) => <button type="button" role="option" tabIndex={-1} aria-selected={selected === index} id={`search-result-${result.kind}-${result.id}`} className="workspace-result" key={`${result.kind}-${result.id}`} onClick={() => choose(result)}>
          {result.kind === 'folder' ? <Folder size={17} /> : result.kind === 'node' ? <Network size={17} /> : result.kind === 'note' ? <NotebookText size={17} /> : <FileText size={17} />}
          <span><strong>{result.title}</strong><small>{result.kind === 'node' ? 'Step' : result.kind} · {result.path.map((part) => part.name).join(' / ') || (result.kind === 'concept' ? 'Concept library' : 'Top level')}</small></span>
        </button>)}
      </div>
      <p className="workspace-message" role="status">{error ?? (loading ? 'Searching…' : query.trim() && !results.length ? 'No results' : '')}</p>
    </WorkspaceDialog>
  );
}

const kindNames: Record<string, string> = { knowledge_entries: 'entries', flowcharts: 'flowcharts', flow_nodes: 'steps', flow_edges: 'connections', concepts: 'concepts', notes: 'notes' };

export function WorkspaceTrash({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<TrashItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void api.trash().then((next) => { if (active) setItems(next); }).catch((err) => { if (active) setError(err.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);
  async function restore(id: number) {
    setBusy(id); setError(null);
    try {
      const result = await api.restoreTrash(id);
      setItems(await api.trash());
      setMessage(result.notice ?? 'Restored');
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not restore'); }
    finally { setBusy(null); }
  }
  return <WorkspaceDialog title="Trash" onClose={onClose}>
    <div className="workspace-trash-list">
      {items.map((item) => <div className="workspace-trash-row" key={item.id}>
        <Trash2 size={17} /><span><strong>{item.name}</strong><small>{item.kind === 'concept_file' ? 'concept file' : item.kind} · {Object.entries(item.counts).map(([kind, count]) => `${count} ${kindNames[kind] ?? kind}`).join(', ')}</small></span>
        <button type="button" className="flow-icon-btn" disabled={busy !== null} aria-label={`Restore ${item.name}`} title="Restore" onClick={() => void restore(item.id)}><RotateCcw size={17} /></button>
      </div>)}
      {!loading && !items.length && <p className="workspace-message">Trash is empty</p>}
    </div>
    {loading && <p className="workspace-message" role="status">Loading…</p>}
    {error && <p className="flow-error" role="alert">{error}</p>}
    {message && <p className="workspace-message" role="status">{message}</p>}
  </WorkspaceDialog>;
}
