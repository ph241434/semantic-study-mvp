import { Plus, X } from 'lucide-react';
import { useId, useMemo, useState, type FormEvent, type ReactNode } from 'react';

import { api } from '../api/client';
import { matchConcepts } from '../notes/outline';
import type { Concept, FlowNodeType, Flowchart, KnowledgeEntry } from '../types';
import { FLOW_NODE_TYPES, nodeVisual } from './flowStyles';

/** Compact, non-modal wrapper for a creation form rendered inline next to the sidebar row it belongs to. */
export function InlineCreatePanel({ title, onCancel, children }: { title: string; onCancel: () => void; children: ReactNode }) {
  return (
    <section className="flow-inline-panel" role="group" aria-label={title}>
      <header className="flow-inline-panel-header">
        <h3>{title}</h3>
        <button type="button" className="flow-icon-btn" onClick={onCancel} title="Cancel" aria-label="Cancel">
          <X size={14} />
        </button>
      </header>
      {children}
    </section>
  );
}

export function NodeTypeSelect({ value, onChange }: { value: FlowNodeType; onChange: (type: FlowNodeType) => void }) {
  return (
    <select aria-label="Node type" className="flow-input" value={value} onChange={(event) => onChange(event.target.value as FlowNodeType)}>
      {FLOW_NODE_TYPES.map((type) => (
        <option key={type} value={type}>
          {nodeVisual(type).label}
        </option>
      ))}
    </select>
  );
}

type PickerOption = { kind: 'concept'; concept: Concept } | { kind: 'none' } | { kind: 'create'; name: string };

/**
 * Pick a concept by typing part of its name instead of scrolling every concept: matching names show as you type,
 * ↑/↓ and Enter choose, Esc closes. "No concept" clears the link, and with onCreate a new name can be created.
 */
