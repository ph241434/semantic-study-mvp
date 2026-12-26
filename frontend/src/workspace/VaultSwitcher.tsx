import { Check, Library } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';

import { api } from '../api/client';
import { ContextMenu, type ContextMenuItem } from '../flowchart/ContextMenu';
import type { Vault } from '../types';
import { recallAttributes, startingAttributes } from './attributeSetting';
import { currentVaultId, switchVault } from './vaultSetting';
import { WorkspaceDialog } from './WorkspaceTools';

type Dialog = { mode: 'new' | 'rename' | 'delete' } | null;
const NOTEBOOKS_CHANGED = 'semanticStudy.notebooksChanged';

/** The notebooks (vaults), and the one open now. A stored notebook that was deleted elsewhere falls back to the first. */
function useNotebooks(reload?: () => void) {
  const [vaults, setVaults] = useState<Vault[]>([]);
  const [revision, setRevision] = useState(0);
  const currentId = currentVaultId();
  // A rename in Settings tells the name at the top to read the list again.
  useEffect(() => {
    const changed = () => setRevision((count) => count + 1);
    window.addEventListener(NOTEBOOKS_CHANGED, changed);
    return () => window.removeEventListener(NOTEBOOKS_CHANGED, changed);
  }, []);
  useEffect(() => {
    let active = true;
    api.vaults()
      .then((list) => {
        if (!active) return;
        setVaults(list);
        startingAttributes.set(list.find((vault) => vault.id === currentId)?.attributes ?? []);
        recallAttributes.set(list.find((vault) => vault.id === currentId)?.recall_attributes ?? []);
        if (list.length && !list.some((vault) => vault.id === currentId)) switchVault(list[0].id, reload);
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [currentId, reload, revision]);
  return { vaults, setVaults, currentId, current: vaults.find((vault) => vault.id === currentId) };
}

/**
 * Top-left corner of the app: an icon that opens the notebooks (switch to one, or start a new one), and the open
 * notebook's name beside it, as plain text. Each notebook has its own journal, folders, flowcharts, notes and
 * concepts; switching reloads the workspace in it. Renaming and deleting are in Settings.
 */
export function NotebookBar({ reload }: { reload?: () => void }) {
  const { vaults, current, currentId } = useNotebooks(reload);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const items: ContextMenuItem[] = [
    ...vaults.map((vault) => ({ label: vault.id === currentId ? `✓ ${vault.name}` : vault.name, onSelect: () => { if (vault.id !== currentId) switchVault(vault.id, reload); } })),
    { label: 'New notebook…', onSelect: () => setDialog({ mode: 'new' }) },
  ];
  return (
    <div className="notebook-bar">
      <button
        type="button"
        className="notebook-menu-button"
        aria-haspopup="menu"
        aria-expanded={Boolean(menu)}
        aria-label="Notebooks"
        title="Switch notebook or make a new one"
        onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); setMenu({ x: rect.left, y: rect.bottom + 4 }); }}
      >
        <Library size={17} aria-hidden="true" />
      </button>
      <span className="notebook-name" data-testid="notebook-name">{current?.name ?? ''}</span>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
      {dialog && <VaultDialog mode={dialog.mode} vault={current} onClose={() => setDialog(null)} reload={reload} onRenamed={() => undefined} />}
    </div>
  );
}

/** Settings row for the open notebook: rename it, or delete it once it's empty (never the first one). */
export function NotebookSettings({ reload }: { reload?: () => void }) {
  const { current, currentId, setVaults } = useNotebooks(reload);
  const [dialog, setDialog] = useState<Dialog>(null);
  return (
    <div className="workspace-setting workspace-setting-static">
      <Library size={18} className="workspace-setting-icon" aria-hidden="true" />
      <span className="workspace-setting-text">
        <strong>Notebook{current ? `: ${current.name}` : ''}</strong>
        <small>Rename this notebook, or delete it once it's empty. Switch notebooks or make a new one from the icon at the top left.</small>
      </span>
      <span className="workspace-setting-actions">
        <button type="button" className="flow-btn" onClick={() => setDialog({ mode: 'rename' })} disabled={!current}>Rename</button>
        {currentId !== 1 && <button type="button" className="flow-btn flow-btn-danger" onClick={() => setDialog({ mode: 'delete' })} disabled={!current}>Delete</button>}
      </span>
      {dialog && <VaultDialog mode={dialog.mode} vault={current} onClose={() => setDialog(null)} reload={reload} onRenamed={(saved) => { setVaults((list) => list.map((item) => (item.id === saved.id ? saved : item))); window.dispatchEvent(new Event(NOTEBOOKS_CHANGED)); }} />}
    </div>
  );
}

function VaultDialog({ mode, vault, onClose, onRenamed, reload }: {
  mode: 'new' | 'rename' | 'delete';
  vault: Vault | undefined;
  onClose: () => void;
  onRenamed: (vault: Vault) => void;
  reload?: () => void;
}) {
  const [name, setName] = useState(mode === 'rename' ? vault?.name ?? '' : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'new') {
        const created = await api.createVault(name.trim());
        switchVault(created.id, reload);
      } else if (mode === 'rename' && vault) {
        onRenamed(await api.renameVault(vault.id, name.trim()));
        onClose();
      } else if (mode === 'delete' && vault) {
        await api.deleteVault(vault.id);
        switchVault(1, reload);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
      setBusy(false);
    }
  }

  const title = mode === 'new' ? 'New notebook' : mode === 'rename' ? 'Rename notebook' : 'Delete notebook';
  return (
    <WorkspaceDialog title={title} onClose={onClose}>
      <form className="flow-form" onSubmit={submit}>
        {mode === 'delete' ? (
          <p className="workspace-message">Delete “{vault?.name}”? Only a notebook with nothing in it, including its Trash, can be deleted.</p>
        ) : (
          <>
            {mode === 'new' && <p className="workspace-message">A notebook has its own journal, folders, flowcharts, notes and concepts, apart from your other notebooks. You'll switch to it straight away.</p>}
            <input className="flow-input" autoFocus aria-label="Notebook name" value={name} maxLength={140} onChange={(event) => setName(event.target.value)} placeholder="e.g. Physics" />
          </>
        )}
        {error && <p role="alert" className="flow-error">{error}</p>}
        <button type="submit" className={`flow-btn ${mode === 'delete' ? 'flow-btn-danger' : 'flow-btn-primary'}`} disabled={busy || (mode !== 'delete' && !name.trim())}>
          {mode === 'delete' ? null : <Check size={15} />}{busy ? 'Saving…' : mode === 'new' ? 'Create and open' : mode === 'rename' ? 'Rename' : 'Delete notebook'}
        </button>
      </form>
    </WorkspaceDialog>
  );
}
