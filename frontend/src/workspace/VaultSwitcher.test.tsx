import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api/client', () => ({ api: { vaults: vi.fn(), createVault: vi.fn(), renameVault: vi.fn(), deleteVault: vi.fn() } }));

import { api } from '../api/client';
import { VAULT_STORAGE_KEY } from './vaultSetting';
import { NotebookBar, NotebookSettings } from './VaultSwitcher';

const vaults = [{ id: 1, name: 'My notebook', sort_order: 0 }, { id: 2, name: 'Physics', sort_order: 1 }];

describe('notebooks', () => {
  beforeEach(() => { vi.mocked(api.vaults).mockResolvedValue(vaults); });
  afterEach(() => { cleanup(); vi.clearAllMocks(); localStorage.removeItem(VAULT_STORAGE_KEY); });

  it('names the open notebook as plain text, and the corner icon switches to another', async () => {
    localStorage.setItem(VAULT_STORAGE_KEY, '2');
    const reload = vi.fn();
    render(<NotebookBar reload={reload} />);
    expect(await screen.findByText('Physics')).toBeInTheDocument();
    expect(screen.getByTestId('notebook-name').closest('button')).toBeNull(); // the name isn't something to click
    fireEvent.click(screen.getByRole('button', { name: 'Notebooks' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['My notebook', '✓ Physics', 'New notebook…']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'My notebook' }));
    expect(localStorage.getItem(VAULT_STORAGE_KEY)).toBe('1');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('makes a new notebook from the corner menu and opens it straight away', async () => {
    vi.mocked(api.createVault).mockResolvedValue({ id: 3, name: 'Chemistry', sort_order: 2 });
    const reload = vi.fn();
    render(<NotebookBar reload={reload} />);
    await screen.findByText('My notebook');
    fireEvent.click(screen.getByRole('button', { name: 'Notebooks' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'New notebook…' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Notebook name' }), { target: { value: ' Chemistry ' } });
    fireEvent.click(screen.getByRole('button', { name: /Create and open/ }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(api.createVault).toHaveBeenCalledWith('Chemistry');
    expect(localStorage.getItem(VAULT_STORAGE_KEY)).toBe('3');
  });

  it('renames the open notebook from Settings, and the name at the top follows', async () => {
    localStorage.setItem(VAULT_STORAGE_KEY, '2');
    vi.mocked(api.renameVault).mockResolvedValue({ id: 2, name: 'Mechanics', sort_order: 1 });
    render(<><NotebookBar /><NotebookSettings /></>);
    expect(await screen.findByText('Notebook: Physics')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    const dialog = screen.getByRole('dialog', { name: 'Rename notebook' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Notebook name' }), { target: { value: 'Mechanics' } });
    vi.mocked(api.vaults).mockResolvedValue([vaults[0], { id: 2, name: 'Mechanics', sort_order: 1 }]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(screen.getByTestId('notebook-name')).toHaveTextContent('Mechanics'));
    expect(api.renameVault).toHaveBeenCalledWith(2, 'Mechanics');
  });

  it('never offers to delete the first notebook, and falls back to it when the stored one is gone', async () => {
    render(<NotebookSettings />);
    expect(await screen.findByText('Notebook: My notebook')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    cleanup();
    localStorage.setItem(VAULT_STORAGE_KEY, '9');
    const reload = vi.fn();
    render(<NotebookBar reload={reload} />);
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(localStorage.getItem(VAULT_STORAGE_KEY)).toBe('1');
  });
});
