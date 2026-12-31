// Opt in with the generated plugin's directory (including SDK dependencies) and the portable bin directory.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const GENERATED = process.env.ADF_TEST_GRAPH_PLUGIN;
const BIN = process.env.ADF_TEST_UCG_BIN;
const OPTIONS = { skip: !GENERATED || !BIN, timeout: 30000 };

test('abnormal exit closes stdin and discards delayed replies after replacement', OPTIONS, async (context) => {
  const { connect } = await import(pathToFileURL(join(GENERATED!, 'server/process.ts')).href);
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stdin: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: 1,
  });
  const mock = context.mock.method(childProcess, 'spawn', () => child);
  syncBuiltinESMExports();
  try {
    const output: unknown[] = [];
    let failures = 0;
    const channel = connect(
      { bin: BIN, root: GENERATED, database: 'unused', label: 'demo' },
      async (value: unknown) => { output.push(value); },
      () => { failures++; },
    );
    child.stdout.write(JSON.stringify({ type: 'ready', version: 1, label: 'demo', html: 'ucg.connect' }) + '\n');
    await new Promise((resolve) => setImmediate(resolve));
    const request = JSON.stringify({ type: 'request', id: 1, command: { op: 'init' } });
    assert.equal(channel.send(request), true);
    child.emit('close', 1);
    child.stdout.write(JSON.stringify({ type: 'result', id: 1, data: {} }) + '\n');
    assert.equal(child.stdin.writableEnded, true);
    assert.equal(channel.send(request), false);
    assert.equal(output.length, 1);
    assert.equal(failures, 1);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
});

test('check trusted workspace, missing DB, old installation and multiple choices', OPTIONS, async (context) => {
  const { choices, desktop, resolveTargets, verify } = await import(pathToFileURL(join(GENERATED!, 'server/targets.ts')).href);
  const root = mkdtempSync(join(tmpdir(), 'graph bindings '));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, 'worktree');
  mkdirSync(directory);
  const first = {
    bin: BIN,
    root: directory,
    database: join(root, 'missing.db'),
    label: 'first',
    workspace: 'demo',
    daemon: 'local',
    allowAuthenticatedReaders: true,
  };
  const second = { ...first, label: 'second' };
  const resolve = (entries: unknown[]) => resolveTargets(entries, 'local', 'demo', directory);
  assert.equal(resolve([first, second]).length, 2);
  assert.throws(() => resolve([first, first]), /mismatch/);
  const alternatives = [first, { ...first, database: join(root, 'another.db') }];
  const options = choices(resolveTargets(alternatives, 'local', 'demo', directory, true));
  assert.notEqual(options[0].selector, options[1].selector);
  assert.notEqual(options[0].selector, first.label);
  assert.equal(JSON.stringify(options).includes('graph bindings '), false);
  assert.throws(() => resolveTargets([first, first], 'local', 'demo', directory, true), /mismatch/);
  assert.equal(resolve([{ ...first, daemon: 'remote' }]).length, 0);
  assert.throws(() => resolve([{ ...first, root }]), /mismatch/);
  assert.throws(() => resolve([{ ...first, allowAuthenticatedReaders: false }]));
  assert.equal(await verify(first, context.signal), null);
  assert.throws(() => desktop({ ...first, bin: root }), /missingTool/);
  for (const application of ['ucg.exe', 'ucg-desktop.exe']) {
    writeFileSync(join(root, application), 'standalone-only', 'utf8');
  }
  assert.throws(() => desktop({ ...first, bin: root }), /old/);
});

