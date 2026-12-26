import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RecallReviewItem } from '../types';

vi.mock('../api/client', () => ({ api: { recallReviewList: vi.fn() } }));

import { api } from '../api/client';
import { needLevel, RecallReviewList, timeAgo } from './RecallReviewList';

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();

function item(id: number, name: string, extra: Partial<RecallReviewItem>): RecallReviewItem {
  return { flowchart_id: id, name, need: 0, due: false, due_steps: 0, seen_steps: 1, total_steps: 1, last_seen_at: daysAgo(0), concepts: [], ...extra };
}

describe('RecallReviewList', () => {
  it('formats how long ago a flowchart was seen and labels the need', () => {
    const now = Date.parse('2026-11-03T12:00:00Z');
    expect(timeAgo('2026-11-03T08:00:00Z', now)).toBe('today');
    expect(timeAgo('2026-11-02T08:00:00Z', now)).toBe('yesterday');
    expect(timeAgo('2026-10-29T12:00:00Z', now)).toBe('5 days ago');
    expect(timeAgo('2026-10-13T12:00:00Z', now)).toBe('3 weeks ago');
    expect(timeAgo('2026-08-01T12:00:00Z', now)).toBe('3 months ago');
    expect([needLevel(0.8), needLevel(0.3), needLevel(0.1)]).toEqual(['High', 'Medium', 'Low']);
  });

  it('lists studied flowcharts in the order given, due or not, and keeps never-opened ones apart', async () => {
    vi.mocked(api.recallReviewList).mockResolvedValue([
      item(1, 'Never opened', { need: 1, seen_steps: 0, last_seen_at: null, total_steps: 3 }),
      item(2, 'Stale', { need: 0.81, due: true, due_steps: 2, total_steps: 2, seen_steps: 2, last_seen_at: daysAgo(9), concepts: [{ id: 7, name: 'Graphs' }] }),
      item(3, 'Fading', { need: 0.37, due_steps: 1, total_steps: 4, seen_steps: 3, last_seen_at: daysAgo(2) }),
      item(4, 'Fresh', { need: 0.02 }),
    ]);
    const handlers = { onClose: vi.fn(), onOpenFlowchart: vi.fn(), onOpenConcept: vi.fn(), onTest: vi.fn(), onRemove: vi.fn(async () => undefined) };
    render(<RecallReviewList {...handlers} />);

    const rows = await screen.findAllByTestId('recall-review-row');
    expect(rows.map((row) => within(row).getAllByRole('button')[0].textContent)).toEqual(['Stale', 'Fading', 'Fresh']);
    expect(within(rows[0]).getByText('Due')).toBeInTheDocument();
    expect(within(rows[1]).queryByText('Due')).not.toBeInTheDocument();
    expect(within(rows[0]).getByRole('meter', { name: 'Review need: High' })).toHaveAttribute('aria-valuenow', '81');
    expect(within(rows[1]).getByRole('meter', { name: 'Review need: Medium' })).toBeInTheDocument();
    expect(rows[1]).toHaveTextContent('Last seen 2 days ago · 1 of 4 steps due · 1 never seen');
    expect(screen.getByRole('list', { name: 'Flowcharts not opened yet' })).toHaveTextContent('Never opened3 steps');

    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Graphs' }));
    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Test Fading' }));
    fireEvent.click(within(rows[2]).getByRole('button', { name: 'Fresh' }));
    expect(handlers.onOpenConcept).toHaveBeenCalledWith(7);
    expect(handlers.onTest).toHaveBeenCalledWith(3);
    expect(handlers.onOpenFlowchart).toHaveBeenCalledWith(4);

    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Remove Fading from recall' }));
    await waitFor(() => expect(screen.getAllByTestId('recall-review-row')).toHaveLength(2));
    expect(handlers.onRemove).toHaveBeenCalledWith(3);
    expect(screen.queryByText('Fading')).not.toBeInTheDocument();
  });

  it('starts empty until flowcharts are added, and keeps a failed removal in the list', async () => {
    vi.mocked(api.recallReviewList).mockResolvedValue([]);
    const props = { onClose: vi.fn(), onOpenFlowchart: vi.fn(), onOpenConcept: vi.fn(), onTest: vi.fn(), onRemove: vi.fn() };
    const view = render(<RecallReviewList {...props} />);
    expect(await screen.findByText(/No flowcharts in recall yet/)).toHaveTextContent('Recall › Add this flowchart to recall');
    view.unmount();

    vi.mocked(api.recallReviewList).mockResolvedValue([item(1, 'Just added', { need: 1, seen_steps: 0, last_seen_at: null })]);
    props.onRemove.mockRejectedValue(new Error('Offline'));
    render(<RecallReviewList {...props} />);
    const unopened = await screen.findByRole('list', { name: 'Flowcharts not opened yet' });
    expect(unopened.closest('details')).toHaveAttribute('open'); // nothing studied yet, so it is shown expanded
    expect(screen.queryByTestId('recall-review-row')).not.toBeInTheDocument();
    fireEvent.click(within(unopened).getByRole('button', { name: 'Remove Just added from recall' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline');
    expect(within(unopened).getByText('Just added')).toBeInTheDocument();
  });
});
