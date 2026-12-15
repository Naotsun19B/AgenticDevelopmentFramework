import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { localDeadline, resolveProject, type Draft } from '../core/model';
import { createStore, folders } from '../core/store';

function fixture(context: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'todo-'));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  const store = createStore(home);
  const add = (fields: Partial<Draft>) => store.dispatch({
    kind: 'add', text: 'Review', due: null, reminder: null,
    projects: [], categories: [], links: [], uploads: [], ...fields,
  }).items[0];
  return { home, store, add };
}

test('two frontends share category edits, retaining tasks and project tags', (context) => {
  const { home, store, add } = fixture(context);
  const other = createStore(home);
  const [{ id }] = other.dispatch({ kind: 'category', name: 'Work' }).categories;
  add({ categories: [id], projects: [' A ', 'A', 'B'] });
  assert.throws(() => other.dispatch({ kind: 'category', name: ' work ' }));
  other.dispatch({ kind: 'category', id, name: 'Office' });
  const state = store.dispatch({ kind: 'read' });
  assert.equal(state.categories[0].name, 'Office');
  assert.deepEqual(state.items[0].categories, [id]);
  const [item] = other.dispatch({ kind: 'removeCategory', id }).items;
  assert.deepEqual(item.categories, []);
  assert.deepEqual(item.projects, ['A', 'B']);
  assert.throws(() => add({ categories: [id] }));
});

test('project identity survives rename, removal and a same-name replacement', (context) => {
  const { home, add } = fixture(context);
  const original = { id: 'one', name: 'Tools' };
  const other = { id: 'two', name: 'Tools' };
  add({ projects: [original, original, other, 'Legacy'] });
  const [saved] = createStore(home).dispatch({ kind: 'read' }).items;
  assert.deepEqual(saved.projects, [original, other, 'Legacy']);

  const names = new Map([['one', 'Renamed'], ['two', 'Tools'], ['three', 'Legacy']]);
  const [first, second, legacy] = saved.projects;
  assert.deepEqual(resolveProject(first, names), { name: 'Renamed', isDisconnected: false });
  names.delete('one');
  assert.deepEqual(resolveProject(first, names), { name: 'Tools', isDisconnected: true });
  assert.deepEqual(resolveProject(second, names), { name: 'Tools', isDisconnected: false });
  assert.deepEqual(resolveProject(legacy, names), { name: 'Legacy', isDisconnected: true });
  names.set('one', 'Restored');
  assert.deepEqual(resolveProject(first, names), { name: 'Restored', isDisconnected: false });
});

test('category edits preserve colors and project colors survive a restart', (context) => {
  const { home, store, add } = fixture(context);
  const color = '#3d7ea6';
  const [{ id }] = store.dispatch({ kind: 'category', name: 'Pending', color }).categories;
  const tag = { id: 'tools', name: 'Tools', color };
  add({ projects: [tag], categories: [id] });
  store.dispatch({ kind: 'category', id, name: 'Review' });
  const state = createStore(home).dispatch({ kind: 'read' });
  assert.equal(state.categories[0].color, color);
  assert.deepEqual(state.items[0].projects, [tag]);
  const changed = store.dispatch({ kind: 'category', id, name: 'Review', color: '#388068' });
  assert.equal(changed.categories[0].color, '#388068');
  assert.deepEqual(changed.items[0].categories, [id]);
  assert.throws(() => store.dispatch({ kind: 'category', id, name: 'Review', color: 'bad' }));
});