test('open only rows of the latest search inside an exposed root, with a fixed editor', OPTIONS, async (context) => {
  const { editorArguments, installedEditors, searchedRows, sourceLocation } =
    await import(pathToFileURL(join(GENERATED!, 'server/editors.ts')).href);
  const { HOST_ACTION } = await import(pathToFileURL(join(GENERATED!, 'shared/contracts.ts')).href);
  const folder = mkdtempSync(join(tmpdir(), 'graph editors '));
  context.after(() => rmSync(folder, { recursive: true, force: true }));
  const [root, engine, outside] = ['project', 'engine', 'project-other'].map((name) => {
    const directory = join(folder, name);
    mkdirSync(directory);
    writeFileSync(join(directory, 'A #1.cpp'), 'void Run(){}', 'utf8');
    return directory;
  });
  const row = (directory: string, line: unknown = 3) => ({ path: join(directory, 'A #1.cpp').replaceAll('\\', '/'), line });
  const location = sourceLocation(row(root), { root });
  assert.deepEqual(location, { path: join(root, 'A #1.cpp'), line: 3 });
  assert.throws(() => sourceLocation(row(engine), { root }), /mismatch/);
  assert.equal(sourceLocation(row(engine), { root, engine: { label: 'Engine', root: engine } }).line, 3);
  assert.throws(() => sourceLocation(row(outside), { root }), /mismatch/);
  assert.throws(() => sourceLocation({ path: join(root, '../project-other/A #1.cpp'), line: 3 }, { root }), /mismatch/);
  symlinkSync(outside, join(root, 'link'), 'junction');
  assert.throws(() => sourceLocation(row(join(root, 'link')), { root }), /mismatch/);
  assert.throws(() => sourceLocation({ path: root, line: 3 }, { root }), /mismatch/);
  assert.throws(() => sourceLocation(row(join(root, 'missing')), { root }));
  for (const line of [0, 1.5, '3', undefined]) {
    assert.throws(() => sourceLocation({ ...row(root), line }, { root }), /invalid/);
  }

  const { path } = location;
  assert.deepEqual(editorArguments('code', location), ['--goto', path + ':3']);
  assert.deepEqual(editorArguments('rider', location), ['--line', '3', path]);
  assert.deepEqual(editorArguments('visual', location), ['/Edit', path, '/Command', 'Edit.Goto 3']);

  const rider = join(folder, 'JetBrains/JetBrains Rider 2026.2/bin');
  mkdirSync(rider, { recursive: true });
  mkdirSync(join(folder, 'JetBrains/Rider/bin'), { recursive: true });
  writeFileSync(join(rider, 'rider64.exe'), '', 'utf8');
  const editors = installedEditors({ ProgramFiles: folder, LOCALAPPDATA: folder });
  assert.deepEqual([...editors], [['rider', join(rider, 'rider64.exe')]]);

  const searched = searchedRows();
  assert.throws(() => searched.find(1, 0), /changedResults/);
  searched.observe({ op: 'search' }, { generation: 2, rows: ['first'] });
  searched.observe({ op: 'preview' }, { source: '' });
  assert.equal(searched.find(2, 0), 'first');
  assert.throws(() => searched.find(1, 0), /changedResults/);
  searched.observe({ op: 'search' }, { error: 'failed' });
  assert.throws(() => searched.find(2, 0), /changedResults/);

  const action = { type: 'editor', editor: 'code', generation: 2, id: 0 };
  assert.equal(HOST_ACTION.safeParse(action).success, true);
  assert.equal(HOST_ACTION.safeParse({ ...action, editor: 'cmd.exe' }).success, false);
  assert.equal(HOST_ACTION.safeParse({ ...action, path: 'C:/Windows/notepad.exe' }).success, false);
});

