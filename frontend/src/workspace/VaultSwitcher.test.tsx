import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api/client', () => ({ api: { vaults: vi.fn(), createVault: vi.fn(), renameVault: vi.fn(), deleteVault: vi.fn() } }));

import { api } from '../api/client';
import { VAULT_STORAGE_KEY } from './vaultSetting';
import { VaultSwitcher } from './VaultSwitcher';

const vaults = [{ id: 1, name: 'My vault', sort_order: 0 }, { id: 2, name: 'Physics', sort_order: 1 }];

describe('VaultSwitcher', () => {
  beforeEach(() => { vi.mocked(api.vaults).mockResolvedValue(vaults); });
  afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.removeItem(VAULT_STORAGE_KEY); });

  it('shows the current vault and switches to another by reloading into it', async () => {
    localStorage.setItem(VAULT_STORAGE_KEY, '2');
    const reload = vi.fn();
    render(<VaultSwitcher reload={reload} />);
    const button = await screen.findByRole('button', { name: 'Vault: Physics. Switch vault' });
    fireEvent.click(button);
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['My vault', '✓ Physics', 'New vault…', 'Rename vault…', 'Delete this vault…']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'My vault' }));
    expect(localStorage.getItem(VAULT_STORAGE_KEY)).toBe('1');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('creates a vault and opens it straight away', async () => {
    vi.mocked(api.createVault).mockResolvedValue({ id: 3, name: 'Chemistry', sort_order: 2 });
    const reload = vi.fn();
    render(<VaultSwitcher reload={reload} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Vault: My vault. Switch vault' }));
    expect(screen.queryByRole('menuitem', { name: 'Delete this vault…' })).not.toBeInTheDocument(); // the first vault always stays
    fireEvent.click(screen.getByRole('menuitem', { name: 'New vault…' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Vault name' }), { target: { value: ' Chemistry ' } });
    fireEvent.click(screen.getByRole('button', { name: /Create and open/ }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(api.createVault).toHaveBeenCalledWith('Chemistry');
    expect(localStorage.getItem(VAULT_STORAGE_KEY)).toBe('3');
  });

  it('falls back to the first vault when the stored one no longer exists', async () => {
    localStorage.setItem(VAULT_STORAGE_KEY, '9');
    const reload = vi.fn();
    render(<VaultSwitcher reload={reload} />);
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(localStorage.getItem(VAULT_STORAGE_KEY)).toBe('1');
  });
});
