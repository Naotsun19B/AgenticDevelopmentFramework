// Set ADF_TEST_UNREAL_PLUGIN to a laid-out plugin with its TypeScript dependency installed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const GENERATED = process.env.ADF_TEST_UNREAL_PLUGIN;

/** Exercise the source contribution with a synchronous host and a small JSX renderer. */
function loadClient() {
  const typescript = createRequire(join(GENERATED, 'package.json'))('typescript');
  const message = (key, values) => JSON.stringify([key, values]);
  const jsx = (type, props) => ({ type, props });
  const modules = {
    '@getpaseo/plugin/client': { useTranslation: () => ({ t: message }) },
    '@getpaseo/plugin/client/ui': {},
    'react/jsx-runtime': { jsx, jsxs: jsx },
    react: {
      useSyncExternalStore: (_, read) => read(),
      useRef: (current) => ({ current }),
      useEffect: (effect) => effect(),
    },
    '@tanstack/react-query': {},
    'react-native': {},
    './client/build-detail': {},
    './client/task-forms': {},
    './client/translations': { messages: { message } },
    '../shared/contracts': { LIVE_PHASES: ['waiting', 'running', 'stalled'] },
    './shared/contracts': {},
  };
  const load = (fileName) => {
    const source = readFileSync(new URL('../plugins/unreal-tasks/' + fileName, import.meta.url), 'utf8');
    const { outputText } = typescript.transpileModule(source, {
      fileName,
      compilerOptions: {
        module: typescript.ModuleKind.CommonJS,
        target: typescript.ScriptTarget.ES2020,
        jsx: typescript.JsxEmit.ReactJSX,
      },
    });
    const exports = {};
    runInNewContext(outputText, { exports, require: (name) => modules[name] });
    return exports;
  };
  modules['./client/build-store'] = load('client/build-store.ts');
  modules['./client/build-text'] = load('client/build-text.ts');
  modules['./build-store'] = modules['./client/build-store'];
  modules['./build-text'] = modules['./client/build-text'];
  modules['./translations'] = modules['./client/translations'];
  modules['./client/build-detail'] = load('client/build-detail.tsx');
  return load('index.client.tsx').default;
}

test('progress updates badges without replacing actions and reuses only the selected log', {
  skip: !GENERATED,
}, () => {
  const panels = new Map();
  const listeners = new Set();
  const opens = [];
  const headers = [];
  let receive;
  let badge;
  const dispose = loadClient()({
    subscribe(_, __, callback) {
      receive = callback;
      return () => {};
    },
    addWorkspaceRowBadgeItem({ Component }) {
      badge = Component;
      return () => {};
    },
    addHeaderButton({ button }) {
      headers.push(button);
      return { update: (change) => headers.push(change), remove() {} };
    },
    workspaceLayout: () => ({
      subscribe(callback) {
        listeners.add(callback);
        return () => listeners.delete(callback);
      },
      get: () => ({ tabs: [...new Set(opens)].map((id) => ({ panelId: 'unreal-tasks/' + id })) }),
    }),
    addWorkspacePanel(panel) {
      panels.set(panel.id, panel);
      return () => panels.delete(panel.id);
    },
    openPanel(id, options) {
      assert.equal(options.workspaceId, 'wks_main');
      assert.equal(options.location, 'workspace');
      opens.push(id);
    },
  });

  const project = { workspaceId: 'wks_main', projectRoot: '/game', projectName: 'Game' };
  const send = (done, phase = 'running') => receive({
    projects: [project],
    builds: ['build', 'test'].map((kind) => ({
      ...project, kind, phase, runId: kind, startedAt: '2026-01-01', progress: { done, total: 100 },
    })),
  });
  const rows = () => badge(project).props.children;
  let presses = 0;
  const click = (index) => rows()[index].props.onPress({ stopPropagation: () => presses++ });
  send(1);
  assert.equal(rows().length, 2);
  click(0);
  send(42);
  assert.match(rows()[0].props.accessibilityLabel, /42/);
  assert.match(rows()[1].props.accessibilityLabel, /42\/100/);
  assert.equal(headers.length, 1);
  assert.doesNotMatch(JSON.stringify(headers[0]), /menu\.(log|status|details|testDetails|active)/);
  assert.equal(headers[0].behavior.items.filter((entry) => entry.icon === 'OctagonX').length, 2);
  click(0);
  click(1);
  assert.equal(presses, 3);
  assert.equal(opens[0], opens[1]);
  assert.notEqual(opens[1], opens[2]);
  assert.equal(panels.size, 2);
  send(100, 'succeeded');
  assert.equal(headers.length, 2);
  assert.equal(headers[1].behavior.items[0].id, 'build');
  receive({ projects: [project], builds: [] });
  const props = { ...project, theme: {}, layout: {} };
  const panel = panels.get(opens[2]).Component(props);
  const detail = panel.props;
  assert.equal(detail.initial.phase, 'succeeded');
  assert.equal(detail.initial.kind, 'test');
  assert.equal(detail.matches({ ...detail.initial, runId: 'another' }), false);

  const scroll = panel.type({ ...detail, colors: {} }).props;
  let moves = 0;
  scroll.ref.current = { scrollToEnd: () => moves++ };
  const scrollTo = (offset) => scroll.onScroll({
    nativeEvent: { contentOffset: { y: offset }, contentSize: { height: 800 }, layoutMeasurement: { height: 300 } },
  });
  scroll.onContentSizeChange();
  assert.equal(moves, 1);
  scrollTo(100);
  scroll.onContentSizeChange();
  assert.equal(moves, 1);
  scrollTo(500);
  scroll.onContentSizeChange();
  assert.equal(moves, 2);

  opens.pop();
  for (const listener of listeners) {
    listener();
  }
  assert.equal(panels.size, 1);
  dispose();
  assert.equal(panels.size, 0);
  assert.equal(listeners.size, 0);
});
