import { useMemo, useState, type FormEvent } from 'react';
import { FolderInput, Save } from 'lucide-react';
import type { KnowledgeEntry } from '../types';
import { WorkspaceDialog } from './WorkspaceTools';

export type SidebarItem = { kind: 'folder' | 'flowchart' | 'note'; id: number; name: string } | { kind: 'concept'; id: number; name: string; entryId?: number };

export function ItemDialog({ mode, item, entries, onClose, onRename, onMove }: {
  mode: 'rename' | 'move'; item: SidebarItem; entries: KnowledgeEntry[]; onClose: () => void;
  onRename: (name: string) => Promise<void>; onMove: (folderId: number | null, entryId?: number | null) => Promise<void>;
}) {
  const conceptFiles = useMemo(() => item.kind === 'concept' ? entries.filter((entry) => entry.entry_type === 'concept' && entry.concept_id === item.id).sort((a, b) => a.id - b.id) : [], [entries, item.kind, item.id]);
  const initialFile = item.kind === 'concept' && item.entryId !== undefined ? conceptFiles.find((entry) => entry.id === item.entryId) : conceptFiles[0];
  const [sourceId, setSourceId] = useState<number | null>(item.kind === 'concept' ? item.entryId ?? initialFile?.id ?? null : null);
  const [name, setName] = useState(item.name);
  const [destination, setDestination] = useState(item.kind === 'concept' && initialFile?.parent_id != null ? String(initialFile.parent_id) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folders = useMemo(() => {
    const blocked = new Set(item.kind === 'folder' ? [item.id] : []);
    for (let changed = true; changed;) {
      changed = false;
      for (const entry of entries) if (entry.parent_id !== null && blocked.has(entry.parent_id) && !blocked.has(entry.id)) { blocked.add(entry.id); changed = true; }
    }
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    return entries.filter((entry) => entry.entry_type === 'folder' && !blocked.has(entry.id)).map((entry) => {
      const parts = [entry.name];
      const seen = new Set([entry.id]);
      let parent = entry.parent_id;
      while (parent !== null && !seen.has(parent) && byId.has(parent)) { seen.add(parent); parts.unshift(byId.get(parent)!.name); parent = byId.get(parent)!.parent_id; }
      return { id: entry.id, path: parts.join(' / ') };
    }).sort((a, b) => a.path.localeCompare(b.path));
  }, [entries, item.id, item.kind]);
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(null);
    try {
      if (mode === 'rename') await onRename(name.trim());
      else if (item.kind === 'concept') await onMove(destination ? Number(destination) : null, sourceId);
      else await onMove(destination ? Number(destination) : null);
      onClose();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save'); }
    finally { setBusy(false); }
  }
  const title = mode === 'rename' ? 'Rename' : 'Move to';
  return <WorkspaceDialog title={title} onClose={onClose}>
    <form className="flow-form" onSubmit={submit}>
      <p className="workspace-item-name">{item.name}</p>
      {mode === 'rename' && <input className="flow-input" autoFocus value={name} aria-label="Name" maxLength={140} onChange={(event) => setName(event.target.value)} />}
      {mode === 'move' && item.kind === 'concept' && item.entryId === undefined && conceptFiles.length > 1 && <label>File location<select className="flow-input" aria-label="File to move" value={sourceId ?? ''} onChange={(event) => {
        const file = conceptFiles.find((entry) => entry.id === Number(event.target.value));
        setSourceId(file?.id ?? null); setDestination(file?.parent_id != null ? String(file.parent_id) : '');
      }}>{conceptFiles.map((entry) => <option key={entry.id} value={entry.id}>{folders.find((folder) => folder.id === entry.parent_id)?.path ?? 'Top level'} / {entry.name}</option>)}</select></label>}
      {mode === 'move' && <select className="flow-input" autoFocus aria-label="Destination folder" value={destination} onChange={(event) => setDestination(event.target.value)}><option value="">Top level</option>{folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.path}</option>)}</select>}
      {error && <p role="alert" className="flow-error">{error}</p>}
      <button type="submit" className="flow-btn flow-btn-primary" disabled={busy || (mode === 'rename' && !name.trim())}>{mode === 'rename' ? <Save size={15} /> : <FolderInput size={15} />}{busy ? 'Saving…' : title}</button>
    </form>
  </WorkspaceDialog>;
}
