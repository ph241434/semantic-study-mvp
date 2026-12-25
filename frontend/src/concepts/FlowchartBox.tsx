import { useEffect, useMemo, useState } from 'react';

import { api } from '../api/client';
import { FlowchartCanvas } from '../flowchart/FlowchartCanvas';
import { createViewStateStore } from '../flowchart/viewStateStore';
import { stepLine } from '../notes/outline';
import type { FlowchartDetail } from '../types';

const noop = () => {};

/**
 * A flowchart written on a concept page, drawn in a box under its /flowchart line. The text is the only way to change
 * it: clicking a step opens that step's line, clicking elsewhere opens the /flowchart line. Open shows it full size.
 */
export function FlowchartBox({ flowchartId, lineId, revision, onEditLine, onOpen }: {
  flowchartId: number | null;
  /** The /flowchart line. */
  lineId: string;
  /** Changes when the page was saved, so the drawing follows the text. */
  revision: string;
  onEditLine: (blockId: string) => void;
  onOpen?: (flowchartId: number) => void;
}) {
  const [detail, setDetail] = useState<FlowchartDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const viewStates = useMemo(() => createViewStateStore(), []);
  useEffect(() => {
    setError(null);
    if (flowchartId === null) { setDetail(null); setLoading(false); return undefined; }
    let active = true;
    setLoading(true);
    api.flowchart(flowchartId)
      .then((next) => { if (active) setDetail(next); })
      .catch((err) => { if (active) setError(err instanceof Error ? err.message : 'Could not load the flowchart'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [flowchartId, revision, attempt]);
  // A response from the previous chart must never appear under this chart's text.
  const current = detail?.flowchart.id === flowchartId ? detail : null;
  const steps = current?.nodes.length ?? 0;
  return (
    // Taller for more steps, so the drawing stays readable without zooming.
    <div className="flow-box" role="listitem" aria-label={current ? `Flowchart: ${current.flowchart.name}` : 'Flowchart'} data-testid="flowchart-box"
      style={{ height: steps ? Math.min(640, Math.max(240, 140 + steps * 62)) : 72 }}>
      {error ? <div className="flow-box-empty" role="alert"><span>{error}</span><button type="button" className="flow-btn" onClick={() => setAttempt((value) => value + 1)}>Retry flowchart</button></div>
      : current && steps > 0 ? (
        <FlowchartCanvas
          detail={current}
          viewStates={viewStates}
          layoutRevision={0}
          selectedNodeId={null}
          selectedEdgeId={null}
          editingNodeId={null}
          onSelectNode={(nodeId) => onEditLine(stepLine(current.nodes.find((node) => node.id === nodeId)?.source_block_id ?? lineId))}
          onSelectEdge={() => onEditLine(lineId)}
          onClearSelection={() => onEditLine(lineId)}
          onOpenDetail={noop}
          onNodeMoved={noop}
          onConnect={noop}
          onRenameNode={noop}
          onCancelEditNode={noop}
          readOnly
        />
      ) : loading ? <div className="flow-box-empty" role="status">Loading flowchart…</div> : (
        <button type="button" className="flow-box-empty" onClick={() => onEditLine(lineId)}>No steps yet</button>
      )}
      {!error && current && steps > 0 && onOpen && (
        <button type="button" className="flow-box-open" onClick={() => onOpen(current.flowchart.id)}>Open</button>
      )}
    </div>
  );
}
