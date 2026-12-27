import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const GENERATED = mkdtempSync(join(tmpdir(), 'code-graph-'));
after(() => rmSync(GENERATED, { recursive: true, force: true }));
const TOOL = fileURLToPath(new URL('../tools/lay_out_plugins.py', import.meta.url));
execFileSync(process.env.ADF_TEST_PYTHON || 'python', [TOOL, GENERATED]);
const ROOT = join(GENERATED, 'unreal-code-graph');
const { lines, requestLine } = await import(pathToFileURL(join(ROOT, 'shared/protocol.ts')).href);
const { selection, draft, once } = await import(pathToFileURL(join(ROOT, 'client/reference.ts')).href);
const SEARCH = { op: 'search', name: 'Run', mode: 'declarations', label: 'demo' };
const FACT = {
  label: 'demo',
  origin: 'demo',
  version: 1,
  kind: 'function',
  name: 'Run',
  resolution: 'candidate',
  path: 'Source/Run.cpp',
  line: 5,
  column: 7,
  hash: 'a'.repeat(64),
};
const SHARE = { type: 'share', reference: { ...FACT, lookup: { name: 'Run', mode: 'declarations' } } };

test('join a split UTF-8 character and multiple lines, rejecting oversized traffic', () => {
  const messages: unknown[] = [];
  const consume = lines((value: unknown) => messages.push(value));
  const bytes = Buffer.from('{"name":"型"}\n{"id":4}\n');
  consume(bytes.subarray(0, 10));
  consume(bytes.subarray(10));
  assert.deepEqual(messages, [{ name: '型' }, { id: 4 }]);
  assert.throws(() => consume('x'.repeat(8388609)));
  const line = (command: unknown) => requestLine({ type: 'request', id: 1, command }, 'demo');
  const remaining = 32768 - Buffer.byteLength(line(SEARCH));
  assert.equal(Buffer.byteLength(line({ ...SEARCH, name: 'Run' + 'x'.repeat(remaining) })), 32768);
  assert.throws(() => line({ ...SEARCH, name: '型'.repeat(12000) }));
  assert.throws(() => line({ ...SEARCH, label: 'other' }));
  assert.throws(() => line({ op: 'index' }));
  assert.throws(() => requestLine({ type: 'request', command: SEARCH, id: 1.5 }, 'demo'));
});

test('a selection cannot share without its own fresh reference, nor after cancellation or a new search', () => {
  const current = selection('demo');
  const other = selection('demo');
  current.response(SEARCH, {});
  current.response({ op: 'preview' }, { reference: FACT });
  assert.equal(current.accept({ ...SHARE, type: 'selected' }), null);
  assert.throws(() => current.accept(SHARE));
  current.response({ op: 'reference' }, FACT);
  assert.throws(() => other.accept(SHARE));
  assert.throws(() => current.accept({ ...SHARE, reference: { ...SHARE.reference, column: 9 } }));
  assert.throws(() => current.accept({ ...SHARE, reference: { ...SHARE.reference, label: 'other' } }));
  assert.deepEqual(current.accept(SHARE), SHARE.reference);
  assert.throws(() => current.accept(SHARE));
  current.response({ op: 'reference' }, FACT);
  current.accept({ type: 'selected', reference: null });
  assert.throws(() => current.accept(SHARE));
  current.response(SEARCH, {});
  current.response({ op: 'reference' }, FACT);
  assert.throws(() => current.accept(SHARE));
});

test('format only portable fields, excluding source and private lookup data', () => {
  const result = draft({ ...SHARE.reference, source: 'private', database: '/secret', configuration: 'secret' }, true);
  assert.match(result, /Source\/Run.cpp 5:7/);
  assert.match(result, /候補/);
  assert.doesNotMatch(result, /private|secret|lookup|aaaa/);
  for (const path of ['../private', '/root', 'D:/Source', 'x\ntext', '<script>', 'x'.repeat(513)]) {
    assert.throws(() => draft({ ...FACT, path }, false));
  }
});

test('only a confirmed destination receives a single edit, keeping text and attachments', () => {
  const composer = {
    prompt: 'existing',
    attachments: ['image'],
    setPrompt(value: string) {
      this.prompt = value;
    },
  };
  const resolve = () => [composer];
  const cancelled = once('text', () => false);
  assert.throws(() => cancelled(resolve));
  const submit = once('text', () => true);
  assert.throws(() => submit(() => []));
  assert.throws(() => submit(() => [composer, composer]));
  assert.equal(composer.prompt, 'existing');
  submit(resolve);
  assert.throws(() => submit(resolve));
  assert.equal(composer.prompt, 'existing\n\ntext');
  assert.deepEqual(composer.attachments, ['image']);
});
