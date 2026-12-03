// The resume decisions on their own: which failures are resumed, by the
// provider's words and its usage, the waits, the hourly window, the prompt,
// and the status file a display reads.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/auto-resume/tests/resume-policy.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  failureWordsOf,
  type FailureWords,
  NO_FAILURE_WORDS,
  profileOf,
  type ProviderProfile,
} from '../core/provider-profile.ts';
import {
  classifyFailure,
  delayForAttempt,
  needsUsageReading,
  parseDelays,
  type ReportedFailure,
  resumePrompt,
  resumesInLastHour,
  USAGE_LIMIT_LABEL,
} from '../core/resume-policy.ts';
import { parseResumeStatus, type ResumeSessionStatus, serializeResumeStatus } from '../core/session-status.ts';
import type { UsageLimitState } from '../core/usage-limit.ts';
import { SAMPLE_PROFILE, SAMPLE_PROVIDER_ID } from './sample-provider-profile.ts';

/** The sample provider's words. */
const WORDS: FailureWords = SAMPLE_PROFILE.failure;

/** When the used-up quota of the usage readings starts over, plus the margin. */
const RESUME_AT_MS = Date.parse('2026-12-03T10:01:00.000Z');

/** The usage readings a failure may come with; undefined is a usage that could not be read. */
const USAGE_STATES: Record<string, UsageLimitState | undefined> = {
  'unread': undefined,
  'clear': { kind: 'clear' },
  'exhausted': { kind: 'exhausted', resumeAtMs: RESUME_AT_MS },
  'exhausted without a reset': { kind: 'exhausted-without-reset' },
};

/** Returns a report of the word with no details. */
function reportOf(error: string, details?: string): ReportedFailure {
  return { error, details };
}

describe('classification by the words alone', () => {
  const cases: [string, string | undefined, boolean, string][] = [
    ['overloaded', undefined, true, 'overloaded'],
    ['unknown', 'API Error: 529 {"type":"overloaded_error"}', true, 'overloaded'],
    ['server_error', undefined, true, 'server_error'],
    ['server_error', 'API Error: 529 Overloaded.', true, 'overloaded'],
    ['unknown', 'Stream stalled: no data for 300 s', true, 'connection'],
    ['unknown', 'idle timeout', true, 'connection'],
    ['unknown', 'connect ECONNREFUSED 127.0.0.1:443', true, 'connection'],
    ['unknown', 'something else', false, 'unknown'],
    ['unknown', undefined, false, 'unknown'],
    ['rate_limit', undefined, false, 'rate_limit'],
    ['authentication_failed', undefined, false, 'authentication_failed'],
    ['billing_error', undefined, false, 'billing_error'],
    ['invalid_request', undefined, false, 'invalid_request'],
    ['max_output_tokens', undefined, false, 'max_output_tokens'],
  ];
  for (const [error, details, isResumed, label] of cases) {
    test(`${error} / ${details ?? '-'}`, () => {
      const verdict = classifyFailure(WORDS, reportOf(error, details), undefined);
      assert.equal(verdict.shouldResume, isResumed);
      assert.equal(verdict.label, label);
      assert.equal(verdict.dueAtMs, undefined);
    });
  }
});

describe('classification by the words and the usage (the design\'s table)', () => {
  /** One row: the report, the usage readings it holds for, and the verdict. */
  interface Row {
    /** What the row is. */
    name: string;

    /** The report, or undefined for none. */
    report: ReportedFailure | undefined;

    /** The names of the usage readings in `USAGE_STATES` the row holds for. */
    usages: string[];

    /** Whether the failure is resumed. */
    isResumed: boolean;

    /** The label. */
    label: string;

    /** When the resume is due, or undefined for the configured waits. */
    dueAtMs: number | undefined;
  }

  const rows: Row[] = [
    {
      name: 'a transient word, whatever the usage',
      report: reportOf('overloaded'),
      usages: ['unread', 'clear', 'exhausted', 'exhausted without a reset'],
      isResumed: true,
      label: 'overloaded',
      dueAtMs: undefined,
    },
    {
      name: 'a usage-limit word with a used-up quota',
      report: reportOf('rate_limit'),
      usages: ['exhausted'],
      isResumed: true,
      label: USAGE_LIMIT_LABEL,
      dueAtMs: RESUME_AT_MS,
    },
    {
      name: 'a usage-limit word without a used-up quota is a short rate limit',
      report: reportOf('rate_limit'),
      usages: ['clear'],
      isResumed: true,
      label: 'rate_limit',
      dueAtMs: undefined,
    },
    {
      name: 'a usage-limit word with a used-up quota but no reset to come waits the configured delays',
      report: reportOf('rate_limit'),
      usages: ['exhausted without a reset'],
      isResumed: true,
      label: 'rate_limit',
      dueAtMs: undefined,
    },
    {
      name: 'a usage-limit word without a reading of the usage is left alone as before',
      report: reportOf('rate_limit'),
      usages: ['unread'],
      isResumed: false,
      label: 'rate_limit',
      dueAtMs: undefined,
    },
    {
      name: 'no report with a used-up quota',
      report: undefined,
      usages: ['exhausted'],
      isResumed: true,
      label: USAGE_LIMIT_LABEL,
      dueAtMs: RESUME_AT_MS,
    },
    {
      name: 'no report with a used-up quota but no reset to come waits the configured delays',
      report: undefined,
      usages: ['exhausted without a reset'],
      isResumed: true,
      label: USAGE_LIMIT_LABEL,
      dueAtMs: undefined,
    },
    {
      name: 'no report without a used-up quota',
      report: undefined,
      usages: ['unread', 'clear'],
      isResumed: false,
      label: 'unreported',
      dueAtMs: undefined,
    },
    {
      name: 'any other word, whatever the usage',
      report: reportOf('authentication_failed'),
      usages: ['unread', 'clear', 'exhausted', 'exhausted without a reset'],
      isResumed: false,
      label: 'authentication_failed',
      dueAtMs: undefined,
    },
  ];
  for (const row of rows) {
    for (const usageName of row.usages) {
      test(`${row.name} (usage ${usageName})`, () => {
        const verdict = classifyFailure(WORDS, row.report, USAGE_STATES[usageName]);
        assert.equal(verdict.shouldResume, row.isResumed);
        assert.equal(verdict.label, row.label);
        assert.equal(verdict.dueAtMs, row.dueAtMs);
      });
    }
  }
});

