import { describe, expect, it } from 'vitest';

import type { Flowchart, KnowledgeEntry } from '../types';
import { applyFlowchartMove, applyFolderMove, isDescendantFolder, resolveDrop } from './sidebarDnd';

function folder(id: number, name: string, parentId: number | null, sortOrder: number): KnowledgeEntry {
  return { id, parent_id: parentId, name, entry_type: 'folder', concept_id: null, sort_order: sortOrder };
}

function conceptFile(id: number, name: string, parentId: number | null, sortOrder: number): KnowledgeEntry {
  return { id, parent_id: parentId, name, entry_type: 'concept', concept_id: id * 10, sort_order: sortOrder };
}

function flowchart(id: number, name: string, folderId: number | null, sortOrder: number): Flowchart {
  return { id, name, description: '', folder_id: folderId, sort_order: sortOrder, node_count: 0, edge_count: 0, used_by_count: 0, created_at: '', updated_at: '' };
}

// Algorithms(1) > Sorting(3) > Quick(4);  Security(2);  a concept file sits next to Sorting.
const entries = [folder(1, 'Algorithms', null, 0), folder(2, 'Security', null, 1), folder(3, 'Sorting', 1, 0), folder(4, 'Quick', 3, 0), conceptFile(5, 'Big O', 1, 1)];
// Sorting holds A, B, C in that order; D is unfiled.
const flowcharts = [flowchart(10, 'A', 3, 0), flowchart(11, 'B', 3, 1), flowchart(12, 'C', 3, 2), flowchart(13, 'D', null, 0)];

const names = (list: { name: string }[]) => list.map((item) => item.name);
const inFolder = (list: Flowchart[], folderId: number | null) =>
  names(list.filter((item) => item.folder_id === folderId).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id));
const foldersIn = (list: KnowledgeEntry[], parentId: number | null) =>
  names(list.filter((entry) => entry.parent_id === parentId).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id));

describe('resolveDrop: flowcharts', () => {
  it('moves a flowchart into a folder, or out to the root', () => {
    expect(resolveDrop({ kind: 'flowchart', id: 13 }, { kind: 'folder', id: 2 }, 'into', entries, flowcharts)).toEqual({
      valid: true,
      zone: 'into',
      move: { kind: 'flowchart', id: 13, folderId: 2, position: null },
    });
    expect(resolveDrop({ kind: 'flowchart', id: 10 }, { kind: 'root' }, 'into', entries, flowcharts)).toEqual({
      valid: true,
      zone: 'into',
      move: { kind: 'flowchart', id: 10, folderId: null, position: null },
    });
  });

  it('inserts before or after another flowchart, counting positions without the dragged one', () => {
    const drop = (dragId: number, overId: number, zone: 'before' | 'after') =>
      resolveDrop({ kind: 'flowchart', id: dragId }, { kind: 'flowchart', id: overId }, zone, entries, flowcharts);
    expect(drop(12, 10, 'before')).toMatchObject({ valid: true, move: { folderId: 3, position: 0 } });
    expect(drop(10, 12, 'after')).toMatchObject({ valid: true, move: { folderId: 3, position: 2 } });
    expect(drop(13, 11, 'after')).toMatchObject({ valid: true, move: { folderId: 3, position: 2 } }); // from another folder
    expect(drop(10, 13, 'before')).toMatchObject({ valid: true, move: { folderId: null, position: 0 } });
  });

  it('treats a drop that would change nothing as a no-op, not as a move', () => {
    const noop = { valid: false, reason: 'noop' };
    expect(resolveDrop({ kind: 'flowchart', id: 10 }, { kind: 'folder', id: 3 }, 'into', entries, flowcharts)).toEqual(noop);
    expect(resolveDrop({ kind: 'flowchart', id: 13 }, { kind: 'root' }, 'into', entries, flowcharts)).toEqual(noop);
    expect(resolveDrop({ kind: 'flowchart', id: 10 }, { kind: 'flowchart', id: 10 }, 'before', entries, flowcharts)).toEqual(noop);
    expect(resolveDrop({ kind: 'flowchart', id: 10 }, { kind: 'flowchart', id: 11 }, 'before', entries, flowcharts)).toEqual(noop);
    expect(resolveDrop({ kind: 'flowchart', id: 11 }, { kind: 'flowchart', id: 10 }, 'after', entries, flowcharts)).toEqual(noop);
  });
});

