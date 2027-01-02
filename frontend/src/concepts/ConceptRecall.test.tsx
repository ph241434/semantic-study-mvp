import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api/client', () => ({ api: { conceptRecall: vi.fn(), recordConceptRecall: vi.fn() } }));

import { api } from '../api/client';
import type { Concept } from '../types';
import { ConceptRecall } from './ConceptRecall';

const question = (attribute: string, text: string, due = true) => ({ attribute, lines: [{ depth: 0, text }], due, last_tested_at: null, intervals: { AGAIN: 1, HARD: 2, GOOD: 4, EASY: 6 } });
const pages = [
  { concept_id: 1, name: 'BFS', questions: [question('runtime', '$O(V)$ steps'), question('uses', '[[c:2]]'), question('exam', 'always', false)] },
  { concept_id: 2, name: 'Queue', questions: [question('in my words', 'First in, first out')] },
];

function open(props: Partial<Parameters<typeof ConceptRecall>[0]> = {}) {
  const handlers = { onPreviewConcept: vi.fn(), onOpenPage: vi.fn(), onAnswered: vi.fn(), onClose: vi.fn() };
  render(<ConceptRecall conceptIds={[1, 2]} dueOnly concepts={[{ id: 1, name: 'BFS' }, { id: 2, name: 'Queue' }] as Concept[]} {...handlers} {...props} />);
  return handlers;
}
const row = (name: string) => within(screen.getByRole('group', { name }));

beforeEach(() => {
  vi.mocked(api.conceptRecall).mockReset().mockImplementation(async (id) => pages.find((item) => item.concept_id === id)!);
  vi.mocked(api.recordConceptRecall).mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('ConceptRecall', () => {
  it('hides each answer until it is checked, saves how it went, and goes on to the next concept', async () => {
    const { onAnswered, onClose, onPreviewConcept } = open();
    expect(await screen.findByRole('heading', { name: 'BFS' })).toBeInTheDocument();
    expect(screen.queryByText(/steps/)).not.toBeInTheDocument();
    expect(screen.queryByText('Queue')).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'exam' })).not.toBeInTheDocument(); // not due
    expect(screen.getByRole('status')).toHaveTextContent('Concept 1 of 2. 2 left.');

    // The keyboard alone gets through it: the next thing to do always has the focus.
    expect(row('runtime').getByRole('button')).toHaveFocus();
    fireEvent.click(row('runtime').getByRole('button'));
    expect(screen.getByText(/steps/)).toBeInTheDocument();
    expect(document.querySelector('.note-math')).toHaveAttribute('data-tex', 'O(V)');
    expect(row('runtime').getByRole('button', { name: 'Good 4 days' })).toHaveFocus();
    fireEvent.click(row('runtime').getByRole('button', { name: 'Good 4 days' }));
    expect(api.recordConceptRecall).toHaveBeenCalledWith(1, 'runtime', 'GOOD');
    await waitFor(() => expect(onAnswered).toHaveBeenCalledTimes(1));
    expect(row('runtime').queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'runtime' })).toHaveTextContent('Good · again in 4 days');

    expect(row('uses').getByRole('button')).toHaveFocus();
    fireEvent.click(row('uses').getByRole('button'));
    fireEvent.click(row('uses').getByRole('button', { name: 'Queue' }));
    expect(onPreviewConcept).toHaveBeenCalledWith(2);
    fireEvent.click(row('uses').getByRole('button', { name: 'Again 1 day' }));
    expect(api.recordConceptRecall).toHaveBeenLastCalledWith(1, 'uses', 'AGAIN');
    expect(screen.getByRole('status')).toHaveTextContent('You remembered 1 of 2.');

    expect(screen.getByRole('button', { name: 'Next concept' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Next concept' }));
    expect(await screen.findByRole('heading', { name: 'Queue' })).toBeInTheDocument();
    expect(screen.queryByText('First in, first out')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next concept' })).not.toBeInTheDocument();
    fireEvent.click(row('in my words').getByRole('button'));
    fireEvent.click(row('in my words').getByRole('button', { name: 'Good 4 days' }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('offers four grades, each with when the answer comes back, and takes them from the number keys', async () => {
    open({ conceptIds: [2] });
    await screen.findByRole('heading', { name: 'Queue' });
    fireEvent.keyDown(row('in my words').getByRole('button'), { key: '4' }); // nothing to grade before it's checked
    expect(api.recordConceptRecall).not.toHaveBeenCalled();
    fireEvent.click(row('in my words').getByRole('button'));
    expect(row('in my words').getAllByRole('button').map((button) => button.textContent)).toEqual(['Again 1 day', 'Hard 2 days', 'Good 4 days', 'Easy 6 days']);
    fireEvent.keyDown(document.activeElement!, { key: '5' });
    fireEvent.keyDown(document.activeElement!, { key: '2', ctrlKey: true }); // the browser's
    expect(api.recordConceptRecall).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: '2' });
    expect(api.recordConceptRecall).toHaveBeenCalledWith(2, 'in my words', 'HARD');
    expect(screen.getByRole('status')).toHaveTextContent('You remembered 1 of 1.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Done' })).toHaveFocus());
  });

  it('asks about everything when a concept is tested by hand', async () => {
    open({ conceptIds: [1], dueOnly: false });
    expect(await screen.findByRole('group', { name: 'exam' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/^3 left\.$/);
  });

  it('lets an answer be marked again when it could not be saved', async () => {
    vi.mocked(api.recordConceptRecall).mockRejectedValueOnce(new Error('Could not reach the local API'));
    const { onAnswered } = open({ conceptIds: [2] });
    await screen.findByRole('heading', { name: 'Queue' });
    fireEvent.click(row('in my words').getByRole('button'));
    fireEvent.click(row('in my words').getByRole('button', { name: 'Good 4 days' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the local API');
    expect(onAnswered).not.toHaveBeenCalled();
    fireEvent.click(row('in my words').getByRole('button', { name: 'Good 4 days' }));
    await waitFor(() => expect(onAnswered).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
