import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RECALL_STORAGE_KEY, recallSetting } from './recallSetting';
import { WorkspaceSettings } from './WorkspaceSettings';

afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.removeItem(RECALL_STORAGE_KEY); recallSetting.reload(); });

describe('Settings', () => {
  it('keeps memory recall off by default and remembers when it is turned on', () => {
    render(<WorkspaceSettings onClose={vi.fn()} />);
    const toggle = screen.getByRole('switch', { name: /Memory recall/ });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(localStorage.getItem(RECALL_STORAGE_KEY)).toBe('true');

    recallSetting.reload(); // as a fresh page load would
    expect(recallSetting.get()).toBe(true);
  });

  it('still applies the setting for this visit when the browser cannot save it', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    render(<WorkspaceSettings onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('switch', { name: /Memory recall/ }));
    expect(screen.getByRole('switch', { name: /Memory recall/ })).toBeChecked();
    expect(screen.getByRole('status')).toHaveTextContent('could not save');
  });
});
