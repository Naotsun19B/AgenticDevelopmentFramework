// The question background's call to a model of a provider other than Claude:
// which mode the background agent runs in, what it is sent, how each way a
// turn ends becomes a reply or an error, and that the agent is always archived.
// Paseo's API is stood in for by a fake. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/question-background-agent-runner.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  type AgentCall,
  type AgentHost,
  type AgentModeEntry,
  type AgentRunOutcome,
  askAgentModel,
  combinedPrompt,
  pickModeId,
} from '../shared/question-background/server/agent-runner';

/** A call to Codex as the view would make it. */
const CALL: AgentCall = {
  provider: 'codex',
  model: 'gpt-6.2-sol',
  systemPrompt: 'Answer in the requested format.',
  prompt: 'Explain the question.',
  cwd: 'C:/Temp/paseo-question-assist',
  timeoutMs: 55_000,
};

/** What the fake Paseo saw and did. */
interface FakeRecord {
  // The options of each agent created.
  created: Parameters<AgentHost['agents']['create']>[0][];

  // The time limit each wait was given.
  waits: (number | undefined)[];

  // How many agents were archived.
  archived: number;
}

/** A fake Paseo whose provider offers `modes` and whose agent's turn ends with `outcome`. */
function fakeHost(
  modes: readonly AgentModeEntry[] | Error,
  outcome: AgentRunOutcome | Error,
  isArchiveFailing = false,
): { host: AgentHost; record: FakeRecord } {
  const record: FakeRecord = { created: [], waits: [], archived: 0 };
  const host: AgentHost = {
    agents: {
      create: async (options) => {
        record.created.push(options);
        return {
          waitForFinish: async (timeoutMs) => {
            record.waits.push(timeoutMs);
            if (outcome instanceof Error) {
              throw outcome;
            }
            return outcome;
          },
          archive: async () => {
            record.archived += 1;
            if (isArchiveFailing) {
              throw new Error('archive failed');
            }
            return { archivedAt: '2026-12-07T00:00:00Z' };
          },
        };
      },
    },
    providers: {
      listModes: async () => {
        if (modes instanceof Error) {
          throw modes;
        }
        return { modes };
      },
    },
  };
  return { host, record };
}

/** A turn that answered with `reply`. */
function answered(reply: string | null): AgentRunOutcome {
  return { status: 'idle', error: null, lastMessage: reply };
}

describe('pickModeId', () => {
  test('plan comes first, then read-only, then default', () => {
    assert.equal(pickModeId([{ id: 'default' }, { id: 'read-only' }, { id: 'plan' }]), 'plan');
    assert.equal(pickModeId([{ id: 'default' }, { id: 'read-only' }]), 'read-only');
    assert.equal(pickModeId([{ id: 'auto' }, { id: 'default' }]), 'default');
  });

  test('a mode that runs without asking is never picked', () => {
    assert.equal(pickModeId([{ id: 'plan', isUnattended: true }, { id: 'default' }]), 'default');
    assert.equal(pickModeId([{ id: 'default', isUnattended: true }]), undefined);
  });

  test('no mode is picked when none of them is offered', () => {
    assert.equal(pickModeId([]), undefined);
    assert.equal(pickModeId([{ id: 'full-access' }]), undefined);
  });
});

describe('askAgentModel', () => {
  test('a background agent on the provider and model gets the prompts and its last message is the reply', async () => {
    const { host, record } = fakeHost([{ id: 'default' }, { id: 'read-only' }], answered('  The reply.  '));
    assert.equal(await askAgentModel(host, CALL), 'The reply.');
    assert.deepEqual(record.created, [{
      cwd: CALL.cwd,
      config: { provider: 'codex/gpt-6.2-sol', modeId: 'read-only' },
      prompt: combinedPrompt(CALL.systemPrompt, CALL.prompt),
      background: true,
      title: 'Question Assist',
    }]);
    assert.ok(record.created[0].prompt.startsWith(CALL.systemPrompt));
    assert.ok(record.created[0].prompt.endsWith(CALL.prompt));
    assert.equal(record.archived, 1);
    const wait = record.waits[0] ?? 0;
    assert.ok(wait > 0 && wait <= CALL.timeoutMs, String(wait));
  });

  test('no mode is passed when the provider offers none of the preferred ones or cannot tell', async () => {
    for (const modes of [[{ id: 'full-access' }], new Error('no modes')]) {
      const { host, record } = fakeHost(modes, answered('ok'));
      assert.equal(await askAgentModel(host, CALL), 'ok');
      assert.deepEqual(record.created[0].config, { provider: 'codex/gpt-6.2-sol' });
    }
  });

  test('every way a turn ends without a reply fails with a reason, and the agent is archived', async () => {
    const cases: [AgentRunOutcome, RegExp][] = [
      [
        { status: 'error', error: 'model not found', lastMessage: null },
        /codex\/gpt-6.2-sol call failed: model not found/,
      ],
      [{ status: 'permission', error: null, lastMessage: null }, /stopped to ask for a permission/],
      [{ status: 'timeout', error: null, lastMessage: null }, /did not answer within 55 seconds/],
      [answered('   '), /finished without a reply/],
      [answered(null), /finished without a reply/],
    ];
    for (const [outcome, expected] of cases) {
      const { host, record } = fakeHost([{ id: 'plan' }], outcome);
      await assert.rejects(askAgentModel(host, CALL), expected, outcome.status);
      assert.equal(record.archived, 1, outcome.status);
    }
  });

  test('a wait that throws still archives the agent', async () => {
    const { host, record } = fakeHost([], new Error('connection lost'));
    await assert.rejects(askAgentModel(host, CALL), /connection lost/);
    assert.equal(record.archived, 1);
  });

  test('a failure to archive does not hide the reply', async () => {
    const { host, record } = fakeHost([], answered('kept'), true);
    assert.equal(await askAgentModel(host, CALL), 'kept');
    assert.equal(record.archived, 1);
  });
});
