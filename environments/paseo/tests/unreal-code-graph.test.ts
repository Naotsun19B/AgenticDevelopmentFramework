import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const GENERATED = mkdtempSync(join(tmpdir(), 'code-graph-'));
after(() => rmSync(GENERATED, { recursive: true, force: true }));
const TOOL = fileURLToPath(new URL('../tools/lay_out_plugins.py', import.meta.url));
execFileSync(process.env.ADF_TEST_PYTHON || 'python', [TOOL, GENERATED]);
const ROOT = join(GENERATED, 'unreal-code-graph');

const { hasSetup } = await import(pathToFileURL(join(ROOT, 'server/skill.ts')).href);

const { lines, requestLine } = await import(pathToFileURL(join(ROOT, 'shared/protocol.ts')).href);
const { selection, draft, once, sameWorkspacePath } = await import(pathToFileURL(join(ROOT, 'client/reference.ts')).href);
const { nativeBridge } = await import(pathToFileURL(join(ROOT, 'client/native.ts')).href);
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

// Load modules before registering the first test: cleanup starts once every registered test has ended.
// Opt in with a directory containing esbuild, playwright-core, react, react-dom and react-native-web.
const BROWSER_MODULES = process.env.ADF_TEST_GRAPH_WEB_MODULES;
test('preview rows keep their baseline, selection and sticky gutter under zoom', { skip: !BROWSER_MODULES }, async () => {
  const requireModule = createRequire(join(BROWSER_MODULES!, 'preview.cjs'));
  const { chromium } = requireModule('playwright-core');
  const { buildSync } = requireModule('esbuild');
  const source = Array.from({ length: 30 }, (_, index) => {
    const prefix = (index === 12 ? '> ' : '  ') + (24 + index) + '  ';
    if (index === 11) {
      return prefix;
    }
    if (index === 12) {
      return prefix + '\tvirtual void Execute(int a);';
    }
    return prefix + (index === 14 ? '// ' + 'long'.repeat(80) : '\tint Value' + index + ';');
  }).join('\n');
  const preview = {
    rows: [{ name: 'Execute', line: 36, path: 'Demo.h' }],
    selected: 0,
    count: 1,
    source,
    lookup: { name: 'Execute' },
  };
  const bundle = buildSync({
    stdin: {
      resolveDir: join(ROOT, 'client'),
      loader: 'tsx',
      contents: `
        import { Graph } from './graph';
        import { createRoot } from 'react-dom/client';
        const view = ${JSON.stringify(preview)};
        createRoot(document.getElementById('root')).render(
          <Graph view={view} colors={{surface0:'#12141b'}} marks={new Map()} />
        );
      `,
    },
    bundle: true,
    write: false,
    alias: { 'react-native': 'react-native-web' },
    nodePaths: [BROWSER_MODULES],
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  }).outputFiles[0].text;
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    // Simulate nested text with a taller line box than the surrounding host.
    await page.setContent('<style>span{line-height:22px!important}</style><div id="root" style="display:flex;width:720px;height:760px"></div>');
    await page.addScriptTag({ content: bundle });
    await page.getByText('Value10', { exact: true }).waitFor();
    for (const zoom of [1, 1.25, 1.5]) {
      const result = await page.evaluate((scale: number) => {
        document.body.style.zoom = String(scale);
        const token = (text: string) => Array.from(document.querySelectorAll('*'))
          .find((element) => !element.children.length && element.textContent === text)!;
        const range = document.createRange();
        const center = (element: Element) => {
          range.selectNodeContents(element);
          const bounds = range.getBoundingClientRect();
          return bounds.y + bounds.height / 2;
        };
        const number = token('36');
        const symbol = token('virtual').parentElement!.querySelectorAll('span');
        const execute = Array.from(symbol).find((element) => element.textContent === 'Execute')!;
        const offset = center(execute) - center(number);
        const row = number.parentElement!;
        const bounds = row.getBoundingClientRect();
        const stripe = center(execute) - bounds.y - bounds.height / 2;
        range.setStartBefore(token('Value10'));
        range.setEndAfter(token('Value13'));
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        let scroll = row;
        while (scroll && !['scroll', 'auto'].includes(getComputedStyle(scroll).overflowX)) {
          scroll = scroll.parentElement!;
        }
        const left = number.getBoundingClientRect().left;
        scroll.scrollLeft = 150;
        const shift = number.getBoundingClientRect().left - left;
        const distance = scroll.scrollLeft;
        scroll.scrollLeft = 0;
        return {
          offset, stripe, distance, shift, text: selection.toString(),
          highlight: getComputedStyle(row).backgroundColor,
          keyword: getComputedStyle(token('virtual')).color,
        };
      }, zoom);
      assert.ok(Math.abs(result.offset) <= 1 && Math.abs(result.stripe) <= 1, JSON.stringify(result));
      assert.equal(result.highlight, 'rgb(35, 38, 54)');
      assert.equal(result.keyword, 'rgb(199, 146, 234)');
      assert.equal(result.text, 'Value10;\n\n\tvirtual void Execute(int a);\n\tint Value13');
      assert.ok(result.distance > 100);
      assert.equal(result.shift, 0);
    }
  } finally {
    await browser.close();
  }
});