describe('the reading of the usage', () => {
  test('is needed without a report and for a usage-limit word', () => {
    assert.equal(needsUsageReading(WORDS, undefined), true);
    assert.equal(needsUsageReading(WORDS, reportOf('rate_limit')), true);
  });

  test('is not needed for a transient word or any other word', () => {
    assert.equal(needsUsageReading(WORDS, reportOf('overloaded')), false);
    assert.equal(needsUsageReading(WORDS, reportOf('rate_limit', 'API Error: 529')), false);
    assert.equal(needsUsageReading(WORDS, reportOf('authentication_failed')), false);
  });
});

describe('the provider profiles', () => {
  const otherProfile: ProviderProfile = { providerIds: ['other-provider', 'other-alias'], failure: NO_FAILURE_WORDS };

  test('a provider is found by any of its names', () => {
    assert.equal(profileOf([SAMPLE_PROFILE, otherProfile], SAMPLE_PROVIDER_ID), SAMPLE_PROFILE);
    assert.equal(profileOf([SAMPLE_PROFILE, otherProfile], 'other-alias'), otherProfile);
  });

  test('a provider no profile names, or no provider, reads no words', () => {
    assert.equal(profileOf([SAMPLE_PROFILE], 'unknown-provider'), undefined);
    assert.equal(failureWordsOf([SAMPLE_PROFILE], 'unknown-provider'), NO_FAILURE_WORDS);
    assert.equal(failureWordsOf([SAMPLE_PROFILE], undefined), NO_FAILURE_WORDS);
  });

  test('without words no report is resumed, but a used-up quota still is', () => {
    assert.equal(classifyFailure(NO_FAILURE_WORDS, reportOf('overloaded'), undefined).shouldResume, false);
    assert.equal(classifyFailure(NO_FAILURE_WORDS, reportOf('overloaded'), USAGE_STATES.exhausted).shouldResume, false);
    assert.deepEqual(classifyFailure(NO_FAILURE_WORDS, undefined, USAGE_STATES.exhausted), {
      shouldResume: true,
      label: USAGE_LIMIT_LABEL,
      dueAtMs: RESUME_AT_MS,
    });
  });

  test('a detail pattern that is not a valid expression never matches', () => {
    const words: FailureWords = {
      transient: [{ label: 'broken', details: ['(unclosed'] }, { label: 'fallback', errors: ['unknown'] }],
      usageLimitErrors: [],
    };
    assert.equal(classifyFailure(words, reportOf('unknown', '(unclosed'), undefined).label, 'fallback');
  });

  test('a rule with neither words nor details matches any report', () => {
    const words: FailureWords = { transient: [{ label: 'anything' }], usageLimitErrors: [] };
    assert.equal(classifyFailure(words, reportOf('whatever'), undefined).label, 'anything');
  });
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

  test('says a usage limit stopped the work and the resume follows its reset', () => {
    const prompt = resumePrompt(USAGE_LIMIT_LABEL);
    assert.ok(prompt.includes('利用上限で中断'));
    assert.ok(prompt.includes('リセット後に再開'));
    assert.ok(!prompt.includes('API エラー'));
    assert.ok(prompt.includes('最後に完了した手順の次から再開'));
  });
});

describe('the status file', () => {
  const WAITING: ResumeSessionStatus = {
    session_id: 'session-1',
    agent_id: 'agent-1',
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

  test('a file an older writer left, without the agent, is still read', () => {
    const { agent_id: _agentId, ...olderStatus } = WAITING;
    const status = parseResumeStatus(JSON.stringify(olderStatus));
    assert.equal(status?.agent_id, undefined);
    assert.equal(status?.phase, 'waiting');
  });

  test('a file caught half-written, or holding something else, is no status', () => {
    assert.equal(parseResumeStatus('{"phase": "wai'), undefined);
    assert.equal(parseResumeStatus('[]'), undefined);
    assert.equal(parseResumeStatus('null'), undefined);
  });
});
