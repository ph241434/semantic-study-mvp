import { Check, ChevronDown, Library } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';

import { api } from '../api/client';
import { ContextMenu, type ContextMenuItem } from '../flowchart/ContextMenu';
import type { Vault } from '../types';
import { currentVaultId, switchVault } from './vaultSetting';
import { WorkspaceDialog } from './WorkspaceTools';

type Dialog = { mode: 'new' | 'rename' | 'delete' } | null;

/**
 * The vault (notebook) shown in the sidebar, like Obsidian's vaults: each one has its own folders, flowcharts, notes
 * and concepts. Picking another vault reloads the workspace in it.
 */
export function VaultSwitcher({ reload }: { reload?: () => void }) {
  const [vaults, setVaults] = useState<Vault[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const currentId = currentVaultId();
  const current = vaults.find((vault) => vault.id === currentId);

  useEffect(() => {
    let active = true;
    api.vaults()
      .then((list) => {
        if (!active) return;
        setVaults(list);
        // The stored vault was deleted elsewhere: fall back to the first one.
        if (list.length && !list.some((vault) => vault.id === currentId)) switchVault(list[0].id, reload);
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [currentId, reload]);

  const items: ContextMenuItem[] = [
    ...vaults.map((vault) => ({ label: vault.id === currentId ? `✓ ${vault.name}` : vault.name, onSelect: () => { if (vault.id !== currentId) switchVault(vault.id, reload); } })),
    { label: 'New vault…', onSelect: () => setDialog({ mode: 'new' }) },
    { label: 'Rename vault…', onSelect: () => setDialog({ mode: 'rename' }) },
    ...(currentId !== 1 ? [{ label: 'Delete this vault…', onSelect: () => setDialog({ mode: 'delete' }) }] : []),
  ];

  return (
    <>
      <button
        type="button"
        className="vault-switcher"
        aria-haspopup="menu"
        aria-expanded={Boolean(menu)}
        aria-label={`Vault: ${current?.name ?? 'My vault'}. Switch vault`}
        title="Switch vault"
        onClick={(event) => { const rect = event.currentTarget.getBoundingClientRect(); setMenu({ x: rect.left, y: rect.bottom + 4 }); }}
      >
        <Library size={14} aria-hidden="true" />
        <span className="vault-switcher-name">{current?.name ?? 'My vault'}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
      {dialog && <VaultDialog mode={dialog.mode} vault={current} onClose={() => setDialog(null)} reload={reload} onRenamed={(saved) => setVaults((list) => list.map((item) => (item.id === saved.id ? saved : item)))} />}
    </>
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

  const title = mode === 'new' ? 'New vault' : mode === 'rename' ? 'Rename vault' : 'Delete vault';
  return (
    <WorkspaceDialog title={title} onClose={onClose}>
      <form className="flow-form" onSubmit={submit}>
        {mode === 'delete' ? (
          <p className="workspace-message">Delete “{vault?.name}”? Only a vault with nothing in it, including its Trash, can be deleted.</p>
        ) : (
          <>
            {mode === 'new' && <p className="workspace-message">A vault is a separate notebook with its own folders, flowcharts, notes and concepts. You'll switch to it straight away.</p>}
            <input className="flow-input" autoFocus aria-label="Vault name" value={name} maxLength={140} onChange={(event) => setName(event.target.value)} placeholder="e.g. Physics" />
          </>
        )}
        {error && <p role="alert" className="flow-error">{error}</p>}
        <button type="submit" className={`flow-btn ${mode === 'delete' ? 'flow-btn-danger' : 'flow-btn-primary'}`} disabled={busy || (mode !== 'delete' && !name.trim())}>
          {mode === 'delete' ? null : <Check size={15} />}{busy ? 'Saving…' : mode === 'new' ? 'Create and open' : mode === 'rename' ? 'Rename' : 'Delete vault'}
        </button>
      </form>
    </WorkspaceDialog>
  );
}