test('compare only with labels that index the exposed roots, on one row order', OPTIONS, async (context) => {
  const { baselines, comparableLabels, compare } = await import(pathToFileURL(join(GENERATED!, 'server/comparison.ts')).href);
  const { differenceColumns } = await import(pathToFileURL(join(GENERATED!, 'client/difference.ts')).href);
  const { HOST_ACTION } = await import(pathToFileURL(join(GENERATED!, 'shared/contracts.ts')).href);
  const folder = mkdtempSync(join(tmpdir(), 'graph comparison '));
  context.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10 }));
  const [root, outside, engine] = ['project', 'other', 'engine'].map((name) => {
    const directory = join(folder, name);
    mkdirSync(directory);
    return directory;
  });
  const database = join(folder, 'test.db');
  const ucg = (...args: string[]) => childProcess.execFileSync(join(BIN!, 'ucg.exe'), ['--db', database, ...args]);
  writeFileSync(join(outside, 'Demo.cpp'), 'void Private(){}', 'utf8');
  writeFileSync(join(root, 'Demo.cpp'),
    'void Leaf(){}\nvoid Old(){}\nvoid Run(){Leaf();Old();}\nvoid Start(){Run();}\nvoid Legacy(){Run();}\n', 'utf8');
  ucg('index', 'sample', root);
  ucg('freeze', 'sample', 'sample@before');
  ucg('index', 'private', outside);
  writeFileSync(join(root, 'Demo.cpp'),
    '\nvoid Leaf(){}\nvoid New(){}\nvoid Run(){Leaf();New();}\nvoid Start(){Run();}\nvoid Added(){Run();}\n', 'utf8');
  ucg('index', 'sample', root);

  const target = { bin: BIN, root, database, label: 'sample' };
  assert.deepEqual(await baselines(target, context.signal), ['sample@before']);
  await assert.rejects(compare(target, 'private', 'Run', context.signal), /mismatch/);
  await assert.rejects(compare(target, 'sample', 'Run', context.signal), /mismatch/);
  const report = await compare(target, 'sample@before', 'Run', context.signal);
  const names = (rows: { kind: string; left?: { name: string }; right?: { name: string } }[]) =>
    rows.map(({ kind, left, right }) => [kind, left?.name, right?.name]);
  const { columns, omitted } = differenceColumns(report, true);
  assert.deepEqual(names(columns.incoming), [
    ['not_found_on_right', 'Legacy', undefined], ['added', undefined, 'Added'], ['common', 'Start', 'Start'],
  ]);
  assert.deepEqual(names(columns.outgoing), [
    ['not_found_on_right', 'Old', undefined], ['added', undefined, 'New'], ['common', 'Leaf', 'Leaf'],
  ]);
  assert.equal(omitted, 0);
  // The line of the older side is either its own or absent, never the current one.
  assert.ok([undefined, null, 1].includes(columns.outgoing[2].left.line));
  assert.equal(columns.outgoing[2].right.line, 2);
  const changes = differenceColumns(report, false).columns;
  assert.equal(changes.incoming.length, 2);
  assert.equal(changes.focus.length, 1);

  const group = (items: unknown[] = [], count = items.length) => ({ items, count });
  const none = { added: group(), not_found_on_right: group(), candidates: group(), common: group() };
  const many = Array.from({ length: 200 }, (_, index) => ({ name: 'Added' + index }));
  const candidates = [{ name: 'Pair', side: 'left' }, { name: 'Pair', side: 'right' }, { name: 'Pair', side: 'right' }];
  const large = differenceColumns({
    symbol: none, callers: { ...none, added: group(many, 250) }, callees: { ...none, candidates: group(candidates) },
    related: { ...none, added: group([{ name: 'base: A' }, { name: 'derived: B' }]) },
  }, true);
  assert.equal(large.columns.incoming.length + large.omitted, 251);
  assert.deepEqual(names(large.columns.outgoing), [
    ['candidates', undefined, 'Pair'], ['candidates', 'Pair', 'Pair'], ['added', undefined, 'derived: B'],
  ]);

  const rows = [
    { label: 'sample', root, engine: 'UE', files: 1 },
    { label: 'plain', root, engine: null, files: 1 },
    { label: 'hidden', root, engine: 'Secret', files: 1 },
    { label: 'sample@before', root, engine: 'UE@before', files: 1, frozen: true },
    { label: 'UE', root: engine, engine: null, files: 1 },
    { label: 'UE@before', root: engine, engine: null, files: 1, frozen: true },
    { label: 'Secret', root: outside, engine: null, files: 1 },
  ];
  const approved = { ...target, engine: { label: 'UE', root: engine } };
  assert.deepEqual(comparableLabels(rows, approved), ['sample@before', 'plain']);
  assert.throws(() => comparableLabels(rows, target), /mismatch/);

  const action = { type: 'compare', request: 1, baseline: 'sample@before', name: 'Demo::Run' };
  assert.equal(HOST_ACTION.safeParse(action).success, true);
  assert.equal(HOST_ACTION.safeParse({ ...action, name: ' ' }).success, false);
  assert.equal(HOST_ACTION.safeParse({ ...action, database }).success, false);
});

