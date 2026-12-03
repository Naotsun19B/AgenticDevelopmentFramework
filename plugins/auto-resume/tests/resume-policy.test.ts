// The resume decisions on their own: which failures are resumed, the waits,
// the hourly window, the prompt, and the status file a display reads.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/auto-resume/tests/resume-policy.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  classifyFailure,
  delayForAttempt,
  parseDelays,
  resumePrompt,
  resumesInLastHour,
} from '../core/resume-policy.ts';
import { parseResumeStatus, type ResumeSessionStatus, serializeResumeStatus } from '../core/session-status.ts';

describe('classification', () => {
  const cases: [string, string | undefined, boolean][] = [
    ['overloaded', undefined, true],
    ['unknown', 'API Error: 529 {"type":"overloaded_error"}', true],
    ['server_error', undefined, true],
    ['unknown', 'Stream stalled: no data for 300 s', true],
    ['unknown', 'idle timeout', true],
    ['unknown', 'connect ECONNREFUSED 127.0.0.1:443', true],
    ['unknown', 'something else', false],
    ['unknown', undefined, false],
    ['rate_limit', undefined, false],
    ['authentication_failed', undefined, false],
    ['billing_error', undefined, false],
    ['invalid_request', undefined, false],
    ['max_output_tokens', undefined, false],
  ];
  for (const [error, details, isResumed] of cases) {
    test(`${error} / ${details ?? '-'}`, () => {
      assert.equal(classifyFailure(error, details).shouldResume, isResumed);
    });
  }
});

describe('waits and limits', () => {
  test('the wait grows with each resume in a row and holds at the last', () => {
    assert.equal(delayForAttempt(0, [60, 180, 600]), 60_000);
    assert.equal(delayForAttempt(2, [60, 180, 600]), 600_000);
    assert.equal(delayForAttempt(5, [60, 180, 600]), 600_000);
  });

  test('only the last hour counts', () => {
    assert.equal(resumesInLastHour([0, 1_000, 3_600_000], 3_600_500), 2);
  });

  test('the delay setting is comma-separated seconds', () => {
    assert.deepEqual(parseDelays('30, 90,x,-1', [60]), [30, 90]);
    assert.deepEqual(parseDelays('', [60, 180]), [60, 180]);
  });
});

describe('the prompt', () => {
  test('names the failure and asks to resume from the last finished step', () => {
    const prompt = resumePrompt('overloaded');
    assert.ok(prompt.includes('API エラー（overloaded）'));
    assert.ok(prompt.includes('最後に完了した手順の次から再開'));
    assert.ok(!prompt.includes('Continue from where you left off'));
  });
});

describe('the status file', () => {
  const WAITING: ResumeSessionStatus = {
    session_id: 'session-1',
    updated_at: '2026-10-02T10:00:00.000Z',
    phase: 'waiting',
    label: 'overloaded',
    due_at: '2026-10-02T10:01:00.000Z',
    attempt: 1,
    max_consecutive: 3,
    streak_started_at: '2026-10-02T10:00:00.000Z',
  };

  test('what is written is read back as it was', () => {
    assert.deepEqual(parseResumeStatus(serializeResumeStatus(WAITING)), WAITING);
  });

  test('a file caught half-written, or holding something else, is no status', () => {
    assert.equal(parseResumeStatus('{"phase": "wai'), undefined);
    assert.equal(parseResumeStatus('[]'), undefined);
    assert.equal(parseResumeStatus('null'), undefined);
  });
});
