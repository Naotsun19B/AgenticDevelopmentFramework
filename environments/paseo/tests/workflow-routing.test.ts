// The shared workflow routing: reading the stored document, finding a workflow
// skill at the head of a message, writing it in each harness's notation, and
// deciding what running a skill on an agent takes. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/workflow-routing.test.ts

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';

import {
  EMPTY_ROUTING,
  type WorkflowRouting,
  firstWorkflowInvocation,
  invocationFor,
  newChatRequestFor,
  parseWorkflowInvocation,
  routingActionFor,
  routingOf,
  routingProblem,
  targetFor,
} from '../shared/workflow-routing/routing';
import { readRouting, routingPath, writeRouting } from '../shared/workflow-routing/store';

/** A routing with one skill on another Claude model and one on Codex. */
const ROUTING: WorkflowRouting = {
  steps: {
    implement: { provider: 'claude', model: 'claude-opus-5-5' },
    test: { provider: 'codex', model: 'gpt-5.5' },
  },
};

describe('routingOf', () => {
  test('reads every well-formed step', () => {
    assert.deepEqual(routingOf({ steps: ROUTING.steps }), ROUTING);
  });

  test('a document that is not an object, or has no steps object, routes nothing', () => {
    for (const document of [null, 'text', [], {}, { steps: [] }, { steps: 'implement' }]) {
      assert.deepEqual(routingOf(document), EMPTY_ROUTING);
    }
  });

  test('a malformed step is left out and the others are kept', () => {
    const routing = routingOf({
      steps: {
        'implement': { provider: 'claude', model: 'claude-opus-5-5' },
        'Bad Skill': { provider: 'claude', model: 'claude-opus-5-5' },
        'test': { provider: 'codex' },
        'quick-fix': { provider: 'codex', model: 'has space' },
        'decide': 'claude',
      },
    });
    assert.deepEqual(routing, { steps: { implement: { provider: 'claude', model: 'claude-opus-5-5' } } });
  });

  test('extra keys of a step are dropped', () => {
    const routing = routingOf({ steps: { implement: { provider: 'claude', model: 'claude-opus-5-5', note: 'x' } } });
    assert.deepEqual(routing.steps.implement, { provider: 'claude', model: 'claude-opus-5-5' });
  });
});

describe('routingProblem', () => {
  test('a well-formed routing has no problem', () => {
    assert.equal(routingProblem(ROUTING), null);
    assert.equal(routingProblem(EMPTY_ROUTING), null);
  });

  test('a skill name that is not a workflow skill name is a problem', () => {
    assert.match(routingProblem({ steps: { 'Implement': ROUTING.steps.implement! } }) ?? '', /not a workflow skill name/);
  });

  test('a provider or model that is not an ID is a problem', () => {
    assert.match(routingProblem({ steps: { implement: { provider: '', model: 'm' } } }) ?? '', /not a valid ID/);
    assert.match(routingProblem({ steps: { implement: { provider: 'claude', model: 'a b' } } }) ?? '', /not a valid ID/);
  });
});

describe('parseWorkflowInvocation', () => {
  test('reads the Claude, Codex and Antigravity notations', () => {
    for (const text of ['/workflow:implement B-001', '$workflow:implement B-001', '/workflow-implement B-001']) {
      assert.deepEqual(parseWorkflowInvocation(text), { skill: 'implement', arguments: 'B-001' });
    }
  });

  test('a skill without arguments has empty arguments', () => {
    assert.deepEqual(parseWorkflowInvocation('/workflow:plan-tasks'), { skill: 'plan-tasks', arguments: '' });
  });

  test('leading blanks are allowed and the arguments keep their lines', () => {
    assert.deepEqual(
      parseWorkflowInvocation('  /workflow:implement B-001\nmore notes'),
      { skill: 'implement', arguments: 'B-001\nmore notes' },
    );
  });

  test('a message that does not open with a workflow skill is not an invocation', () => {
    for (const text of [
      '',
      'please run /workflow:implement',
      '/git-workflow:commit',
      '/workflow:',
      '/workflow:Implement',
      '/workflow:implement-B-001x!',
      '$workflow-implement',
    ]) {
      assert.equal(parseWorkflowInvocation(text), null, text);
    }
  });
});

describe('invocationFor', () => {
  const invocation = { skill: 'implement', arguments: 'B-001' };

  test('writes each harness notation', () => {
    assert.equal(invocationFor('claude', invocation), '/workflow:implement B-001');
    assert.equal(invocationFor('codex', invocation), '$workflow:implement B-001');
    assert.equal(invocationFor('antigravity', invocation), '/workflow-implement B-001');
  });

  test('an unknown provider gets the Claude notation', () => {
    assert.equal(invocationFor('other', invocation), '/workflow:implement B-001');
  });

  test('no arguments leave no trailing space', () => {
    assert.equal(invocationFor('codex', { skill: 'test', arguments: '' }), '$workflow:test');
  });

  test('a parsed invocation reads back the same in every notation', () => {
    for (const provider of ['claude', 'codex', 'antigravity']) {
      assert.deepEqual(parseWorkflowInvocation(invocationFor(provider, invocation)), invocation);
    }
  });
});