test('two subscribers have independent pipes and revoked keys cannot address a new panel', OPTIONS, async (context) => {
  const { default: register } = await import(pathToFileURL(join(GENERATED!, 'index.server.ts')).href);
  const { lines } = await import(pathToFileURL(join(GENERATED!, 'shared/protocol.ts')).href);
  const { refresh } = await import(pathToFileURL(join(GENERATED!, 'server/targets.ts')).href);
  const root = mkdtempSync(join(tmpdir(), 'graph subscriptions '));
  const original = { ...process.env };
  context.after(() => {
    process.env = original;
    rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  });
  process.env.ADF_HOME = root;
  process.env.PASEO_HOME = root;
  mkdirSync(join(root, 'config'));
  writeFileSync(join(root, 'server-id'), 'local', 'utf8');
  const directory = join(root, 'demo');
  mkdirSync(directory);
  writeFileSync(join(directory, 'Demo.cpp'), 'void Run(){}', 'utf8');
  const entry = {
    daemon: 'local',
    workspace: 'demo',
    root: directory,
    bin: BIN,
    database: join(root, 'test.db'),
    label: 'sample',
    allowAuthenticatedReaders: true,
    allowIndex: true,
  };
  await refresh(entry, context.signal);
  writeFileSync(join(root, 'config/unreal-code-graph.json'), JSON.stringify([entry]), 'utf8');
  const handlers = new Map<string, CallableFunction>();
  const stop = register({
    handle(contract: { name: string }, handle: CallableFunction) {
      handlers.set(contract.name, handle);
    },
  });
  const watch = handlers.get('graph.watch')!;
  const send = handlers.get('graph.send')!;
  const scope = { workspace: 'demo', panel: 'same-tab-id', target: 'sample' };
  const workspace = { id: 'demo', workspaceDirectory: directory };
  const paseo = { workspaces: { ref: () => ({ refresh: async () => workspace }) } };
  async function subscribe(receive?: (data: Record<string, unknown>) => void) {
    const controller = new AbortController();
    const ready = Promise.withResolvers<void>();
    const result = Promise.withResolvers<void>();
    let key = '';
    let replies = 0;
    const snapshots: Record<string, unknown>[] = [];
    const comparisons: Record<string, unknown>[] = [];
    const compared = Promise.withResolvers<void>();
    const push = lines((data: Record<string, unknown>) => {
      if (data.type === 'history') {
        snapshots.push(data);
      }
      if (data.type === 'binding') {
        key = String(data.key);
      }
      if (data.type === 'ready') {
        assert.equal(data.dataOnly, true);
        assert.equal(data.html, undefined);
        ready.resolve();
      }
      if (data.type === 'comparison') {
        comparisons.push(data);
        compared.resolve();
      }
      if (data.type === 'result') {
        replies++;
        receive?.(data);
        result.resolve();
      }
    });
    await watch(scope, { paseo, signal: controller.signal, push });
    await ready.promise;
    return { controller, key, snapshots, comparisons, compared: compared.promise, result: result.promise, count: () => replies };
  }
  try {
    const [first, second] = await Promise.all([subscribe(), subscribe()]);
    assert.notEqual(first.key, second.key);
    const line = JSON.stringify({ type: 'request', id: 1, command: { op: 'init' } });
    const request = { ...scope, line, key: first.key };
    assert.equal(send({ ...request, key: '0'.repeat(64) }), false);
    assert.equal(send({ ...request, panel: 'other' }), false);
    assert.equal(send({ ...request, workspace: 'other' }), false);
    assert.equal(send(request), true);
    await first.result;
    assert.equal(first.count(), 1);
    assert.equal(second.count(), 0);
    const comparison = { type: 'compare', request: 7, baseline: 'other', name: 'Run' };
    assert.equal(send({ ...request, line: JSON.stringify(comparison) }), true);
    await first.compared;
    assert.deepEqual(first.comparisons, [{ type: 'comparison', request: 7, hasFailed: true }]);
    assert.equal(second.comparisons.length, 0);
    first.controller.abort();
    assert.equal(send({ ...request, line: 'index' }), false);
    assert.equal(send({ ...request, key: second.key }), true);
    await second.result;
    assert.equal(second.count(), 1);

    // Use a separate subscription to exercise native navigation through the real process.
    const { nativeBridge } = await import(pathToFileURL(join(GENERATED!, 'client/native.ts')).href);
    let step = Promise.withResolvers<Record<string, unknown>>();
    let reference;
    const third = await subscribe((data) => mobile.receive(data));
    const mobile = nativeBridge('sample', undefined,
      async (line: string) => send({ ...scope, line, key: third.key }),
      (value: unknown) => { reference = value; },
      (view: Record<string, unknown>) => {
        if (!view.pending) {
          step.resolve(view);
        }
      }, () => {});
    try {
      mobile.open({ name: 'Run' });
      const result = await step.promise;
      assert.equal(result.count, 1);
      assert.ok(result.graph);
      step = Promise.withResolvers();
      mobile.select(0);
      const preview = await step.promise;
      assert.match(String(preview.source), /void Run/);
      assert.equal(reference, null);
      const latest = second.snapshots.at(-1)!;
      assert.equal(latest.remote, true);
      assert.equal(latest.moved, true);
      assert.equal(third.snapshots.at(-1)?.remote, false);
      assert.equal((latest.position as { name: string }).name, 'Run');
      assert.doesNotMatch(JSON.stringify(latest), /void Run|parameters|source"|generation/);

      // A new device restores the same verified row without publishing it again.
      const restored = Promise.withResolvers<Record<string, unknown>>();
      const fourth = await subscribe((data) => follower.receive(data));
      const before = second.snapshots.length;
      const follower = nativeBridge('sample', undefined,
        async (line: string) => send({ ...scope, line, key: fourth.key }),
        (value: unknown) => assert.equal(value, null),
        (view: Record<string, unknown>) => {
          if (!view.pending) {
            restored.resolve(view);
          }
        }, () => {});
      try {
        assert.deepEqual(fourth.snapshots[0].position, latest.position);
        follower.open(fourth.snapshots[0].position, true);
        assert.equal((await restored.promise).source, preview.source);
        assert.equal(second.snapshots.length, before);
      } finally {
        follower.close();
        fourth.controller.abort();
      }
      step = Promise.withResolvers();
      mobile.review();
      await step.promise;
      assert.equal(reference?.name, 'Run');
      step = Promise.withResolvers();
      mobile.activity();
      assert.deepEqual((await step.promise).events, []);
      assert.equal(send({ ...scope, key: first.key, line: 'clear-history' }), false);
      assert.equal(send({ ...scope, key: third.key, line: 'clear-history' }), true);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(second.snapshots.at(-1)?.cleared, true);
      assert.deepEqual(second.snapshots.at(-1)?.items, []);
      assert.equal(second.snapshots.at(-1)?.position, undefined);
    } finally {
      mobile.close();
      third.controller.abort();
    }
  } finally {
    stop();
  }
});
