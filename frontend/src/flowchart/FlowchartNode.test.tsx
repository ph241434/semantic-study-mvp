import '@testing-library/jest-dom/vitest';
import { ReactFlowProvider } from '@xyflow/react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FlowNodeData, RecallNodeState } from './flowAdapter';
import { FlowchartNode } from './FlowchartNode';

afterEach(cleanup);

function renderNode(recall?: { state: RecallNodeState; onAnswer: (knew: boolean) => void }) {
  const data: FlowNodeData = { label: 'Verify signature', nodeType: 'process', hasChild: true, conceptName: 'Signatures', width: 160, height: 56, recall };
  const props = { id: 'n1', data, selected: false, type: 'flow', dragging: false, zIndex: 0, isConnectable: true, positionAbsoluteX: 0, positionAbsoluteY: 0 } as any;
  return render(<ReactFlowProvider><FlowchartNode {...props} /></ReactFlowProvider>);
}

describe('FlowchartNode in memory recall', () => {
  it('shows only a question mark for a hidden step', () => {
    renderNode({ state: 'hidden', onAnswer: vi.fn() });
    expect(screen.getByLabelText('Hidden step')).toHaveTextContent('?');
    expect(screen.queryByText('Verify signature')).not.toBeInTheDocument();
    expect(screen.queryByText(/Signatures/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('flow-node-child')).not.toBeInTheDocument();
  });

  it('reveals the label with knew / did not know answers once clicked', () => {
    const onAnswer = vi.fn();
    renderNode({ state: 'pending', onAnswer });
    expect(screen.getByText('Verify signature')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Knew it' }));
    fireEvent.click(screen.getByRole('button', { name: "Didn't know" }));
    expect(onAnswer.mock.calls).toEqual([[true], [false]]);
  });

  it('renders normally outside recall', () => {
    renderNode();
    expect(screen.getByText('Verify signature')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Knew it' })).not.toBeInTheDocument();
  });
});
