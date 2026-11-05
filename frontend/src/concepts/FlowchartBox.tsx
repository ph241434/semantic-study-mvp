import { useEffect, useMemo, useState } from 'react';

import { api } from '../api/client';
import { FlowchartCanvas } from '../flowchart/FlowchartCanvas';
import { createViewStateStore } from '../flowchart/viewStateStore';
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
  const viewStates = useMemo(() => createViewStateStore(), []);
  useEffect(() => {
    if (flowchartId === null) { setDetail(null); return undefined; }
    let active = true;
    api.flowchart(flowchartId).then((next) => { if (active) setDetail(next); }).catch(() => undefined);
    return () => { active = false; };
  }, [flowchartId, revision]);
  const steps = detail?.nodes.length ?? 0;
  return (
    // Taller for more steps, so the drawing stays readable without zooming.
    <div className="flow-box" role="listitem" aria-label={detail ? `Flowchart: ${detail.flowchart.name}` : 'Flowchart'} data-testid="flowchart-box"
      style={{ height: steps ? Math.min(640, Math.max(240, 140 + steps * 62)) : 72 }}>
      {detail && steps > 0 ? (
        <FlowchartCanvas
          detail={detail}
          viewStates={viewStates}
          layoutRevision={0}
          selectedNodeId={null}
          selectedEdgeId={null}
          editingNodeId={null}
          onSelectNode={(nodeId) => onEditLine(detail.nodes.find((node) => node.id === nodeId)?.source_block_id ?? lineId)}
          onSelectEdge={() => onEditLine(lineId)}
          onClearSelection={() => onEditLine(lineId)}
          onOpenDetail={noop}
          onNodeMoved={noop}
          onConnect={noop}
          onRenameNode={noop}
          onCancelEditNode={noop}
          readOnly
        />
      ) : (
        <button type="button" className="flow-box-empty" onClick={() => onEditLine(lineId)}>No steps yet</button>
      )}
      {detail && steps > 0 && onOpen && (
        <button type="button" className="flow-box-open" onClick={() => onOpen(detail.flowchart.id)}>Open</button>
      )}
    </div>
  );
}
