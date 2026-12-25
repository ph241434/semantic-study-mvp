import type { FlowEdgeType, FlowNodeType } from '../types';

/** How a node type is drawn. Shape, border and label carry the type; colour only reinforces it. */
export type NodeShape = 'terminal' | 'rectangle' | 'diamond' | 'parallelogram' | 'subprocess' | 'hexagon' | 'document';

export type NodeVisual = {
  shape: NodeShape;
  label: string;
  /** Fill / outline: a colour from the palette in index.css, which has a dark and a light value. A small palette: teal terminals, slate process, amber decision, green data flow, violet detail/external. */
  fill: string;
  stroke: string;
  /** Extra room around the text so it stays inside the shape (diamonds waste the corners). */
  padX: number;
  padY: number;
  minWidth: number;
  minHeight: number;
  maxTextWidth: number;
};

export const NODE_VISUALS: Record<FlowNodeType, NodeVisual> = {
  start: { shape: 'terminal', label: 'Start', fill: 'var(--flow-start-fill)', stroke: 'var(--flow-start-line)', padX: 36, padY: 18, minWidth: 104, minHeight: 38, maxTextWidth: 130 },
  end: { shape: 'terminal', label: 'End', fill: 'var(--flow-start-fill)', stroke: 'var(--flow-start-line)', padX: 36, padY: 18, minWidth: 104, minHeight: 38, maxTextWidth: 130 },
  process: { shape: 'rectangle', label: 'Process', fill: 'var(--flow-process-fill)', stroke: 'var(--flow-process-line)', padX: 32, padY: 22, minWidth: 128, minHeight: 44, maxTextWidth: 150 },
  decision: { shape: 'diamond', label: 'Decision', fill: 'var(--flow-decision-fill)', stroke: 'var(--flow-decision-line)', padX: 76, padY: 48, minWidth: 148, minHeight: 78, maxTextWidth: 96 },
  input_output: { shape: 'parallelogram', label: 'Input / output', fill: 'var(--flow-io-fill)', stroke: 'var(--flow-io-line)', padX: 56, padY: 22, minWidth: 144, minHeight: 44, maxTextWidth: 130 },
  subprocess: { shape: 'subprocess', label: 'Subprocess', fill: 'var(--flow-sub-fill)', stroke: 'var(--flow-sub-line)', padX: 44, padY: 24, minWidth: 140, minHeight: 48, maxTextWidth: 140 },
  external_system: { shape: 'hexagon', label: 'External system', fill: 'var(--flow-external-fill)', stroke: 'var(--flow-external-line)', padX: 52, padY: 26, minWidth: 148, minHeight: 52, maxTextWidth: 120 },
  data: { shape: 'document', label: 'Data / artifact', fill: 'var(--flow-data-fill)', stroke: 'var(--flow-data-line)', padX: 40, padY: 22, minWidth: 128, minHeight: 44, maxTextWidth: 130 },
};

export const FLOW_NODE_TYPES = Object.keys(NODE_VISUALS) as FlowNodeType[];
export const FLOW_EDGE_TYPES: FlowEdgeType[] = ['normal', 'yes', 'no', 'success', 'failure', 'retry'];

export function nodeVisual(type: string): NodeVisual {
  return NODE_VISUALS[type as FlowNodeType] ?? NODE_VISUALS.process;
}

export type EdgeVisual = { color: string; dashed: boolean };

/** Process edges. Semantic relationships are a different concept and get their own (secondary) style. */
export const EDGE_VISUALS: Record<FlowEdgeType | 'semantic', EdgeVisual> = {
  normal: { color: 'var(--flow-arrow)', dashed: false },
  yes: { color: 'var(--flow-arrow-yes)', dashed: false },
  success: { color: 'var(--flow-arrow-yes)', dashed: false },
  no: { color: 'var(--flow-arrow-no)', dashed: false },
  failure: { color: 'var(--flow-arrow-no)', dashed: false },
  retry: { color: 'var(--flow-arrow-retry)', dashed: true },
  // Reserved for a later "show semantic relationships" overlay; never drawn by default.
  semantic: { color: 'var(--flow-arrow-semantic)', dashed: true },
};

export function edgeVisual(type: string): EdgeVisual {
  return EDGE_VISUALS[type as FlowEdgeType | 'semantic'] ?? EDGE_VISUALS.normal;
}

const CHAR_WIDTH = 7.2;
const LINE_HEIGHT = 17;

/** Deterministic box size from the label, so layout can run before anything is measured. */
export function estimateNodeSize(label: string, type: string): { width: number; height: number } {
  const visual = nodeVisual(type);
  const textWidth = Math.min(visual.maxTextWidth, Math.max(1, label.length) * CHAR_WIDTH);
  const lines = Math.max(1, Math.ceil((label.length * CHAR_WIDTH) / visual.maxTextWidth));
  return {
    width: Math.max(visual.minWidth, Math.ceil(textWidth + visual.padX)),
    height: Math.max(visual.minHeight, lines * LINE_HEIGHT + visual.padY),
  };
}

// --- semantic zoom (level of detail) -------------------------------------------------------------------------------

export type LodLevel = 'low' | 'normal' | 'high';

export const LOD_LOW_BELOW = 0.55;
export const LOD_HIGH_ABOVE = 1.35;

export function lodForZoom(zoom: number): LodLevel {
  if (zoom < LOD_LOW_BELOW) return 'low';
  if (zoom > LOD_HIGH_ABOVE) return 'high';
  return 'normal';
}

export const GRID_SIZE = 28;
