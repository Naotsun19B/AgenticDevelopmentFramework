import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const GENERATED = process.env.ADF_TEST_GRAPH_PLUGIN;
const BIN = process.env.ADF_TEST_UCG_BIN;

test('local Windows registration, discovery, editing and removal', {
  skip: process.platform !== 'win32' || !GENERATED || !BIN,
  timeout: 60000,
}, async (context) => {
  const moduleUrl = (file: string): string => pathToFileURL(join(GENERATED!, file)).href;
  const { configure, editor } = await import(moduleUrl('server/setup.ts'));
  const { bindings } = await import(moduleUrl('server/targets.ts'));
  const { DIALOG } = await import(moduleUrl('server/dialog.ts'));
  const root = mkdtempSync(join(tmpdir(), 'graph setup '));
  const original = { ...process.env };
  const spawn = childProcess.spawn;
  let actions = '';
  // Drive the real form controls without presenting a window or altering production scripts.
  const mock = context.mock.method(childProcess, 'spawn', (program: string, args: string[], options: object) => {
    if (args.includes('-EncodedCommand')) {
      const script = DIALOG.replace('$form.Show()\n$form.Hide()\n[void]$form.ShowDialog()', actions);
      return spawn(program, [...args.slice(0, -1), Buffer.from(script, 'utf16le').toString('base64')], {
        ...options, stdio: ['pipe', 'pipe', 'ignore'],
      });
    }
    return spawn(program, args, options);
  });
  syncBuiltinESMExports();
  context.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
    process.env = original;
    rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  });
  process.env.ADF_HOME = root;
  process.env.PASEO_HOME = root;
  process.env.TEST_BIN = BIN;
  writeFileSync(join(root, 'server-id'), 'isolated', 'utf8');
  const directory = join(root, 'デモ project');
  mkdirSync(directory);
  writeFileSync(join(directory, 'Demo.cpp'), 'void Run(){}', 'utf8');
  const database = join(root, 'demo.db');
  process.env.TEST_DB = database;
  const run = () => configure('demo', directory, context.signal);
  actions = '$cancel.PerformClick()';
  assert.equal(await run(), 'cancel');
  assert.deepEqual(bindings('demo', directory), []);
  const stale = editor('demo', directory, context.signal);
  actions = [
    '$folder.Text = $env:TEST_BIN',
    '$database.Text = $env:TEST_DB',
    '$script:isNew = $true',
    '$trust.Checked = $true',
    "Invoke-Registration 'test'",
    "if (!$save.Enabled) { throw $status.Text }",
    "$labels.Text = 'Demo'",
    "Invoke-Registration 'save'",
    "if (Test-Path -LiteralPath $env:TEST_DB) { throw 'missing consent' }",
    '$readers.Checked = $true',
    "Invoke-Registration 'save'",
  ].join('\n');
  assert.equal(await run(), 'saved');
  assert.equal(bindings('demo', directory)[0].allowIndex, false);
  assert.deepEqual(bindings('other', directory), []);
  const request = {
    previous: 'Demo', bin: BIN, database, label: 'Demo', action: 'remove',
    readers: false, updates: false, create: false, engineRoot: '', engineLabel: '',
  };
  await assert.rejects(stale.submit(request), /changed/);
  actions = [
    '$entries.SelectedIndex = 1',
    '$trust.Checked = $true',
    "Invoke-Registration 'test'",
    "if ($labels.Text -ne 'Demo') { throw $status.Text }",
    '$updates.Checked = $readers.Checked = $true',
    "Invoke-Registration 'save'",
  ].join('\n');
  assert.equal(await run(), 'saved');
  assert.equal(bindings('demo', directory)[0].allowIndex, true);
  actions = "$entries.SelectedIndex = 1\nInvoke-Registration 'remove'";
  assert.equal(await run(), 'saved');
  assert.deepEqual(bindings('demo', directory), []);
  assert.equal(existsSync(database), true);

  const { inlineSetup } = await import(moduleUrl('server/approval.ts'));
  const { ACTION } = await import(moduleUrl('shared/contracts.ts'));
  const test = { kind: 'test', executable: join(BIN!, 'ucg.exe'), database, create: false };
  assert.equal(ACTION.safeParse(test).success, true);
  assert.equal(ACTION.safeParse({ ...test, executable: '../ucg.exe' }).success, false);
  let approval = '';
  const propose = inlineSetup(async () => approval);
  const invoke = (action: object) => propose('demo', directory, action, context.signal);
  assert.equal(await invoke(test), 'cancel');
  approval = 'approved';
  const probe = await invoke(test);
  assert.deepEqual(probe.rows, [{ label: 'Demo', engine: '' }]);
  const save = {
    kind: 'save', ticket: probe.ticket, label: 'Demo', readers: true, previous: '', engine: false, updates: false,
  };
  assert.equal(await propose('other', directory, save, context.signal), 'expired');
  assert.equal(await invoke({ ...save, label: 'Other' }), 'mismatch');
  approval = '';
  assert.equal(await invoke(save), 'cancel');
  assert.deepEqual(bindings('demo', directory), []);
  approval = 'approved';
  assert.equal(await invoke(save), 'saved');
  assert.equal(await invoke(save), 'expired');
  assert.equal(bindings('demo', directory)[0].database, database);
});
