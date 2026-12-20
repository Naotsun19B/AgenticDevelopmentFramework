// What the workflow-routing composer item and a command-buttons press decide to
// do for a workflow skill: switch the model, hand the skill to a new chat, or
// leave the chat alone. Both modules import what the deploy copies into
// vendored-modules, so they are loaded from the generated plugins rather than
// from the sources. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/workflow-routing-decisions.test.ts

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { pressRoutingOf as PressRoutingOf } from '../plugins/command-buttons/client/press-routing';
import type { composerRoutingOf as ComposerRoutingOf } from '../plugins/workflow-routing/client/composer-routing';
import type { WorkflowRouting } from '../shared/workflow-routing/routing';

/** The repository root, three levels above this file's folder. */
const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** The tool that writes the plugins as the deploy generates them. */
const LAY_OUT_TOOL = path.join(REPOSITORY_ROOT, 'environments', 'paseo', 'tools', 'lay_out_plugins.py');

/** The command that starts Python: the one tests/run_all.py runs on, else `python`. */
const PYTHON = process.env.ADF_TEST_PYTHON || 'python';

/** A routing with one skill on another Claude model and one on Codex. */
const ROUTING: WorkflowRouting = {
  steps: {
    implement: { provider: 'claude', model: 'claude-opus-5-5' },
    test: { provider: 'codex', model: 'gpt-5.5' },
  },
};

// The scratch folder holding the generated plugins.
let scratchRoot = '';

// The decisions under test, loaded from the generated plugins.
let pressRoutingOf: typeof PressRoutingOf;
let clearRouting: typeof import('../plugins/command-buttons/server/clear-routing');
let composerRoutingOf: typeof ComposerRoutingOf;

before(async () => {
  scratchRoot = mkdtempSync(path.join(tmpdir(), 'adf-workflow-routing-decisions-'));
  execFileSync(PYTHON, [LAY_OUT_TOOL, scratchRoot], { stdio: 'inherit' });
  const pressRoutingPath = path.join(scratchRoot, 'command-buttons', 'client', 'press-routing.ts');
  const clearRoutingPath = path.join(scratchRoot, 'command-buttons', 'server', 'clear-routing.ts');
  clearRouting = await import(pathToFileURL(clearRoutingPath).href);
  const composerRoutingPath = path.join(scratchRoot, 'workflow-routing', 'client', 'composer-routing.ts');
  ({ pressRoutingOf } = await import(pathToFileURL(pressRoutingPath).href));
  ({ composerRoutingOf } = await import(pathToFileURL(composerRoutingPath).href));
});

after(() => {
  rmSync(scratchRoot, { recursive: true, force: true });
});

test('earlier recommendations can be repeated, but only as complete original batches', async () => {
  const modulePath = path.join(scratchRoot, 'command-buttons', 'server', 'history.ts');
  const { findHistoricalCandidate } = await import(pathToFileURL(modulePath).href);
  const lines = ['/clear', '$workflow:test example'];
  const text = [
    '【次の推奨コマンド】', '```', ...lines, '```',
    '【ほかの候補】', '```', '$git-workflow:commit', '$workflow:status', '```',
  ].join('\n');
  const cursor = { epoch: 'chat', seq: 101 };
  const timeline = {
    async refetch(options: { direction: string; cursor?: typeof cursor }) {
      if (options.direction === 'tail') {
        return {
          entries: [{ item: { type: 'assistant_message', messageId: 'new', text: 'Done' } }],
          hasOlder: true,
          startCursor: cursor,
        };
      }

      assert.equal(options.direction, 'before');
      assert.deepEqual(options.cursor, cursor);
      return {
        epoch: 'chat',
        entries: [{ item: { type: 'assistant_message', messageId: 'old', text } }],
        hasOlder: false,
      };
    },
  };

  for (let press = 0; press < 2; press += 1) {
    assert.equal((await findHistoricalCandidate(timeline, 'old', lines)).kind, 'recommended');
  }

  assert.equal((await findHistoricalCandidate(timeline, 'old', ['$workflow:status'])).kind, 'alternative');
  assert.equal(await findHistoricalCandidate(timeline, 'old', lines.slice(1)), undefined);
  assert.equal(await findHistoricalCandidate(timeline, 'old', ['$workflow:test other']), undefined);
  assert.equal(await findHistoricalCandidate(timeline, 'new', lines), undefined);

  const anonymous = {
    async refetch() {
      return {
        entries: [
          { item: { type: 'assistant_message', text: 'Another reply' } },
          { item: { type: 'assistant_message', text } },
        ],
      };
    },
  };
  assert.equal((await findHistoricalCandidate(anonymous, null, lines)).kind, 'recommended');
  assert.equal(await findHistoricalCandidate(anonymous, 'old', lines), undefined);
});