describe('resolveDrop: folders', () => {
  it('nests a folder, moves it to the root, and reorders it among its siblings', () => {
    expect(resolveDrop({ kind: 'folder', id: 2 }, { kind: 'folder', id: 3 }, 'into', entries, flowcharts)).toMatchObject({
      valid: true,
      move: { kind: 'folder', id: 2, parentId: 3, position: null },
    });
    expect(resolveDrop({ kind: 'folder', id: 4 }, { kind: 'root' }, 'into', entries, flowcharts)).toMatchObject({
      valid: true,
      move: { kind: 'folder', id: 4, parentId: null, position: null },
    });
    expect(resolveDrop({ kind: 'folder', id: 2 }, { kind: 'folder', id: 1 }, 'before', entries, flowcharts)).toMatchObject({
      valid: true,
      zone: 'before',
      move: { parentId: null, position: 0 },
    });
    // Dropping beside a nested folder adopts that folder's parent.
    expect(resolveDrop({ kind: 'folder', id: 2 }, { kind: 'folder', id: 3 }, 'after', entries, flowcharts)).toMatchObject({
      valid: true,
      move: { parentId: 1, position: 1 },
    });
  });

  it('rejects a folder dropped on itself, a descendant, or a flowchart', () => {
    const invalid = { valid: false, reason: 'invalid' };
    expect(resolveDrop({ kind: 'folder', id: 1 }, { kind: 'folder', id: 3 }, 'into', entries, flowcharts)).toEqual(invalid);
    expect(resolveDrop({ kind: 'folder', id: 1 }, { kind: 'folder', id: 4 }, 'before', entries, flowcharts)).toEqual(invalid);
    expect(resolveDrop({ kind: 'folder', id: 1 }, { kind: 'flowchart', id: 10 }, 'before', entries, flowcharts)).toEqual(invalid);
    expect(resolveDrop({ kind: 'folder', id: 1 }, { kind: 'folder', id: 1 }, 'into', entries, flowcharts)).toEqual({ valid: false, reason: 'noop' });
    expect(resolveDrop({ kind: 'folder', id: 3 }, { kind: 'folder', id: 1 }, 'into', entries, flowcharts)).toEqual({ valid: false, reason: 'noop' });
    expect(resolveDrop({ kind: 'folder', id: 1 }, { kind: 'root' }, 'into', entries, flowcharts)).toEqual({ valid: false, reason: 'noop' });
  });

  it('knows which folders sit beneath another', () => {
    expect(isDescendantFolder(entries, 4, 1)).toBe(true);
    expect(isDescendantFolder(entries, 1, 1)).toBe(true);
    expect(isDescendantFolder(entries, 1, 4)).toBe(false);
    expect(isDescendantFolder(entries, 2, 1)).toBe(false);
  });
});

describe('optimistic updates match what the backend will save', () => {
  it('reorders flowcharts with unique, contiguous positions and leaves other folders alone', () => {
    const next = applyFlowchartMove(flowcharts, { kind: 'flowchart', id: 12, folderId: 3, position: 0 });
    expect(inFolder(next, 3)).toEqual(['C', 'A', 'B']);
    expect(next.filter((item) => item.folder_id === 3).map((item) => item.sort_order).sort()).toEqual([0, 1, 2]);
    expect(next[3]).toBe(flowcharts[3]); // untouched rows keep their identity
  });

  it('moves a flowchart between folders and appends when no position is given', () => {
    const next = applyFlowchartMove(flowcharts, { kind: 'flowchart', id: 13, folderId: 3, position: null });
    expect(inFolder(next, 3)).toEqual(['A', 'B', 'C', 'D']);
    expect(inFolder(next, null)).toEqual([]);
    expect(next).toHaveLength(flowcharts.length);
  });

  it('moves and reorders folders, keeping concept files of the same parent in place', () => {
    const nested = applyFolderMove(entries, { kind: 'folder', id: 2, parentId: 1, position: 0 });
    expect(foldersIn(nested, 1)).toEqual(['Security', 'Sorting', 'Big O']);
    expect(foldersIn(nested, null)).toEqual(['Algorithms']);

    const appended = applyFolderMove(entries, { kind: 'folder', id: 2, parentId: 1, position: null });
    expect(foldersIn(appended, 1)).toEqual(['Sorting', 'Security', 'Big O']); // after the last folder, before concept files

    const toRoot = applyFolderMove(entries, { kind: 'folder', id: 4, parentId: null, position: 1 });
    expect(foldersIn(toRoot, null)).toEqual(['Algorithms', 'Quick', 'Security']);
    expect(toRoot).toHaveLength(entries.length);
  });
});