test('a restored declaration can be stale at a different hash and line while the definition remains usable', () => {
  let request;
  let view;
  const bridge = nativeBridge('demo', undefined, async (line) => {
    request = JSON.parse(line);
    return true;
  }, () => {}, (next) => { view = next; }, () => {});
  const respond = (data) => bridge.receive({ id: request.id, data });
  const original = { ...FACT, line: 36, definition: false, parameters: '(int a)', qualifiers: 'override' };
  const uri = draft(original, false, true).split('\n').at(-1) + '&identity=name.signature..decl.binding';
  const header = { ...original, line: 37, stale: true, hash: 'b'.repeat(64) };
  const body = { ...FACT, line: 100, definition: true, parameters: '(\n int a\n)' };
  const link = draft(body, false, true).split('\n').at(-1) + '&identity=name.other..def.binding';
  const definition = { ...body, link };
  const search = (rows, reference = { resolution: 'candidates' }) =>
    respond({ rows, count: rows.length, status: { kind: 'multiple', reference }, generation: 1 });
  for (const other of [{ name: 'Another::Run' }, { parameters: '(float a)' }, { definition: true }]) {
    bridge.open({ name: uri });
    search([definition, { ...header, ...other }]);
    assert.equal(view.status, 'candidates');
    assert.equal(request.command.op, 'search');
  }
  bridge.open({ name: uri });
  search([definition, header, { ...header, line: 50 }]);
  assert.equal(view.status, 'candidates');
  bridge.open({ name: link });
  search([definition, header], { resolution: 'exact', linked_match: 0 });
  assert.equal(request.command.id, 0);
  respond({ reference: body, source: 'definition' });
  assert.equal(view.source, 'definition');
  bridge.open({ name: uri });
  search([definition, header]);
  assert.equal(view.status, 'stale');
  assert.equal(view.selected, undefined);
  assert.equal(view.retryLink, uri);
  bridge.open({ name: view.retryLink }, true);
  assert.equal(request.command.link, uri);
  search([definition, original], { resolution: 'exact', linked_match: 1 });
  assert.equal(request.command.id, 1);
  respond({ reference: original, source: 'declaration' });
  assert.equal(view.reference.line, 36);
  assert.equal(view.source, 'declaration');
  bridge.close();
});

test('share multiline C++ templates without weakening destination or path checks', () => {
  const result = draft({ ...FACT, return: 'TArray<FString>', parameters: '(\n\tconst TSet<FString>& Names,\r\n int Index)' }, false);
  assert.ok(result.includes('TArray\\<FString\\> Run ( const TSet\\<FString\\>& Names, int Index)'));
  assert.throws(() => draft({ ...FACT, parameters: '<script>' }, false));
  assert.throws(() => draft({ ...FACT, path: '../File.cpp' }, false));
  assert.equal(sameWorkspacePath('f:\\Work\\Demo', 'F:/Work/Demo'), true);
  assert.equal(sameWorkspacePath('F:/Work/Demo', 'F:/Work/Other'), false);
  assert.equal(sameWorkspacePath('/var/A', '/var/a'), false);
  assert.equal(sameWorkspacePath(undefined, '/var/a'), false);
});

