import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HELP_STORAGE_KEY, readHelpPreferences, shouldOpenHelp, WorkspaceHelp } from './WorkspaceHelp';

afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.removeItem(HELP_STORAGE_KEY); });

describe('Help', () => {
  it('treats missing, malformed, or outdated preferences as a first visit', () => {
    for (const value of ['null', '{}', 'invalid', '{"seen":"yes","showOnStartup":false}']) {
      localStorage.setItem(HELP_STORAGE_KEY, value);
      expect(shouldOpenHelp()).toBe(true);
      expect(readHelpPreferences()).toEqual({ seen: false, showOnStartup: false });
    }
  });

  it('explains file types and existing behavior without requiring a diagram', () => {
    render(<WorkspaceHelp onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Help' });
    expect(within(dialog).getAllByRole('term').map((item) => item.textContent)).toEqual(['Folder', 'Flowchart', 'Detailed flowchart', 'Note', 'Concept file']);
    expect(dialog).toHaveTextContent('Steps and arrows belong inside a flowchart');
    expect(dialog).toHaveTextContent('Renaming a concept changes the shared name everywhere');
    expect(dialog).toHaveTextContent('Its linked steps remain in their diagrams');
    expect(JSON.parse(localStorage.getItem(HELP_STORAGE_KEY)!)).toEqual({ seen: true, showOnStartup: false });
  });

  it('starts reading at the introduction, traps focus, and closes with Escape or the close action', () => {
    const onClose = vi.fn();
    render(<WorkspaceHelp onClose={onClose} />);
    expect(screen.getByText(/^Organize study material visually/)).toHaveFocus();
    const close = screen.getByRole('button', { name: 'Close Help' });
    const done = screen.getByRole('button', { name: 'Got it' });
    done.focus(); fireEvent.keyDown(done, { key: 'Tab' }); expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true }); expect(done).toHaveFocus();
    fireEvent.keyDown(done, { key: 'Escape' }); expect(onClose).toHaveBeenCalledOnce();
    fireEvent.click(close); expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('remains usable when browser storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Blocked'); });
    expect(shouldOpenHelp()).toBe(true);
    const onClose = vi.fn();
    render(<WorkspaceHelp onClose={onClose} />);
    expect(screen.getByRole('status')).toHaveTextContent('could not save your preference');
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('checkbox')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Got it' })); expect(onClose).toHaveBeenCalledOnce();
  });
});