describe('targetFor and routingActionFor', () => {
  test('an alias keeps the current chat, including when changing models', () => {
    for (const provider of ['codex-custom', 'codex-custom-keep-history']) {
      const saved = routingOf({ steps: { test: { provider, model: 'gpt-5.5' } } });
      assert.deepEqual(saved.steps.test, ROUTING.steps.test);
      assert.deepEqual(routingActionFor(ROUTING, 'test', provider, 'gpt-5.5'), { kind: 'none' });
      assert.deepEqual(routingActionFor(ROUTING, 'test', provider, 'gpt-5'), {
        kind: 'switch-model',
        target: ROUTING.steps.test,
      });
      assert.deepEqual(newChatRequestFor({ provider, model: 'gpt-5.5' }, { skill: 'test', arguments: '' }), {
        provider: `${provider}/gpt-5.5`,
        prompt: '$workflow:test',
      });
    }
  });

  test('a skill without a target keeps the chat', () => {
    assert.equal(targetFor(ROUTING, 'decide'), null);
    assert.deepEqual(routingActionFor(ROUTING, 'decide', 'claude', 'claude-sonnet-5'), { kind: 'none' });
  });

  test('an agent already on the target does nothing', () => {
    assert.deepEqual(routingActionFor(ROUTING, 'implement', 'claude', 'claude-opus-5-5'), { kind: 'none' });
  });

  test('another model of the same provider is switched', () => {
    assert.deepEqual(
      routingActionFor(ROUTING, 'implement', 'claude', 'claude-sonnet-5'),
      { kind: 'switch-model', target: ROUTING.steps.implement },
    );
  });

  test('an unknown model is switched', () => {
    assert.deepEqual(
      routingActionFor(ROUTING, 'implement', 'claude', null),
      { kind: 'switch-model', target: ROUTING.steps.implement },
    );
  });

  test('another provider takes a new chat', () => {
    assert.deepEqual(
      routingActionFor(ROUTING, 'test', 'claude', 'claude-opus-5-5'),
      { kind: 'new-chat', target: ROUTING.steps.test },
    );
  });

  test('an unknown provider is treated as the target provider', () => {
    assert.deepEqual(
      routingActionFor(ROUTING, 'test', null, 'gpt-5'),
      { kind: 'switch-model', target: ROUTING.steps.test },
    );
  });
});

describe('firstWorkflowInvocation', () => {
  test('finds the first workflow line after a clear', () => {
    assert.deepEqual(
      firstWorkflowInvocation(['/clear', '/workflow:implement B-001', '/workflow:test B-001']),
      { index: 1, invocation: { skill: 'implement', arguments: 'B-001' } },
    );
  });

  test('lines without a workflow skill have none', () => {
    assert.equal(firstWorkflowInvocation(['/clear', '/git-workflow:commit']), null);
    assert.equal(firstWorkflowInvocation([]), null);
  });
});

describe('newChatRequestFor', () => {
  test('names the provider and model and writes the skill in the provider notation', () => {
    assert.deepEqual(
      newChatRequestFor({ provider: 'codex', model: 'gpt-5.5' }, { skill: 'test', arguments: 'B-001' }),
      { provider: 'codex/gpt-5.5', prompt: '$workflow:test B-001' },
    );
    assert.deepEqual(
      newChatRequestFor({ provider: 'antigravity', model: 'gemini-3-pro' }, { skill: 'decide', arguments: '' }),
      { provider: 'antigravity/gemini-3-pro', prompt: '/workflow-decide' },
    );
  });
});

describe('the routing file', () => {
  // The scratch user data area, and ADF_HOME as it was before the tests.
  let scratchRoot = '';
  const originalAdfHome = process.env.ADF_HOME;

  before(() => {
    scratchRoot = mkdtempSync(path.join(tmpdir(), 'adf-workflow-routing-'));
  });

  afterEach(() => {
    if (originalAdfHome === undefined) {
      delete process.env.ADF_HOME;
    } else {
      process.env.ADF_HOME = originalAdfHome;
    }
  });

  after(() => {
    rmSync(scratchRoot, { recursive: true, force: true });
  });

  test('a missing file routes nothing', () => {
    process.env.ADF_HOME = path.join(scratchRoot, 'missing');
    assert.deepEqual(readRouting(), EMPTY_ROUTING);
  });

  test('a write keeps the keys it does not know and reads back', () => {
    process.env.ADF_HOME = path.join(scratchRoot, 'kept-keys');
    mkdirSync(path.dirname(routingPath()), { recursive: true });
    writeFileSync(routingPath(), JSON.stringify({ note: 'mine', steps: {} }), 'utf8');

    writeRouting(ROUTING);
    assert.deepEqual(readRouting(), ROUTING);
    assert.equal(JSON.parse(readFileSync(routingPath(), 'utf8')).note, 'mine');
  });

  test('a file that is not JSON is not overwritten', () => {
    process.env.ADF_HOME = path.join(scratchRoot, 'not-json');
    mkdirSync(path.dirname(routingPath()), { recursive: true });
    writeFileSync(routingPath(), '{ broken', 'utf8');

    assert.throws(() => readRouting());
    assert.throws(() => writeRouting(ROUTING));
    assert.equal(readFileSync(routingPath(), 'utf8'), '{ broken');
  });

  test('an invalid routing is refused', () => {
    process.env.ADF_HOME = path.join(scratchRoot, 'invalid');
    assert.throws(() => writeRouting({ steps: { implement: { provider: 'claude', model: 'a b' } } }), /not a valid ID/);
  });
});
