import assert from 'node:assert/strict';
import test from 'node:test';

import type { Board, Todo } from '../../../plugins/todo/core/model';
import { EMPTY_FILTERS, filterBoard } from '../plugins/todo-panel/client/filters';

const NAMES = new Map([['live', 'Tools']]);

/** Two tasks straddle local midnight. A third has no deadline. */
function createBoard(): Board {
  const first: Todo = {
    id: 'first',
    text: 'Review changes',
    projects: [{ id: 'live', name: 'Old' }],
    categories: ['work'],
    due: new Date(2026, 11, 15, 23, 59).getTime(),
    files: [],
    reminder: null,
    claimedUntil: 0,
    isNotified: false,
    isDone: false,
  };
  return {
    folder: '',
    categories: [{ id: 'work', name: 'Work' }],
    items: [
      first,
      { ...first, id: 'second', projects: ['Tools'], due: new Date(2026, 11, 16).getTime() },
      { ...first, id: 'third', projects: [{ id: 'gone', name: 'Tools' }], due: null, isDone: true },
    ],
  };
}

void test('completion and reopening move a task between tabs without losing the selected project', () => {
  const board = createBoard();
  const filters = { ...EMPTY_FILTERS, project: 'id:live' };
  for (const isDone of [false, true, false]) {
    board.items[0].isDone = isDone;
    assert.deepEqual(filterBoard(board, NAMES, filters, isDone).items, [board.items[0]]);
    assert.deepEqual(filterBoard(board, NAMES, filters, !isDone).items, []);
  }
});

void test('same-name live, legacy and disconnected tags stay independently selectable', () => {
  const board = createBoard();
  const options = filterBoard(board, NAMES, EMPTY_FILTERS, false).projects;
  assert.equal(new Set(options.values()).size, 3);
  for (const [index, project] of ['id:live', 'legacy:Tools', 'id:gone'].entries()) {
    const item = board.items[index];
    const filters = { ...EMPTY_FILTERS, project, text: ' tools ' };
    assert.deepEqual(filterBoard(board, NAMES, filters, item.isDone).items, [item]);
  }
});

void test('local day, text and both tags must all match', () => {
  const board = createBoard();
  const filters = { project: 'id:live', category: 'work', text: 'REVIEW', due: '2026-12-15' };
  const results = filterBoard(board, NAMES, filters, false);
  assert.deepEqual([...results.dates.keys()], ['2026-12-15', '2026-12-16', 'No due date']);
  assert.deepEqual(results.items, [board.items[0]]);
  for (const change of [{ category: 'other' }, { text: 'missing' }, { due: '2026-12-16' }, { project: 'id:gone' }]) {
    assert.deepEqual(filterBoard(board, NAMES, { ...filters, ...change }, false).items, []);
  }

  const undated = { ...EMPTY_FILTERS, text: '#work', due: 'No due date' };
  assert.deepEqual(filterBoard(board, NAMES, undated, true).items, [board.items[2]]);
  assert.deepEqual(filterBoard(board, NAMES, undated, false).items, []);
  assert.deepEqual(filterBoard(board, NAMES, EMPTY_FILTERS, false).items, board.items.slice(0, 2));
});