test('copies preserve bytes and never overwrite names or the linked original', (context) => {
  const { home, store, add } = fixture(context);
  const folder = join(home, 'copies');
  store.dispatch({ kind: 'folder', folder });
  assert.ok(folders(home).includes(folder));
  const source = join(home, 'file.txt');
  writeFileSync(source, 'original', 'utf8');
  const file = { name: 'file.txt', data: 'AP8=' };
  const item = add({ links: [source], uploads: [file, file] });
  const [link, first, second] = item.files;
  assert.equal(link.path, source);
  assert.equal(link.isCopy, false);
  assert.notEqual(first.path, second.path);
  assert.deepEqual(readFileSync(first.path), Buffer.from([0, 255]));
  assert.throws(() => add({ uploads: [file, { ...file, name: '../bad' }] }));
  assert.throws(() => add({ links: ['relative'] }));
  assert.equal(readdirSync(folder).length, 2);
  store.dispatch({ kind: 'folder', folder: home });
  store.dispatch({ kind: 'delete', id: item.id });
  assert.equal(readFileSync(source, 'utf8'), 'original');
  assert.equal(readdirSync(folder).length, 2);
});

test('reminders ignore completed and silent tasks, retry rate limits and survive restart', async (context) => {
  const { home, store, add } = fixture(context);
  const times = { due: 100, reminder: 90 };
  const finished = add(times);
  store.dispatch({ kind: 'done', id: finished.id, isDone: true });
  add({ due: 100 });
  const pending = add(times);
  const deliveries: string[] = [];
  await store.remind(async () => assert.fail('Early'), 89);
  await store.remind(async () => false, 90);
  await store.remind(async (item) => {
    deliveries.push(item.id);
    await createStore(home).remind(async () => assert.fail('Already claimed'), 101);
    return true;
  }, 100);
  await createStore(home).remind(async () => assert.fail('Already delivered'), 100000);
  assert.deepEqual(deliveries, [pending.id]);
});

void test('edits preserve order, completion and retained copies across restarts', (context) => {
  const { home, store, add } = fixture(context);
  const upload = { name: 'one.txt', data: 'YQ==' };
  const original = add({ uploads: [upload, upload] });
  const latest = add({ text: 'Latest' });
  store.dispatch({ kind: 'done', id: original.id, isDone: true });
  const [removed, kept] = original.files;
  const command = {
    kind: 'edit' as const, id: original.id, text: ' Updated ', due: null, reminder: null,
    categories: [], projects: ['Legacy'], links: [], uploads: [upload], retainedCopies: [kept.path],
  };
  assert.throws(() => store.dispatch({ ...command, text: ' ' }));
  assert.throws(() => store.dispatch({ ...command, id: 'missing' }));
  assert.deepEqual(store.dispatch({ kind: 'read' }).items[1], { ...original, isDone: true });
  store.dispatch(command);
  const { items } = createStore(home).dispatch({ kind: 'read' });
  assert.equal(items.length, 2);
  assert.deepEqual(items[0], latest);
  assert.deepEqual(items[1].files[0], kept);
  assert.equal(items[1].files.length, 2);
  assert.equal(readFileSync(items[1].files[1].path, 'utf8'), 'a');
  assert.equal(readFileSync(removed.path, 'utf8'), 'a');
  assert.deepEqual(items[1], {
    ...original, text: 'Updated', projects: ['Legacy'], isDone: true, files: items[1].files,
  });
});

void test('only rescheduling re-arms a delivered reminder', async (context) => {
  const { store, add } = fixture(context);
  const original = add({ due: 100, reminder: 100 });
  await store.remind(async () => true, 100);
  const command = {
    kind: 'edit' as const, id: original.id, text: 'Edited', due: 100, reminder: 100,
    projects: [], categories: [], links: [], uploads: [], retainedCopies: [],
  };
  assert.equal(store.dispatch(command).items[0].isNotified, true);
  assert.equal(store.dispatch({ ...command, due: 200, reminder: 200 }).items[0].isNotified, false);
  const deliveries: string[] = [];
  await store.remind(async (item) => {
    deliveries.push(item.text);
    return true;
  }, 200);
  assert.deepEqual(deliveries, ['Edited']);
});

test('local deadline rejects calendar rollover', () => {
  assert.equal(localDeadline(''), null);
  assert.equal(localDeadline('2028-02-29 12:30'), new Date(2028, 1, 29, 12, 30).getTime());
  assert.throws(() => localDeadline('2027-02-29 12:30'));
});
