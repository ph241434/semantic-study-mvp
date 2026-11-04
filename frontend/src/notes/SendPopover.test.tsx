import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Concept, KnowledgeEntry } from '../types';

vi.mock('../api/client', () => ({ api: {} }));

import { SendPopover } from './SendPopover';

const concepts = [{ id: 4, name: "Dijkstra's Algorithm" }, { id: 9, name: 'Heap' }] as Concept[];
const entries: KnowledgeEntry[] = [
  { id: 1, parent_id: null, name: 'Algorithms', entry_type: 'folder', concept_id: null, sort_order: 0 },
  { id: 2, parent_id: 1, name: 'Graph Algorithms', entry_type: 'folder', concept_id: null, sort_order: 0 },
];

function setup(extra: Partial<Parameters<typeof SendPopover>[0]> = {}) {
  const props = {
    name: 'Bellman-Ford',
    guess: { kind: 'concept' as const },
    concepts,
    entries,
    onSend: vi.fn(async () => undefined),
    onLater: vi.fn(),
    onUnmark: vi.fn(),
    ...extra,
  };
  render(<SendPopover {...props} />);
  return props;
}

describe('SendPopover', () => {
  afterEach(cleanup);

  it("starts from the app's guesses and sends to the suggested folder", async () => {
    const props = setup({ suggest: async () => ({ folder_id: 2, folder_name: 'Graph Algorithms', inbox: false }) });
    expect(screen.getByRole('radio', { name: 'Concept page' })).toBeChecked();
    expect(await screen.findByDisplayValue('Algorithms / Graph Algorithms')).toBeInTheDocument();
    expect(screen.getByText('Suggested from the concepts it cites.')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Bellman–Ford algorithm' } });
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name' }), { key: 'Enter' }); });
    expect(props.onSend).toHaveBeenCalledWith({ kind: 'concept', name: 'Bellman–Ford algorithm', folder_id: 2 });
  });

  it('falls back to the Inbox and Esc decides later', () => {
    const props = setup({ guess: { kind: 'note' } });
    expect(screen.getByRole('radio', { name: 'Note' })).toBeChecked();
    expect(screen.getByRole('combobox', { name: 'Destination folder' })).toHaveValue('Inbox');
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Name' }), { key: 'Escape' });
    expect(props.onLater).toHaveBeenCalled();
    expect(props.onSend).not.toHaveBeenCalled();
  });

  it('offers an existing concept with a close name, and adding to it instead', async () => {
    const props = setup({ name: 'heap' });
    fireEvent.click(screen.getByRole('button', { name: 'Add to Heap' }));
    expect(screen.getByRole('radio', { name: 'Add to a concept' })).toBeChecked();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
    expect(props.onSend).toHaveBeenCalledWith({ kind: 'concept_addition', concept_id: 9 });
  });

  it('turns a name clash into "Add to it instead"', async () => {
    const clash = Object.assign(new Error('A concept named Heap already exists'), { status: 409, detail: { message: 'exists', concept_id: 9 } });
    const onSend = vi.fn().mockRejectedValueOnce(clash).mockResolvedValue(undefined);
    setup({ name: 'Heap structure', onSend });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
    expect(screen.getByRole('alert')).toHaveTextContent('already exists');
    fireEvent.click(screen.getByRole('button', { name: 'Add to it instead' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
    expect(onSend).toHaveBeenLastCalledWith({ kind: 'concept_addition', concept_id: 9 });
  });
});
