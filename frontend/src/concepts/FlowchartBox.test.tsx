import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FlowchartDetail } from '../types';

vi.mock('../api/client', () => ({ api: { flowchart: vi.fn() } }));
vi.mock('../flowchart/FlowchartCanvas', () => ({ FlowchartCanvas: ({ detail, onSelectNode }: { detail: FlowchartDetail; onSelectNode: (id: number) => void }) => <div>{detail.flowchart.name} diagram{detail.nodes.map((node) => <button key={node.id} type="button" onClick={() => onSelectNode(node.id)}>{node.label}</button>)}</div> }));
import { api } from '../api/client';
import { FlowchartBox } from './FlowchartBox';

const chart = (id: number, name: string): FlowchartDetail => ({
  flowchart: { id, name, description: '', folder_id: null, sort_order: 0, node_count: 1, edge_count: 0, used_by_count: 0, created_at: '', updated_at: '' },
  nodes: [{ id: 1, flowchart_id: id, concept_id: null, concept_name: null, concept_description: null, label: 'Step', description: '', node_type: 'process', child_flowchart_id: null, child_flowchart_name: null, x: null, y: null }],
  edges: [],
});
const props = { flowchartId: 1, lineId: 'chart', revision: 'one', onEditLine: vi.fn() };
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('embedded flowcharts', () => {
  it('opens the line a step is written on, also for a later step chained on that line', async () => {
    const chained = chart(1, 'Process');
    chained.nodes = [{ ...chained.nodes[0], label: 'One', source_block_id: 'a' }, { ...chained.nodes[0], id: 2, label: 'Two', source_block_id: 'a#1' }];
    vi.mocked(api.flowchart).mockResolvedValueOnce(chained);
    render(<FlowchartBox {...props} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Two' }));
    expect(props.onEditLine).toHaveBeenLastCalledWith('a');
  });

  it('distinguishes loading and failed requests from an empty diagram, and retries', async () => {
    let fail!: (reason: Error) => void;
    vi.mocked(api.flowchart).mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
    render(<FlowchartBox {...props} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading flowchart');
    expect(screen.queryByText('No steps yet')).not.toBeInTheDocument();
    await act(async () => { fail(new Error('Backend unavailable')); });
    expect(screen.getByRole('alert')).toHaveTextContent('Backend unavailable');
    vi.mocked(api.flowchart).mockResolvedValueOnce(chart(1, 'Process'));
    fireEvent.click(screen.getByRole('button', { name: 'Retry flowchart' }));
    expect(await screen.findByText('Process diagram')).toBeInTheDocument();
  });

  it('does not display a previous chart or accept its late response after navigation', async () => {
    vi.mocked(api.flowchart).mockResolvedValueOnce(chart(1, 'First'));
    const { rerender } = render(<FlowchartBox {...props} />);
    await screen.findByText('First diagram');
    let finish!: (value: FlowchartDetail) => void;
    vi.mocked(api.flowchart).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    rerender(<FlowchartBox {...props} flowchartId={2} />);
    expect(screen.queryByText('First diagram')).not.toBeInTheDocument();
    vi.mocked(api.flowchart).mockResolvedValueOnce(chart(3, 'Third'));
    rerender(<FlowchartBox {...props} flowchartId={3} />);
    await screen.findByText('Third diagram');
    await act(async () => { finish(chart(2, 'Second')); });
    expect(screen.queryByText('Second diagram')).not.toBeInTheDocument();
    expect(screen.getByText('Third diagram')).toBeInTheDocument();
  });
});