test('native selection requires fresh evidence and isolates activity from management', () => {
  let request;
  let view;
  let shared;
  const bridge = nativeBridge('demo', undefined, async (line) => {
    request = JSON.parse(line);
    return true;
  }, (value) => { shared = value; }, (value) => { view = value; }, () => {});
  const respond = (data) => bridge.receive({ id: request.id, data });
  bridge.open({ name: 'Run' });
  assert.deepEqual(request.command, SEARCH);
  respond({ status: { kind: 'candidate' }, generation: 2, rows: [FACT], count: 1 });
  bridge.select(0);
  assert.equal(request.command.generation, 2);
  respond({ reference: FACT, source: 'example' });
  assert.equal(view.source, 'example');
  assert.equal(shared, null);
  bridge.review();
  respond(FACT);
  assert.deepEqual(shared, SHARE.reference);
  bridge.review();
  respond({ ...FACT, hash: 'b'.repeat(64) });
  assert.equal(shared, null);
  assert.equal(view.source, undefined);
  bridge.activity();
  assert.deepEqual(request.command, { op: 'activity', label: 'demo' });
  respond({ events: [{ id: 3 }] });
  assert.equal(view.events[0].id, 3);
  const link = draft(SHARE.reference, false, true).split('\n').at(-1);
  const persistent = link + '&identity=name.signature..decl.binding';
  for (const resolution of ['candidates', 'not_found', 'moved', 'exact']) {
    bridge.open({ name: persistent });
    assert.deepEqual(request.command, { ...SEARCH, link: persistent });
    const reference = { resolution, linked_match: 1 };
    const rows = [FACT, { ...FACT, link: persistent }];
    respond({ status: { kind: 'multiple', reference }, generation: 3, rows, count: 2 });
    if (resolution === 'moved' || resolution === 'exact') {
      assert.deepEqual(request.command, { op: 'preview', generation: 3, id: 1 });
      respond({ reference: FACT, source: 'verified' });
      bridge.review();
      respond(FACT);
      assert.equal(draft(shared, false, true).split('\n').at(-1), persistent);
    } else {
      assert.equal(request.command.op, 'search');
      assert.equal(view.selected, undefined);
      assert.equal(view.status, resolution);
    }
  }
  bridge.open({ name: link });
  assert.deepEqual(request.command, SEARCH);
  respond({ status: { kind: 'candidate' }, generation: 4, rows: [FACT], count: 1 });
  assert.deepEqual(request.command, { op: 'preview', generation: 4, id: 0 });
  respond({ reference: FACT, source: 'confirmed' });
  assert.equal(view.source, 'confirmed');
  bridge.open({ name: link });
  respond({ status: { kind: 'candidate' }, generation: 5, rows: [FACT, FACT], count: 2 });
  assert.equal(view.source, undefined);
  assert.equal(view.count, 0);
  bridge.open({ name: 'ucg://v1/activity?label=demo&id=4&batch=1-2-3' });
  respond({ events: [{ id: 4, batch: '1-2-3' }, { id: 5, batch: '1-2-3' }] });
  assert.deepEqual(view.events, [{ id: 4, batch: '1-2-3' }]);
  bridge.open({ name: 'ucg://v1/activity?label=demo&id=4&batch=1-2-3' });
  respond({ events: [{ id: 4, batch: '9-9-9' }] });
  assert.equal(view.events, undefined);
  bridge.open({ name: link });
  respond({ status: { kind: 'candidate' }, generation: 7, rows: [{ ...FACT, stale: true }], count: 1 });
  assert.equal(view.status, 'stale');
  assert.equal(view.retryLink, link);
  assert.equal(view.selected, undefined);
  assert.equal(view.count, 1);
  bridge.open({ name: persistent });
  const stale = { ...FACT, stale: true };
  const definition = { ...FACT, definition: true, line: 100 };
  const rows = [stale, definition];
  const status = { kind: 'multiple', reference: { resolution: 'candidates' } };
  respond({ status, generation: 8, rows, count: 2 });
  assert.equal(request.command.op, 'search');
  assert.equal(view.status, 'stale');
  assert.equal(view.retryLink, persistent);
  bridge.open({ name: view.retryLink }, true);
  assert.equal(request.replay, true);
  assert.equal(request.command.link, persistent);
  const moved = { ...FACT, line: 4 };
  const reference = { resolution: 'moved', linked_match: 1 };
  respond({ status: { ...status, reference }, generation: 9, rows: [definition, moved], count: 2 });
  assert.deepEqual(request.command, { op: 'preview', generation: 9, id: 1 });
  respond({ reference: moved, source: 'new location' });
  assert.equal(view.source, 'new location');
  assert.equal(view.status, 'moved');
  bridge.open({ name: persistent });
  respond({ status: { ...status, reference }, generation: 10, rows: [definition, moved], count: 2 });
  respond({ error: 'changedFile' });
  assert.equal(view.status, 'stale');
  assert.equal(view.retryLink, persistent);
  assert.equal(view.source, undefined);
  assert.equal(view.selected, undefined);
  assert.equal(shared, null);
  bridge.open({ name: 'Other' });
  respond({ status: { kind: 'missing' }, generation: 11, rows: [], count: 0 });
  assert.equal(view.retryLink, undefined);
  assert.throws(() => requestLine({ type: 'request', id: 1, command: { op: 'activitySettings' } }, 'demo'));
  bridge.close();
});

