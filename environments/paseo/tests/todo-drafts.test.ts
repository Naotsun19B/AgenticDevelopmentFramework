import assert from 'node:assert/strict';
import test from 'node:test';

import { localDeadline, type Todo } from '../../../plugins/todo/core/model';
import { draftFor, editDraft } from '../plugins/todo-panel/client/drafts';

void test('editing preloads the card without changing the shared new task draft', () => {
  const shared = draftFor('host');
  shared.update({ text: 'Unsubmitted' });
  const due = localDeadline('2028-02-29 09:05');
  const copy = { name: 'copy', path: '/copy', isCopy: true };
  const item: Todo = {
    id: 'task', text: 'Original', projects: ['Legacy', { id: 'gone', name: 'Tools' }], categories: ['work'],
    files: [{ name: 'source', path: '/source', isCopy: false }, copy],
    due, reminder: due, isNotified: true, isDone: true, claimedUntil: 0,
  };
  const draft = editDraft(item);
  assert.deepEqual(draft.snapshot(), {
    text: item.text, projects: item.projects, selected: item.categories, deadline: '2028-02-29 09:05',
    shouldNotify: true, links: '/source', copies: [copy], uploads: [], pendingReads: 0, error: '',
  });
  draft.update({ text: 'Changed', copies: [] });
  assert.equal(editDraft(item).snapshot().text, 'Original');
  assert.equal(shared.snapshot().text, 'Unsubmitted');
});