describe('a command-buttons press', () => {
  test('Antigravity Custom clears before the first skill in the same request', () => {
    const provider = 'antigravity-custom';
    assert.equal(clearRouting.canClearInPlace(provider), true);
    assert.equal(clearRouting.shouldKeepClear(provider, new Set<string>()), true);
    assert.deepEqual(clearRouting.promptsForOffer(provider, ['/clear', '/test', '/commit']), [
      '/clear\n/test',
      '/commit',
    ]);
  });

  test('patched Codex clears and starts the next skill in a single request on the current agent', () => {
    const lines = ['/clear', '$workflow:test B-001', '$git-workflow:commit'] as const;
    for (const provider of ['codex-custom', 'codex-custom-keep-history'] as const) {
      assert.equal(clearRouting.canClearInPlace(provider), true);
      assert.equal(clearRouting.shouldKeepClear(provider, new Set(['workflow:test'])), true);
      assert.deepEqual(clearRouting.promptsForOffer(provider, ['/clear']), ['/clear']);
      assert.deepEqual(clearRouting.promptsForOffer(provider, lines), [
        '/clear\n$workflow:test B-001',
        '$git-workflow:commit',
      ]);
      assert.deepEqual(pressRoutingOf(lines.slice(0, 2), ROUTING, provider, 'gpt-5.5'), { kind: 'send' });
    }
  });

  test('Claude keeps its command list check and other providers keep the fresh chat fallback', () => {
    const lines = ['/clear', '/workflow:test B-001'] as const;
    assert.equal(clearRouting.canClearInPlace('claude'), true);
    assert.equal(clearRouting.shouldKeepClear('claude', new Set<string>()), false);
    assert.equal(clearRouting.shouldKeepClear('claude', new Set(['clear'])), true);
    assert.deepEqual(clearRouting.promptsForOffer('claude', lines), lines);
    for (const provider of ['codex', 'codex-custom-other', 'antigravity'] as const) {
      assert.equal(clearRouting.canClearInPlace(provider), false);
      assert.equal(clearRouting.shouldKeepClear(provider, new Set(['clear'])), false);
    }
  });

  test('lines without a routed skill are sent as they are', () => {
    assert.deepEqual(pressRoutingOf(['/git-workflow:commit'], ROUTING, 'claude', 'claude-sonnet-5'), { kind: 'send' });
    assert.deepEqual(pressRoutingOf(['/workflow:decide'], ROUTING, 'claude', 'claude-sonnet-5'), { kind: 'send' });
  });

  test('a skill set to another model of the provider switches the model first', () => {
    assert.deepEqual(
      pressRoutingOf(['/clear', '/workflow:implement B-001'], ROUTING, 'claude', 'claude-sonnet-5'),
      { kind: 'switch-model', target: ROUTING.steps.implement },
    );
  });

  test('a skill already on its model is sent as it is', () => {
    assert.deepEqual(
      pressRoutingOf(['/workflow:implement B-001'], ROUTING, 'claude', 'claude-opus-5-5'),
      { kind: 'send' },
    );
  });

  test('a skill set to another provider is handed to a new chat, the clear left out', () => {
    assert.deepEqual(
      pressRoutingOf(['/clear', '/workflow:test B-001'], ROUTING, 'claude', 'claude-opus-5-5'),
      { kind: 'new-chat', target: ROUTING.steps.test, invocation: { skill: 'test', arguments: 'B-001' } },
    );
  });

  test('a Codex offer set to Claude is handed over too', () => {
    assert.deepEqual(
      pressRoutingOf(['$workflow:implement B-001'], ROUTING, 'codex', 'gpt-5.5'),
      { kind: 'new-chat', target: ROUTING.steps.implement, invocation: { skill: 'implement', arguments: 'B-001' } },
    );
  });

  test('an offer with other commands stays in this chat', () => {
    const pressRouting = pressRoutingOf(
      ['/git-workflow:commit', '/workflow:test B-001'],
      ROUTING,
      'claude',
      'claude-opus-5-5',
    );
    assert.equal(pressRouting.kind, 'send-unrouted');
  });
});

describe('the composer item', () => {
  test('text without a routed skill does nothing', () => {
    assert.deepEqual(composerRoutingOf('agent', 'hello', ROUTING, 'claude', 'claude-sonnet-5'), { kind: 'none' });
    assert.deepEqual(composerRoutingOf('agent', '/workflow:decide', ROUTING, 'claude', 'm'), { kind: 'none' });
  });

  test('a running chat on another model of the provider switches', () => {
    assert.deepEqual(
      composerRoutingOf('agent', '/workflow:implement B-001', ROUTING, 'claude', 'claude-sonnet-5'),
      { kind: 'switch', skill: 'implement', target: ROUTING.steps.implement, shouldSetProvider: false },
    );
  });

  test('a running chat on the target says so', () => {
    assert.deepEqual(
      composerRoutingOf('agent', '/workflow:implement', ROUTING, 'claude', 'claude-opus-5-5'),
      { kind: 'on-target', skill: 'implement', target: ROUTING.steps.implement },
    );
  });

  test('a running chat of another provider offers a new chat', () => {
    assert.deepEqual(
      composerRoutingOf('agent', '/workflow:test B-001', ROUTING, 'claude', 'claude-opus-5-5'),
      {
        kind: 'new-chat',
        skill: 'test',
        target: ROUTING.steps.test,
        invocation: { skill: 'test', arguments: 'B-001' },
      },
    );
  });

  test('a new chat of another provider switches its provider as well', () => {
    for (const place of ['draft', 'new-workspace'] as const) {
      assert.deepEqual(
        composerRoutingOf(place, '/workflow:test', ROUTING, 'claude', 'claude-opus-5-5'),
        { kind: 'switch', skill: 'test', target: ROUTING.steps.test, shouldSetProvider: true },
      );
    }
  });

  test('a new chat waits until its provider and model are loaded', () => {
    assert.deepEqual(composerRoutingOf('draft', '/workflow:test', ROUTING, null, null), { kind: 'none' });
    assert.deepEqual(composerRoutingOf('draft', '/workflow:test', ROUTING, 'claude', null), { kind: 'none' });
  });
});