test('share bounded searches only within one registration and survive a new host', async (context) => {
  const { sharedHistory } = await import(pathToFileURL(join(ROOT, 'server/history.ts')).href);
  const { symbolName } = await import(pathToFileURL(join(ROOT, 'shared/history.ts')).href);
  assert.equal(symbolName('Registry.ResolveNames'), 'ResolveNames');
  assert.equal(symbolName('Registry::ResolveNames'), 'ResolveNames');
  assert.equal(symbolName('Registry->ResolveNames'), 'ResolveNames');
  const previous = process.env.ADF_HOME;
  process.env.ADF_HOME = GENERATED;
  context.after(() => {
    if (previous === undefined) {
      delete process.env.ADF_HOME;
    } else {
      process.env.ADF_HOME = previous;
    }
  });

  const host = sharedHistory();
  const first = 'a'.repeat(64);
  const messages: Record<string, unknown>[] = [];
  const other: Record<string, unknown>[] = [];
  const writer = host(first, 'demo', 'one', () => {});
  const reader = host(first, 'demo', 'two', (state: Record<string, unknown>) => messages.push(state));
  const isolated = host('b'.repeat(64), 'demo', 'three', (state: Record<string, unknown>) => other.push(state));
  for (let index = 0; index < 34; index++) {
    writer.observe({ ...SEARCH, name: 'Query' + index }, {}, false);
  }
  writer.observe(SEARCH, {}, false);
  writer.observe({ op: 'preview' }, { reference: FACT, source: 'private' }, false);
  const last = messages.at(-1)!;
  assert.equal((last.items as unknown[]).length, 30);
  assert.doesNotMatch(JSON.stringify(last), /private|Query0"/);
  assert.equal(other.length, 1);
  assert.deepEqual(other[0].items, []);
  reader.close();
  writer.close();
  isolated.close();

  const restarted = sharedHistory()(first, 'demo', 'new', (state: Record<string, unknown>) => messages.push(state));
  assert.deepEqual(messages.at(-1)?.position, last.position);
  assert.equal(restarted.clear(), true);
  restarted.close();
  assert.equal(restarted.clear(), false);
});

test('reopened tabs restore a bounded history and a verified position without retaining previews', async () => {
  const { historyFor, readLocal, writeLocal } = await import(pathToFileURL(join(ROOT, 'client/history.ts')).href);
  const first = historyFor('first', 'demo');
  for (let index = 0; index < 32; index++) {
    first.response(SEARCH, { history: [{ ...SEARCH, name: 'Query' + index }] });
  }
  first.response(SEARCH, { history: [SEARCH], rows: ['secret'] });
  first.select({ ...SHARE.reference, source: 'secret' });
  const next = historyFor('first', 'demo');
  assert.equal(next.reopen().hash, FACT.hash);
  assert.deepEqual(next.reopen().lookup, SHARE.reference.lookup);
  assert.equal(readLocal('first').includes('secret'), false);
  assert.equal(historyFor('other', 'demo').reopen(), undefined);
  assert.equal(historyFor('first', 'other').reopen(), undefined);
  const init = next.response({ op: 'init' }, { history: [] });
  assert.equal(init.history.length, 30);
  assert.equal(init.history[1].name, 'Query31');
  next.response(SEARCH, { history: [SEARCH] });
  assert.equal(next.response({ op: 'init' }, {}).history[1].name, 'Query31');
  next.response({ op: 'clear' }, {});
  assert.equal(first.reopen(), undefined);
  const fresh = first.response(SEARCH, { history: [SEARCH, ...init.history] });
  assert.equal(fresh.history.length, 1);
  writeLocal('first', '{');
  assert.equal(next.reopen(), undefined);
});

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
  assert.ok(result.endsWith('ucg://v1/symbol?label=demo&name=Run&mode=declarations'));
  assert.ok(draft(SHARE.reference, false, true).endsWith('&hash=' + FACT.hash + '&line=5&column=7'));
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

test('the setup hint follows this workspace, database, label and installed client files', () => {
  const root = join(GENERATED, 'demo');
  const folder = join(root, '.agents/unreal-code-graph');
  mkdirSync(folder, { recursive: true });
  assert.equal(hasSetup(root, 'game', 'db'), false);
  const settings = '{"mcpServers":{"ucg":{}}}';
  const digest = createHash('sha256').update(settings).digest('hex');
  const receipt = { database: 'db', label: 'game', files: { '.mcp.json': digest } };
  writeFileSync(join(folder, 'setup.json'), JSON.stringify(receipt), 'utf8');
  assert.equal(hasSetup(root, 'game', 'db'), false);
  writeFileSync(join(root, '.mcp.json'), settings, 'utf8');
  assert.equal(hasSetup(root, 'game', 'db'), true);
  assert.equal(hasSetup(root, 'other', 'db'), false);
  assert.equal(hasSetup(root, 'game', 'other'), false);
  writeFileSync(join(root, '.mcp.json'), '{}', 'utf8');
  assert.equal(hasSetup(root, 'game', 'db'), false);
});

test('collect only complete citations outside fences and deliver once to the selected worktree and tab', async () => {
  const { parseLink, replyLinks, linkInbox } = await import(pathToFileURL(join(ROOT, 'client/links.ts')).href);
  const link = 'ucg://v1/symbol?label=demo&name=Job%3A%3ARun&mode=calls';
  const event = 'ucg://v1/activity?label=demo&id=4&batch=1-2-3';
  assert.equal(parseLink(link, 'demo').name, 'Job::Run');
  const pinned = link + '&hash=' + FACT.hash + '&line=5&column=7&identity=key..def.binding';
  assert.throws(() => parseLink(pinned));
  const persistent = pinned.replace('calls', 'declarations');
  assert.deepEqual(replyLinks(['[Run](' + persistent + ')']), [persistent]);
  assert.throws(() => parseLink(persistent + '&identity=other.token'));
  assert.throws(() => parseLink(persistent.replace('&line=5', '')));
  assert.throws(() => parseLink(link, 'other'));
  for (const invalid of [link + '&line=2', link + '&name=X', link.replace('ucg:', 'https:'), event + '&id=1']) {
    assert.throws(() => parseLink(invalid));
  }
  assert.deepEqual(replyLinks(['~~~\n' + event + '\n~~~', '[Run](' + link + ')', link]), [link]);
  assert.deepEqual(replyLinks(['`' + event + '`']), [event]);
  const inbox = linkInbox();
  let token = 0;
  inbox.deliver('local', [link], (request: number) => {
    token = request;
    return 'tab';
  });
  assert.equal(inbox.take('remote', 'tab', token), undefined);
  assert.equal(inbox.take('local', 'other', token), undefined);
  assert.equal(inbox.take('local', 'tab', token + 1), undefined);
  assert.deepEqual(inbox.take('local', 'tab', token), [link]);
  assert.equal(inbox.take('local', 'tab', token), undefined);
});

test('node actions revalidate the clicked row even when another overload was previewed', async () => {
  const { historyFor } = await import(pathToFileURL(join(ROOT, 'client/history.ts')).href);
  let request;
  let shared;
  const bridge = nativeBridge('demo', undefined, async (line) => {
    request = JSON.parse(line);
    return true;
  }, (value) => { shared = value; }, () => {}, () => {}, historyFor('node-actions', 'demo'));
  const respond = (data) => bridge.receive({ id: request.id, data });
  const second = { ...FACT, line: 13 };
  bridge.open({ name: 'Run' });
  respond({ status: { kind: 'multiple' }, generation: 7, rows: [FACT, second], count: 2, history: [SEARCH] });
  assert.equal(request.command.id, 0);
  respond({ reference: FACT, source: 'Run(int)' });
  bridge.review(1);
  assert.deepEqual(request.command, { op: 'preview', id: 1, generation: 7 });
  respond({ reference: second, source: 'Run(float)' });
  assert.equal(shared, null);
  assert.deepEqual(request.command, { op: 'reference', id: 1, generation: 7 });
  respond(second);
  assert.equal(shared.line, 13);
  assert.equal(historyFor('node-actions', 'demo').reopen().line, 13);
  bridge.activity();
  respond({ events: [{ id: 1 }] });
  bridge.review();
  assert.equal(request.command.id, 1);
  bridge.close();
});

test('citations preserve markdown and code examples without delegating valid URIs to the OS', async () => {
  const { displayText, citationKey } = await import(pathToFileURL(join(ROOT, 'client/vendored-modules/graph-citations/links.ts')).href);
  const link = 'ucg://v1/symbol?label=demo&name=Run&mode=declarations';
  const fence = '\n```powershell\n' + link + '\n```';
  assert.equal(displayText('[Run](' + link + ')' + fence), 'Run [1]' + fence);
  assert.equal(displayText('See ' + link), 'See Code Graph [1]');
  assert.notEqual(citationKey(link), citationKey(link + '2'));
  assert.equal(displayText('[Other](https://example.org)'), '[Other](https://example.org)');
});

test('preserve source and separate the selected gutter from C++ tokens', async () => {
  const { highlight } = await import(pathToFileURL(join(ROOT, 'client/syntax.ts')).href);
  const code = 'const FString Name = TEXT("日本語 //"); /* note';
  const lines = highlight('>  32  ' + code + '\r\n   33  continued */ return Find(0xff);\r\n   34  ');
  assert.equal(lines[0].number, '32');
  assert.equal(lines[0].marked, true);
  assert.equal(lines[1].marked, false);
  assert.equal(lines[0].spans.map((span: { value: string }) => span.value).join(''), code);
  const tokens = [...lines[0].spans, ...lines[1].spans];
  for (const [value, kind] of [
    ['const', 'keyword'], ['FString', 'type'], ['TEXT', 'macro'], ['"日本語 //"', 'string'],
    ['continued */', 'comment'], ['return', 'keyword'], ['Find', 'function'], ['0xff', 'number'],
  ]) {
    assert.ok(tokens.some((span) => span.value === value && span.kind === kind), value);
  }

  assert.deepEqual(lines[2].spans, []);
  assert.equal(highlight('unavailable')[0].spans[0].value, 'unavailable');
});
