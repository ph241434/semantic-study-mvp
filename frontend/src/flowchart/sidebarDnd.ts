import type { Flowchart, KnowledgeEntry } from '../types';

/** A persisted reorganization of the sidebar. `position` is the index among the destination's items of the same
 * kind, not counting the moved item; null appends. */
export type SidebarMove =
  | { kind: 'flowchart'; id: number; folderId: number | null; position: number | null }
  | { kind: 'folder'; id: number; parentId: number | null; position: number | null };

export type DragItem = { kind: 'flowchart' | 'folder'; id: number };
export type DropTarget = { kind: 'root' } | { kind: 'folder'; id: number } | { kind: 'flowchart'; id: number };
export type DropZone = 'before' | 'into' | 'after';

/** `noop` = allowed in principle but the item is already there; `invalid` = never allowed. */
export type DropResolution = { valid: true; move: SidebarMove; zone: DropZone } | { valid: false; reason: 'noop' | 'invalid' };

const byOrder = <T extends { sort_order: number; id: number }>(a: T, b: T) => a.sort_order - b.sort_order || a.id - b.id;
const NOOP: DropResolution = { valid: false, reason: 'noop' };
const INVALID: DropResolution = { valid: false, reason: 'invalid' };

function folderIds(entries: KnowledgeEntry[]): Set<number> {
  return new Set(entries.filter((entry) => entry.entry_type === 'folder').map((entry) => entry.id));
}

/** The folder a flowchart is shown in: its folder_id, or null (unfiled) when that folder does not exist. */
function shownFolderId(flowchart: Flowchart, known: Set<number>): number | null {
  return flowchart.folder_id !== null && known.has(flowchart.folder_id) ? flowchart.folder_id : null;
}

/** True when `folderId` is `ancestorId` itself or sits anywhere beneath it. */
export function isDescendantFolder(entries: KnowledgeEntry[], folderId: number, ancestorId: number): boolean {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const seen = new Set<number>();
  let current: number | null = folderId;
  while (current !== null && !seen.has(current)) {
    if (current === ancestorId) return true;
    seen.add(current);
    current = byId.get(current)?.parent_id ?? null;
  }
  return false;
}

/** Index to insert at, among `siblings` with the dragged item removed; `noop` when that is where it already is. */
function slot<T extends { id: number }>(siblings: T[], dragId: number, targetId: number, zone: DropZone): { position: number; noop: boolean } {
  const rest = siblings.filter((item) => item.id !== dragId);
  const index = rest.findIndex((item) => item.id === targetId);
  const position = zone === 'after' ? index + 1 : index;
  return { position, noop: siblings.findIndex((item) => item.id === dragId) === position };
}

/** Decides what dropping `drag` on `target` would do. The backend enforces the same rules again. */
export function resolveDrop(drag: DragItem, target: DropTarget, zone: DropZone, entries: KnowledgeEntry[], flowcharts: Flowchart[]): DropResolution {
  const known = folderIds(entries);

  if (drag.kind === 'flowchart') {
    const dragged = flowcharts.find((item) => item.id === drag.id);
    if (!dragged) return INVALID;
    const home = shownFolderId(dragged, known);
    if (target.kind === 'root' || target.kind === 'folder') {
      const folderId = target.kind === 'folder' ? target.id : null;
      if (folderId !== null && !known.has(folderId)) return INVALID;
      if (home === folderId) return NOOP;
      return { valid: true, zone: 'into', move: { kind: 'flowchart', id: drag.id, folderId, position: null } };
    }
    const over = flowcharts.find((item) => item.id === target.id);
    if (!over) return INVALID;
    if (over.id === drag.id) return NOOP;
    const folderId = shownFolderId(over, known);
    const side = zone === 'after' ? 'after' : 'before';
    const siblings = flowcharts.filter((item) => shownFolderId(item, known) === folderId).sort(byOrder);
    const { position, noop } = slot(siblings, drag.id, over.id, side);
    if (noop) return NOOP;
    return { valid: true, zone: side, move: { kind: 'flowchart', id: drag.id, folderId, position } };
  }

  const dragged = entries.find((entry) => entry.id === drag.id && entry.entry_type === 'folder');
  if (!dragged) return INVALID;
  if (target.kind === 'flowchart') return INVALID;
  if (target.kind === 'root') {
    if (dragged.parent_id === null) return NOOP;
    return { valid: true, zone: 'into', move: { kind: 'folder', id: drag.id, parentId: null, position: null } };
  }
  const over = entries.find((entry) => entry.id === target.id && entry.entry_type === 'folder');
  if (!over) return INVALID;
  if (over.id === drag.id) return NOOP;
  if (isDescendantFolder(entries, over.id, drag.id)) return INVALID;
  if (zone === 'into') {
    if (dragged.parent_id === over.id) return NOOP;
    return { valid: true, zone, move: { kind: 'folder', id: drag.id, parentId: over.id, position: null } };
  }
  const siblings = entries.filter((entry) => entry.entry_type === 'folder' && entry.parent_id === over.parent_id).sort(byOrder);
  const { position, noop } = slot(siblings, drag.id, over.id, zone);
  if (noop) return NOOP;
  return { valid: true, zone, move: { kind: 'folder', id: drag.id, parentId: over.parent_id, position } };
}

/** The flowchart list as it will look once `move` is saved (same numbering the backend applies). */
export function applyFlowchartMove(flowcharts: Flowchart[], move: Extract<SidebarMove, { kind: 'flowchart' }>): Flowchart[] {
  const moved = flowcharts.find((item) => item.id === move.id);
  if (!moved) return flowcharts;
  const siblings = flowcharts.filter((item) => item.folder_id === move.folderId && item.id !== move.id).sort(byOrder);
  siblings.splice(move.position === null ? siblings.length : Math.min(move.position, siblings.length), 0, moved);
  const order = new Map(siblings.map((item, index) => [item.id, index]));
  return flowcharts.map((item) => {
    const sortOrder = order.get(item.id);
    if (sortOrder === undefined) return item;
    const folderId = item.id === move.id ? move.folderId : item.folder_id;
    return item.sort_order === sortOrder && item.folder_id === folderId ? item : { ...item, folder_id: folderId, sort_order: sortOrder };
  });
}

/** The entry list as it will look once `move` is saved. Concept files under the same parent keep their relative
 * order and are renumbered together with the folders, exactly as the backend does. */
export function applyFolderMove(entries: KnowledgeEntry[], move: Extract<SidebarMove, { kind: 'folder' }>): KnowledgeEntry[] {
  const moved = entries.find((entry) => entry.id === move.id);
  if (!moved) return entries;
  const siblings = entries.filter((entry) => entry.parent_id === move.parentId && entry.id !== move.id).sort(byOrder);
  const folderSlots = siblings.flatMap((entry, index) => (entry.entry_type === 'folder' ? [index] : []));
  const insertAt =
    move.position === null || move.position >= folderSlots.length
      ? folderSlots.length
        ? folderSlots[folderSlots.length - 1] + 1
        : siblings.length
      : folderSlots[move.position];
  siblings.splice(insertAt, 0, moved);
  const order = new Map(siblings.map((entry, index) => [entry.id, index]));
  return entries.map((entry) => {
    const sortOrder = order.get(entry.id);
    if (sortOrder === undefined) return entry;
    const parentId = entry.id === move.id ? move.parentId : entry.parent_id;
    return entry.sort_order === sortOrder && entry.parent_id === parentId ? entry : { ...entry, parent_id: parentId, sort_order: sortOrder };
  });
}