export function ConceptPicker({
  concepts,
  value,
  onChange,
  onCreate,
  label = 'Linked concept',
  placeholder = 'Link a concept…',
}: {
  concepts: Concept[];
  value: number | null;
  onChange: (conceptId: number | null) => void;
  onCreate?: (name: string) => Promise<Concept>;
  label?: string;
  placeholder?: string;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();
  const current = concepts.find((concept) => concept.id === value) ?? null;

  const options = useMemo<PickerOption[]>(() => {
    const name = query.trim();
    const list: PickerOption[] = matchConcepts(concepts, query, 8).map((concept) => ({ kind: 'concept', concept }));
    if (value !== null && !name) list.push({ kind: 'none' });
    if (onCreate && name && !concepts.some((concept) => concept.name.toLowerCase() === name.toLowerCase())) list.push({ kind: 'create', name });
    return list;
  }, [concepts, onCreate, query, value]);

  async function choose(option: PickerOption) {
    setOpen(false);
    setQuery('');
    setError(null);
    if (option.kind === 'none') onChange(null);
    else if (option.kind === 'concept') onChange(option.concept.id);
    else if (onCreate) {
      try { onChange((await onCreate(option.name)).id); }
      catch (err) { setError(err instanceof Error ? err.message : 'Could not create the concept'); }
    }
  }

  return (
    <div className="flow-concept-picker">
      <input
        className="flow-input"
        role="combobox"
        aria-label={label}
        aria-expanded={open && options.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        placeholder={placeholder}
        value={open ? query : current?.name ?? (value !== null ? 'Concept in Trash' : '')}
        onFocus={() => { setOpen(true); setQuery(''); setActive(0); }}
        onBlur={() => setOpen(false)}
        onChange={(event) => { setQuery(event.target.value); setOpen(true); setActive(0); }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (options.length) setActive((index) => (index + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
          } else if (event.key === 'Enter' && open && options[active]) {
            // Choosing from the list must not also submit a surrounding form or popup.
            event.preventDefault();
            event.stopPropagation();
            void choose(options[active]);
          } else if (event.key === 'Escape' && open) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            setQuery('');
          }
        }}
      />
      {open && options.length > 0 && (
        <ul id={listId} className="flow-concept-picker-list" role="listbox" aria-label={label}>
          {options.map((option, index) => (
            <li
              key={option.kind === 'concept' ? option.concept.id : option.kind}
              role="option"
              aria-selected={index === active}
              className={option.kind !== 'concept' ? `flow-concept-picker-${option.kind}` : undefined}
              onMouseDown={(event) => { event.preventDefault(); void choose(option); }}
            >
              {option.kind === 'concept' ? option.concept.name : option.kind === 'none' ? 'No concept' : `Create "${option.name}"`}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="flow-error" role="alert">{error}</p>}
    </div>
  );
}

/** Folders with their full path ("Algorithms / Graph Algorithms"), sorted by path. */
export function folderPaths(entries: KnowledgeEntry[]): { id: number; path: string }[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  return entries.filter((entry) => entry.entry_type === 'folder').map((entry) => {
    const parts = [entry.name];
    const seen = new Set([entry.id]);
    let parent = entry.parent_id;
    while (parent !== null && byId.has(parent) && !seen.has(parent)) { seen.add(parent); parts.unshift(byId.get(parent)!.name); parent = byId.get(parent)!.parent_id; }
    return { id: entry.id, path: parts.join(' / ') };
  }).sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Pick a folder by typing part of its name or path. null means the Inbox (created on first use), which is always
 * offered first.
 */
/** A destination: a folder's id, null for the Inbox, or 'auto' to let the app file it by its connections. */
export type FolderChoice = number | null | 'auto';

export function FolderPicker({ entries, value, onChange, label = 'Destination folder', autoLabel }: {
  entries: KnowledgeEntry[];
  value: FolderChoice;
  onChange: (folderId: FolderChoice) => void;
  label?: string;
  /** Offers "Automatic" first, saying what it would do (e.g. "Graph Algorithms"). */
  autoLabel?: string;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const listId = useId();
  const folders = useMemo(() => folderPaths(entries).filter((folder) => folder.path !== 'Inbox'), [entries]);
  const automatic = autoLabel !== undefined ? `Automatic · ${autoLabel}` : null;
  const current = value === 'auto' ? automatic ?? 'Automatic' : value === null ? 'Inbox' : folders.find((folder) => folder.id === value)?.path ?? 'Inbox';
  const options = useMemo(() => {
    const term = query.trim().toLowerCase();
    const matches = folders.filter((folder) => !term || folder.path.toLowerCase().includes(term)).slice(0, 8);
    const fixed: { id: FolderChoice; path: string }[] = [
      ...(automatic && (!term || 'automatic'.includes(term)) ? [{ id: 'auto' as const, path: automatic }] : []),
      ...(!term || 'inbox'.includes(term) ? [{ id: null, path: 'Inbox' }] : []),
    ];
    return [...fixed, ...matches.map((folder): { id: FolderChoice; path: string } => folder)];
  }, [automatic, folders, query]);

  function choose(id: FolderChoice) {
    onChange(id);
    setOpen(false);
    setQuery('');
  }

  return (
    <div className="flow-concept-picker">
      <input
        className="flow-input"
        role="combobox"
        aria-label={label}
        aria-expanded={open && options.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        value={open ? query : current}
        placeholder="Search folders…"
        onFocus={() => { setOpen(true); setQuery(''); setActive(0); }}
        onBlur={() => setOpen(false)}
        onChange={(event) => { setQuery(event.target.value); setOpen(true); setActive(0); }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (options.length) setActive((index) => (index + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
          } else if (event.key === 'Enter' && open && options[active]) {
            event.preventDefault();
            event.stopPropagation();
            choose(options[active].id);
          } else if (event.key === 'Escape' && open) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            setQuery('');
          }
        }}
      />
      {open && options.length > 0 && (
        <ul id={listId} className="flow-concept-picker-list" role="listbox" aria-label={label}>
          {options.map((option, index) => (
            <li key={String(option.id ?? 'inbox')} role="option" aria-selected={index === active} onMouseDown={(event) => { event.preventDefault(); choose(option.id); }}>
              {option.path}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function NewFlowchartForm({
  folderId,
  folderName,
  allowRoot = false,
  onCreated,
}: {
  folderId: number | null;
  folderName: string | null;
  allowRoot?: boolean;
  onCreated: (flowchart: Flowchart) => void;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [destination, setDestination] = useState(folderId);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      onCreated(await api.createFlowchart({ name, description, folder_id: destination }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the flowchart');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="flow-form" onSubmit={submit}>
      <p className="flow-form-context">{destination !== null ? `In ${folderName}` : 'At the top level'}</p>
      {allowRoot && folderId !== null && <select className="flow-input" aria-label="Creation destination" value={destination ?? ''} onChange={(event) => setDestination(event.target.value === '' ? null : Number(event.target.value))}><option value={folderId}>{folderName}</option><option value="">Top level</option></select>}
      <input className="flow-input" aria-label="Flowchart name" placeholder="Flowchart name" value={name} onChange={(event) => setName(event.target.value)} autoFocus />
      <textarea
        className="flow-input flow-textarea"
        aria-label="Flowchart description"
        placeholder="What does this flowchart describe?"
        rows={2}
        value={description}
        onChange={(event) => setDescription(event.target.value)}
      />
      {error && <p className="flow-error">{error}</p>}
      <button type="submit" className="flow-btn flow-btn-primary" disabled={saving || !name.trim()}>
        <Plus size={15} /> Create flowchart
      </button>
    </form>
  );
}

export function NewFolderForm({
  parentId,
  parentName,
  allowRoot = false,
  onCreated,
}: {
  parentId: number | null;
  parentName: string | null;
  allowRoot?: boolean;
  onCreated: (entry: KnowledgeEntry) => void;
}) {
  const [name, setName] = useState('');
  const [destination, setDestination] = useState(parentId);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setError(null);
    try {
      onCreated(await api.createKnowledgeEntry({ name, parent_id: destination }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the folder');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="flow-form" onSubmit={submit}>
      <p className="flow-form-context">{destination !== null ? `In ${parentName}` : 'At the top level'}</p>
      {allowRoot && parentId !== null && <select className="flow-input" aria-label="Creation destination" value={destination ?? ''} onChange={(event) => setDestination(event.target.value === '' ? null : Number(event.target.value))}><option value={parentId}>{parentName}</option><option value="">Top level</option></select>}
      <input className="flow-input" aria-label="Folder name" placeholder="Folder name" value={name} onChange={(event) => setName(event.target.value)} autoFocus />
      {error && <p className="flow-error">{error}</p>}
      <button type="submit" className="flow-btn flow-btn-primary" disabled={saving || !name.trim()}>
        <Plus size={15} /> Create folder
      </button>
    </form>
  );
}
