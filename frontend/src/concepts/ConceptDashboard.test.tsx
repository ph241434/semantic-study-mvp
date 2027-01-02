import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api/client', () => ({ api: { recallDashboard: vi.fn() } }));

import { api } from '../api/client';
import type { RecallDashboard } from '../types';
import { ConceptDashboard } from './ConceptDashboard';

const none = { again: 0, hard: 0, good: 0, easy: 0 };
const now = new Date(2026, 11, 15, 9, 30);
const report: RecallDashboard = {
  days: 30, due_answers: 3, due_concepts: 2, due_soon: 5, reviewed_today: 1, totals: { again: 1, hard: 1, good: 5, easy: 1 },
  periods: [
    { start: '2026-12-13', end: '2026-12-13', ...none, again: 1, good: 5 },
    { start: '2026-12-14', end: '2026-12-14', ...none },
    { start: '2026-12-15', end: '2026-12-15', ...none, hard: 1, easy: 1 },
  ],
  attributes: [{ attribute: 'runtime', again: 1, hard: 1, good: 5, easy: 1 }],
  concepts: [
    { concept_id: 1, name: 'BFS', total: 2, due: 1, next_due: '2026-12-10', last_reviewed_at: new Date(2026, 11, 14, 22, 0).toISOString(), ...none, again: 1, good: 1 },
    { concept_id: 2, name: 'Heap', total: 1, due: 0, next_due: '2026-12-16', last_reviewed_at: new Date(2026, 11, 15, 8, 0).toISOString(), ...none, good: 4, hard: 1, easy: 1 },
    { concept_id: 3, name: 'Queue', total: 1, due: 0, next_due: '2026-12-20', last_reviewed_at: null, ...none },
  ],
};

function open(testCount = 2) {
  const handlers = { onTest: vi.fn(), onPreviewConcept: vi.fn(), onClose: vi.fn() };
  render(<ConceptDashboard testCount={testCount} {...handlers} />);
  return handlers;
}
const cells = (name: string) => within(screen.getByRole('row', { name: new RegExp(`^${name}`) })).getAllByRole('cell').map((cell) => cell.textContent);

beforeEach(() => {
  vi.useFakeTimers({ now, toFake: ['Date'] });
  vi.mocked(api.recallDashboard).mockReset().mockResolvedValue(report);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('ConceptDashboard', () => {
  it('reports what is due, each attribute, and each concept with the hardest first', async () => {
    const { onTest, onPreviewConcept, onClose } = open();
    expect((await screen.findByText('Answers due now')).nextSibling).toHaveTextContent('3');
    expect(screen.getByText('Answers reviewed').nextSibling).toHaveTextContent('8');
    expect(screen.getAllByText('Remembered')[0].nextSibling).toHaveTextContent('88%');
    expect(cells('runtime')).toEqual(['1', '1', '5', '1', '88%']);
    expect(cells('BFS')).toEqual(['1', '0', '1', '0', '50%', 'yesterday', 'now']); // last night is yesterday
    expect(cells('Heap')).toEqual(['0', '1', '4', '1', '100%', 'today', 'tomorrow']);
    expect(cells('Queue')).toEqual(['0', '0', '0', '0', '–', 'never', 'in 5 days']);

    fireEvent.click(screen.getByRole('button', { name: 'BFS' }));
    expect(onPreviewConcept).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole('button', { name: 'Test 2 concepts' }));
    expect(onTest).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('gives the numbers for a bar under the pointer or reached with the arrow keys', async () => {
    open(0);
    const chart = await screen.findByRole('group', { name: /Answers reviewed each day/ });
    expect(screen.queryByRole('button', { name: /^Test/ })).not.toBeInTheDocument(); // nothing due
    const line = () => document.querySelector('figcaption')!;
    expect(line()).toHaveTextContent('All, by dayAgain 1Hard 1Good 5Easy 1');
    const bars = screen.getAllByTestId('dashboard-bar');
    expect((bars[0].firstChild as HTMLElement).style.height).toBe('100%'); // 6 of 6
    fireEvent.mouseEnter(bars[0]);
    expect(line()).toHaveTextContent('12/13/2026Again 1Hard 0Good 5Easy 0');
    fireEvent.mouseLeave(chart);
    fireEvent.keyDown(chart, { key: 'ArrowLeft' }); // from the end
    expect(line()).toHaveTextContent('12/15/2026Again 0Hard 1Good 0Easy 1');
    fireEvent.keyDown(chart, { key: 'ArrowLeft' });
    expect(line()).toHaveTextContent('12/14/2026Again 0');
    fireEvent.blur(chart);
    expect(line()).toHaveTextContent('All, by day');
  });

  it('covers longer stretches, by the week, and says when there is nothing in them', async () => {
    open();
    await screen.findByText('Answers due now');
    expect(api.recallDashboard).toHaveBeenCalledWith(30);
    vi.mocked(api.recallDashboard).mockResolvedValueOnce({ ...report, days: 91, periods: [{ start: '2026-12-09', end: '2026-12-15', ...report.totals }] });
    fireEvent.click(screen.getByRole('button', { name: '3 months' }));
    expect(screen.getByText('Answers due now')).toBeInTheDocument(); // what was there stays while it loads
    fireEvent.mouseEnter(await waitFor(() => { const bars = screen.getAllByTestId('dashboard-bar'); expect(bars).toHaveLength(1); return bars[0]; }));
    expect(document.querySelector('figcaption')).toHaveTextContent('12/9 – 12/15/2026');
    expect(api.recallDashboard).toHaveBeenLastCalledWith(91);

    vi.mocked(api.recallDashboard).mockResolvedValueOnce({ ...report, days: 364, totals: none, attributes: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Year' }));
    expect(await screen.findByText('No reviews in these days.')).toBeInTheDocument();
    expect(screen.queryByText('By attribute')).not.toBeInTheDocument();
  });

  it('explains an empty dashboard, and a failed one', async () => {
    vi.mocked(api.recallDashboard).mockResolvedValueOnce({ ...report, concepts: [] });
    open();
    expect(await screen.findByText(/Nothing to report yet/)).toBeInTheDocument();
    cleanup();
    vi.mocked(api.recallDashboard).mockRejectedValueOnce(new Error('Could not reach the local API'));
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the local API');
  });
});
