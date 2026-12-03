// Tests of the pure parts the resume supervisor runs on: the failure report a
// harness leaves, the settings file a person tunes, and one session's run of
// failures and resumes with the status published for it.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/auto-resume/tests/resume-controller.test.ts

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

import {
  FAILURE_PAIRING_WINDOW_MS,
  failureDetailsOf,
  type FailureReport,
  isReportOfTurn,
  parseFailureReport,
} from '../core/failure-report.ts';
import {
  decideOnFailure,
  IDLE_RUN,
  phaseOfRun,
  type ResumeRun,
  runAfterAnswer,
  runAfterCancel,
  runAfterResume,
  runOfStatus,
  statusOfRun,
} from '../core/resume-controller.ts';
import { classifyFailure, type FailureVerdict } from '../core/resume-policy.ts';
import {
  DEFAULT_RESUME_SETTINGS,
  isUsageLimitResumed,
  parseResumeSettings,
  type ResumeSettings,
} from '../core/resume-settings.ts';
import type { ResumeSessionStatus } from '../core/session-status.ts';
import { SAMPLE_PROFILE } from './sample-provider-profile.ts';

/** The case shared with the Python tests of scripts/report_failure.py. */
interface FailureReportSample {
  /** The report the script writes for the sample's hook payload. */
  report: FailureReport;
}

/** One hour, the window of the hourly limit. */
const HOUR_MS = 60 * 60 * 1000;

/** A fixed time the run tests start from. */
const START_MS = Date.parse('2026-12-03T04:00:00.000Z');

/** A failure a retry is likely to get past. */
const OVERLOADED: FailureVerdict = { shouldResume: true, label: 'overloaded' };

/** A failure a retry cannot fix. */
const RATE_LIMITED: FailureVerdict = { shouldResume: false, label: 'rate_limit' };

/** A report with every field filled in. */
const FULL_REPORT: FailureReport = {
  session_id: 'session-1',
  reported_at: '2026-12-03T04:43:20.500Z',
  error: 'server_error',
  details: 'upstream connect error',
  message: 'API Error: 500 Internal Server Error',
};

/** Reads the sample shared with the Python tests. */
function readSample(): FailureReportSample {
  return JSON.parse(readFileSync(new URL('./failure-report-sample.json', import.meta.url), 'utf8'));
}

/** Returns the report's fields with some replaced, as the text of a report file. */
function reportText(fields: Record<string, unknown>): string {
  return JSON.stringify({ ...FULL_REPORT, ...fields });
}

/** Returns the report's fields with one removed, as the text of a report file. */
function reportTextWithout(fieldName: keyof FailureReport): string {
  const fields: Record<string, unknown> = { ...FULL_REPORT };
  delete fields[fieldName];

  return JSON.stringify(fields);
}

/** Returns a run with some fields replaced. */
function runWith(fields: Partial<ResumeRun>): ResumeRun {
  return { ...IDLE_RUN, ...fields };
}

/** Returns the settings with some values replaced. */
function settingsWith(values: Partial<ResumeSettings>): ResumeSettings {
  return { ...DEFAULT_RESUME_SETTINGS, ...values };
}

describe('the failure report', () => {
  test('a full report is read as it was written', () => {
    assert.deepEqual(parseFailureReport(JSON.stringify(FULL_REPORT)), FULL_REPORT);
  });

  test('the shared sample is read back as the report the script writes', () => {
    const sample = readSample();
    assert.deepEqual(parseFailureReport(JSON.stringify(sample.report)), sample.report);
  });

  test('the shared sample is classified as an overload by its message', () => {
    const report = parseFailureReport(JSON.stringify(readSample().report));
    assert.ok(report !== undefined);
    const reported = { error: report.error, details: failureDetailsOf(report) };
    assert.equal(classifyFailure(SAMPLE_PROFILE.failure, reported, undefined).label, 'overloaded');
  });

  test('a text that is not a JSON object is no report', () => {
    for (const fileText of ['{"session_id": "sess', '', '[]', '[{"session_id": "session-1"}]', 'null', '3', '"text"']) {
      assert.equal(parseFailureReport(fileText), undefined, fileText);
    }
  });

  test('a report without its session, its time or its word is no report', () => {
    for (const fieldName of ['session_id', 'reported_at', 'error'] as const) {
      assert.equal(parseFailureReport(reportTextWithout(fieldName)), undefined, `without ${fieldName}`);
      assert.equal(parseFailureReport(reportText({ [fieldName]: '' })), undefined, `empty ${fieldName}`);
      assert.equal(parseFailureReport(reportText({ [fieldName]: 42 })), undefined, `numeric ${fieldName}`);
    }
  });

  test('a report whose time is not a date is no report', () => {
    assert.equal(parseFailureReport(reportText({ reported_at: 'not a date' })), undefined);
  });

  test('details and a message that are not texts are read as null', () => {
    for (const value of [undefined, null, '', 42, ['text'], { text: 'text' }]) {
      const report = parseFailureReport(reportText({ details: value, message: value }));
      assert.ok(report !== undefined);
      assert.equal(report.details, null);
      assert.equal(report.message, null);
    }
  });

  test('a report belongs to a turn that ended within the window on either side', () => {
    const reportedAtMs = Date.parse(FULL_REPORT.reported_at);
    assert.ok(isReportOfTurn(FULL_REPORT, reportedAtMs));
    assert.ok(isReportOfTurn(FULL_REPORT, reportedAtMs + FAILURE_PAIRING_WINDOW_MS));
    assert.ok(isReportOfTurn(FULL_REPORT, reportedAtMs - FAILURE_PAIRING_WINDOW_MS));
  });

  test('a report one millisecond outside the window belongs to another turn on either side', () => {
    const reportedAtMs = Date.parse(FULL_REPORT.reported_at);
    assert.equal(isReportOfTurn(FULL_REPORT, reportedAtMs + FAILURE_PAIRING_WINDOW_MS + 1), false);
    assert.equal(isReportOfTurn(FULL_REPORT, reportedAtMs - FAILURE_PAIRING_WINDOW_MS - 1), false);
  });

  test('a given window replaces the default one', () => {
    const reportedAtMs = Date.parse(FULL_REPORT.reported_at);
    assert.ok(isReportOfTurn(FULL_REPORT, reportedAtMs + 5_000, 5_000));
    assert.equal(isReportOfTurn(FULL_REPORT, reportedAtMs + 5_001, 5_000), false);
  });

  test('the details for the classification join the details and the message', () => {
    assert.equal(failureDetailsOf(FULL_REPORT), 'upstream connect error\nAPI Error: 500 Internal Server Error');
  });

  test('the details for the classification are whichever of the two the harness gave', () => {
    assert.equal(failureDetailsOf({ ...FULL_REPORT, message: null }), 'upstream connect error');
    assert.equal(failureDetailsOf({ ...FULL_REPORT, details: null }), 'API Error: 500 Internal Server Error');
  });

  test('a report with neither details nor a message gives no details', () => {
    assert.equal(failureDetailsOf({ ...FULL_REPORT, details: null, message: null }), undefined);
  });
});

describe('the settings', () => {
  test('a missing, broken or non-object file gives the defaults', () => {
    for (const fileText of [undefined, '', '{"enabled": fal', '[]', '[{"enabled": false}]', 'null', '3']) {
      assert.deepEqual(parseResumeSettings(fileText), DEFAULT_RESUME_SETTINGS, String(fileText));
    }
  });

  test('the defaults are the values the resume always ran with, and a usage limit resumes after a minute', () => {
    assert.deepEqual(DEFAULT_RESUME_SETTINGS, {
      isEnabled: true,
      delaysSeconds: [60, 180, 600],
      maxConsecutive: 3,
      maxPerHour: 6,
      usageLimit: { isEnabled: true, marginSeconds: 60 },
      providers: {},
    });
  });

  test('valid values are kept as they are', () => {
    const stored = {
      enabled: false,
      delaysSeconds: [1, 2.5, 86_400],
      maxConsecutive: 20,
      maxPerHour: 1,
      usageLimit: { enabled: false, marginSeconds: 3600 },
      providers: { 'provider-a': { usageLimit: false }, 'provider-b': {} },
    };
    assert.deepEqual(parseResumeSettings(JSON.stringify(stored)), {
      isEnabled: false,
      delaysSeconds: [1, 2.5, 86_400],
      maxConsecutive: 20,
      maxPerHour: 1,
      usageLimit: { isEnabled: false, marginSeconds: 3600 },
      providers: { 'provider-a': { isUsageLimitEnabled: false }, 'provider-b': { isUsageLimitEnabled: true } },
    });
  });

  test('a usage-limit value of the wrong type or outside its range falls back on its own', () => {
    for (const marginSeconds of [-1, 3601, 1.5, '60', null]) {
      const settings = parseResumeSettings(JSON.stringify({ usageLimit: { enabled: false, marginSeconds } }));
      assert.deepEqual(settings.usageLimit, { isEnabled: false, marginSeconds: 60 }, String(marginSeconds));
    }

    for (const usageLimit of ['off', [], null, 5]) {
      const settings = parseResumeSettings(JSON.stringify({ usageLimit, maxPerHour: 10 }));
      assert.deepEqual(settings.usageLimit, DEFAULT_RESUME_SETTINGS.usageLimit, JSON.stringify(usageLimit));
      assert.equal(settings.maxPerHour, 10);
    }

    const zeroMargin = parseResumeSettings(JSON.stringify({ usageLimit: { marginSeconds: 0, enabled: 'no' } }));
    assert.deepEqual(zeroMargin.usageLimit, { isEnabled: true, marginSeconds: 0 });
  });

  test('a provider entry that is not an object is left out, and a flag of the wrong type reads as on', () => {
    const stored = { providers: { 'provider-a': true, 'provider-b': { usageLimit: 'no' }, 'provider-c': [] } };
    assert.deepEqual(parseResumeSettings(JSON.stringify(stored)).providers, {
      'provider-b': { isUsageLimitEnabled: true },
    });
    assert.deepEqual(parseResumeSettings(JSON.stringify({ providers: ['provider-a'] })).providers, {});
  });

  test('a usage limit is resumed unless it is off as a whole or for the provider', () => {
    const settings = parseResumeSettings(JSON.stringify({ providers: { 'provider-a': { usageLimit: false } } }));
    assert.equal(isUsageLimitResumed(settings, 'provider-a'), false);
    assert.equal(isUsageLimitResumed(settings, 'provider-b'), true);
    assert.equal(isUsageLimitResumed(settings, undefined), true);
    assert.equal(isUsageLimitResumed(settings, 'constructor'), true);

    const turnedOff = settingsWith({ usageLimit: { isEnabled: false, marginSeconds: 60 } });
    assert.equal(isUsageLimitResumed(turnedOff, 'provider-b'), false);
  });

  test('a limit outside its range or not a whole number falls back on its own', () => {
    for (const maxConsecutive of [0, 21, 2.5, '5', null]) {
      const settings = parseResumeSettings(JSON.stringify({ maxConsecutive, maxPerHour: 10 }));
      assert.equal(settings.maxConsecutive, DEFAULT_RESUME_SETTINGS.maxConsecutive, String(maxConsecutive));
      assert.equal(settings.maxPerHour, 10);
    }

    for (const maxPerHour of [0, 61, 1.5, '6']) {
      const settings = parseResumeSettings(JSON.stringify({ maxConsecutive: 5, maxPerHour }));
      assert.equal(settings.maxPerHour, DEFAULT_RESUME_SETTINGS.maxPerHour, String(maxPerHour));
      assert.equal(settings.maxConsecutive, 5);
    }
  });

  test('an enabled flag that is not a boolean falls back on its own', () => {
    const settings = parseResumeSettings(JSON.stringify({ enabled: 'false', maxConsecutive: 5 }));
    assert.equal(settings.isEnabled, DEFAULT_RESUME_SETTINGS.isEnabled);
    assert.equal(settings.maxConsecutive, 5);
  });

  test('a list of waits that is empty or holds one invalid wait falls back as a whole on its own', () => {
    const invalidLists: unknown[] = [[], [0, 60], [60, 86_401], [60, '180'], [60, null], [-5], 60, '60,180'];
    for (const delaysSeconds of invalidLists) {
      const settings = parseResumeSettings(JSON.stringify({ delaysSeconds, maxPerHour: 10 }));
      assert.deepEqual(settings.delaysSeconds, DEFAULT_RESUME_SETTINGS.delaysSeconds, JSON.stringify(delaysSeconds));
      assert.equal(settings.maxPerHour, 10);
    }
  });

  test('the returned waits are a copy of the list the file holds', (context) => {
    const parseSpy = context.mock.method(JSON, 'parse');
    const settings = parseResumeSettings('{"delaysSeconds": [5, 30]}');
    const parsedFields = parseSpy.mock.calls[0]?.result as { delaysSeconds: number[] };

    assert.deepEqual(settings.delaysSeconds, [5, 30]);
    assert.notEqual(settings.delaysSeconds, parsedFields.delaysSeconds);
  });
});

describe('a failure', () => {
  test('a failure a retry cannot fix leaves the run as it was', () => {
    const run = runWith({ consecutiveCount: 1, resumedAtMs: [START_MS - 1_000], streakStartedAtMs: START_MS - 5_000 });
    const decision = decideOnFailure(run, RATE_LIMITED, START_MS, DEFAULT_RESUME_SETTINGS);

    assert.equal(decision.kind, 'not-resumable');
    assert.deepEqual(decision.run, run);
  });

  test('a failure while resumes are off leaves the run as it was', () => {
    const run = runWith({ consecutiveCount: 1, streakStartedAtMs: START_MS - 5_000 });
    const decision = decideOnFailure(run, OVERLOADED, START_MS, settingsWith({ isEnabled: false }));

    assert.equal(decision.kind, 'off');
    assert.deepEqual(decision.run, run);
  });

  test('a failure that is not resumed still replaces a resume that was pending', () => {
    const run = runWith({ consecutiveCount: 1, pending: { label: 'overloaded', dueAtMs: START_MS + 60_000 } });

    const notResumable = decideOnFailure(run, RATE_LIMITED, START_MS, DEFAULT_RESUME_SETTINGS);
    const turnedOff = decideOnFailure(run, OVERLOADED, START_MS, settingsWith({ isEnabled: false }));

    assert.deepEqual(notResumable.run, { ...run, pending: null });
    assert.deepEqual(turnedOff.run, { ...run, pending: null });
  });

  test('the first failure schedules the first resume after the first wait and starts the run', () => {
    const decision = decideOnFailure(IDLE_RUN, OVERLOADED, START_MS, DEFAULT_RESUME_SETTINGS);

    assert.ok(decision.kind === 'scheduled');
    assert.equal(decision.delayMs, 60_000);
    assert.equal(decision.attempt, 1);
    assert.deepEqual(decision.run, {
      consecutiveCount: 0,
      resumedAtMs: [],
      streakStartedAtMs: START_MS,
      pending: { label: 'overloaded', dueAtMs: START_MS + 60_000 },
      gaveUpLabel: null,
    });
  });

  test('the wait grows with the resumes in a row and holds at the last one', () => {
    const settings = settingsWith({ maxConsecutive: 5 });
    const expectedDelaysMs = [60_000, 180_000, 600_000, 600_000, 600_000];
    expectedDelaysMs.forEach((expectedDelayMs, consecutiveCount) => {
      const run = runWith({ consecutiveCount, streakStartedAtMs: START_MS - 1_000 });
      const decision = decideOnFailure(run, OVERLOADED, START_MS, settings);

      assert.ok(decision.kind === 'scheduled', `after ${consecutiveCount} resumes`);
      assert.equal(decision.delayMs, expectedDelayMs);
      assert.equal(decision.attempt, consecutiveCount + 1);
      assert.equal(decision.run.streakStartedAtMs, START_MS - 1_000);
      assert.deepEqual(decision.run.pending, { label: 'overloaded', dueAtMs: START_MS + expectedDelayMs });
    });
  });

  test('a failure at the limit of resumes in a row gives up and keeps no pending resume', () => {
    const run = runWith({
      consecutiveCount: 3,
      resumedAtMs: [START_MS - 30_000],
      streakStartedAtMs: START_MS - 60_000,
      pending: { label: 'server_error', dueAtMs: START_MS + 1_000 },
    });
    const decision = decideOnFailure(run, OVERLOADED, START_MS, DEFAULT_RESUME_SETTINGS);

    assert.equal(decision.kind, 'gave-up');
    assert.deepEqual(decision.run, { ...run, pending: null, gaveUpLabel: 'overloaded' });
  });

  test('a failure at the hourly limit gives up even at the start of a run', () => {
    const resumedAtMs = [1, 2, 3, 4, 5, 6].map((minutes) => START_MS - (minutes * 60_000));
    const decision = decideOnFailure(runWith({ resumedAtMs }), OVERLOADED, START_MS, DEFAULT_RESUME_SETTINGS);

    assert.equal(decision.kind, 'gave-up');
    assert.equal(decision.run.pending, null);
    assert.equal(decision.run.gaveUpLabel, 'overloaded');
    assert.equal(decision.run.streakStartedAtMs, START_MS);
  });

  test('a resume an hour old no longer counts toward the hourly limit', () => {
    const resumedAtMs = [START_MS - HOUR_MS, ...[1, 2, 3, 4, 5].map((minutes) => START_MS - (minutes * 60_000))];
    const decision = decideOnFailure(runWith({ resumedAtMs }), OVERLOADED, START_MS, DEFAULT_RESUME_SETTINGS);

    assert.equal(decision.kind, 'scheduled');
  });

  test('a failure under the limits after giving up schedules again and clears the given-up failure', () => {
    const run = runWith({ consecutiveCount: 1, streakStartedAtMs: START_MS - 60_000, gaveUpLabel: 'overloaded' });
    const decision = decideOnFailure(run, OVERLOADED, START_MS, DEFAULT_RESUME_SETTINGS);

    assert.equal(decision.kind, 'scheduled');
    assert.equal(decision.run.gaveUpLabel, null);
  });
});

describe('the run after an event', () => {
  test('a sent resume counts once, drops the hour-old records and clears the pending resume', () => {
    const run = runWith({
      consecutiveCount: 1,
      resumedAtMs: [START_MS - HOUR_MS - 1, START_MS - HOUR_MS, START_MS - HOUR_MS + 1],
      streakStartedAtMs: START_MS - 120_000,
      pending: { label: 'overloaded', dueAtMs: START_MS },
    });

    assert.deepEqual(runAfterResume(run, START_MS), {
      consecutiveCount: 2,
      resumedAtMs: [START_MS - HOUR_MS + 1, START_MS],
      streakStartedAtMs: START_MS - 120_000,
      pending: null,
      gaveUpLabel: null,
    });
  });

  test('a dropped resume clears only the pending resume', () => {
    const run = runWith({
      consecutiveCount: 2,
      resumedAtMs: [START_MS - 1_000],
      streakStartedAtMs: START_MS - 120_000,
      pending: { label: 'overloaded', dueAtMs: START_MS + 60_000 },
    });

    assert.deepEqual(runAfterCancel(run), { ...run, pending: null });
  });

  test('an answer ends the run and keeps only the records for the hourly limit', () => {
    const run = runWith({
      consecutiveCount: 3,
      resumedAtMs: [START_MS - 2_000, START_MS - 1_000],
      streakStartedAtMs: START_MS - 120_000,
      gaveUpLabel: 'overloaded',
    });

    assert.deepEqual(runAfterAnswer(run), { ...IDLE_RUN, resumedAtMs: [START_MS - 2_000, START_MS - 1_000] });
  });
});

describe('what a display shows', () => {
  test('a run with a pending resume is waiting', () => {
    assert.equal(phaseOfRun(runWith({ pending: { label: 'overloaded', dueAtMs: START_MS } })), 'waiting');
  });

  test('a run that gave up without a pending resume has given up', () => {
    assert.equal(phaseOfRun(runWith({ gaveUpLabel: 'overloaded' })), 'gave_up');
  });

  test('a run with neither is idle', () => {
    assert.equal(phaseOfRun(IDLE_RUN), 'idle');
    assert.equal(phaseOfRun(runAfterCancel(runWith({ streakStartedAtMs: START_MS, consecutiveCount: 1 }))), 'idle');
  });

  test('an idle run publishes no failure, no time and no run start', () => {
    const run = runWith({ consecutiveCount: 1, streakStartedAtMs: START_MS - 60_000 });
    assert.deepEqual(statusOfRun(run, 'session-1', 'agent-1', START_MS, DEFAULT_RESUME_SETTINGS), {
      session_id: 'session-1',
      agent_id: 'agent-1',
      updated_at: '2026-12-03T04:00:00.000Z',
      phase: 'idle',
      label: null,
      due_at: null,
      attempt: 2,
      max_consecutive: 3,
      streak_started_at: null,
    });
  });

  test('a waiting run publishes its failure, when the resume is due and the next resume in a row', () => {
    const run = runWith({
      consecutiveCount: 1,
      streakStartedAtMs: START_MS - 60_000,
      pending: { label: 'overloaded', dueAtMs: START_MS + 180_000 },
    });
    assert.deepEqual(statusOfRun(run, 'session-1', 'agent-1', START_MS, settingsWith({ maxConsecutive: 5 })), {
      session_id: 'session-1',
      agent_id: 'agent-1',
      updated_at: '2026-12-03T04:00:00.000Z',
      phase: 'waiting',
      label: 'overloaded',
      due_at: '2026-12-03T04:03:00.000Z',
      attempt: 2,
      max_consecutive: 5,
      streak_started_at: '2026-12-03T03:59:00.000Z',
    });
  });

  test('a run that gave up publishes the failure it gave up on and no due time', () => {
    const run = runWith({ consecutiveCount: 3, streakStartedAtMs: START_MS - 60_000, gaveUpLabel: 'server_error' });
    assert.deepEqual(statusOfRun(run, 'session-1', 'agent-1', START_MS, DEFAULT_RESUME_SETTINGS), {
      session_id: 'session-1',
      agent_id: 'agent-1',
      updated_at: '2026-12-03T04:00:00.000Z',
      phase: 'gave_up',
      label: 'server_error',
      due_at: null,
      attempt: 4,
      max_consecutive: 3,
      streak_started_at: '2026-12-03T03:59:00.000Z',
    });
  });

  test('the published attempt of a scheduled resume is the attempt the decision names', () => {
    const decision = decideOnFailure(runWith({ consecutiveCount: 1 }), OVERLOADED, START_MS, DEFAULT_RESUME_SETTINGS);
    assert.ok(decision.kind === 'scheduled');
    const status = statusOfRun(decision.run, 'session-1', 'agent-1', START_MS, DEFAULT_RESUME_SETTINGS);
    assert.equal(status.attempt, decision.attempt);
  });
});

describe('a run rebuilt from its status file', () => {
  /** Returns the status a waiting run publishes, with some fields replaced. */
  function waitingStatus(fields: Partial<ResumeSessionStatus>): Partial<ResumeSessionStatus> {
    const run = runWith({
      consecutiveCount: 1,
      streakStartedAtMs: START_MS - 60_000,
      pending: { label: 'usage_limit', dueAtMs: START_MS + (5 * HOUR_MS) },
    });

    return { ...statusOfRun(run, 'session-1', 'agent-1', START_MS, DEFAULT_RESUME_SETTINGS), ...fields };
  }

  test('a waiting run comes back with its resume, its count and the start of its run', () => {
    assert.deepEqual(runOfStatus(waitingStatus({})), {
      consecutiveCount: 1,
      resumedAtMs: [],
      streakStartedAtMs: START_MS - 60_000,
      pending: { label: 'usage_limit', dueAtMs: START_MS + (5 * HOUR_MS) },
      gaveUpLabel: null,
    });
  });

  test('a run that gave up comes back given up', () => {
    const run = runWith({ consecutiveCount: 3, streakStartedAtMs: START_MS - 60_000, gaveUpLabel: 'overloaded' });
    const status = statusOfRun(run, 'session-1', 'agent-1', START_MS, DEFAULT_RESUME_SETTINGS);

    assert.deepEqual(runOfStatus(status), run);
  });

  test('an idle status, or one missing its failure or its time, holds nothing to carry on with', () => {
    assert.equal(runOfStatus(waitingStatus({ phase: 'idle', label: null, due_at: null })), undefined);
    assert.equal(runOfStatus(waitingStatus({ label: null })), undefined);
    assert.equal(runOfStatus(waitingStatus({ due_at: 'not a time' })), undefined);
    assert.equal(runOfStatus({}), undefined);
  });

  test('a missing count or start reads as the first resume of a run of unknown start', () => {
    const { attempt: _attempt, streak_started_at: _streak, ...fields } = waitingStatus({});
    const run = runOfStatus(fields);

    assert.equal(run?.consecutiveCount, 0);
    assert.equal(run?.streakStartedAtMs, null);
  });
});

describe('a failure that waits for a used-up quota', () => {
  const RESET_AT_MS = START_MS + (30 * HOUR_MS);
  const USAGE_LIMITED: FailureVerdict = { shouldResume: true, label: 'usage_limit', dueAtMs: RESET_AT_MS };
  const settings = DEFAULT_RESUME_SETTINGS;

  test('waits until the reset, however long, instead of the configured waits', () => {
    const decision = decideOnFailure(IDLE_RUN, USAGE_LIMITED, START_MS, DEFAULT_RESUME_SETTINGS);

    assert.ok(decision.kind === 'scheduled');
    assert.equal(decision.delayMs, 30 * HOUR_MS);
    assert.deepEqual(decision.run.pending, { label: 'usage_limit', dueAtMs: START_MS + (30 * HOUR_MS) });
  });

  test('waits for nothing when the reset has passed', () => {
    const decision = decideOnFailure(IDLE_RUN, { ...USAGE_LIMITED, dueAtMs: START_MS - 1 }, START_MS, settings);

    assert.ok(decision.kind === 'scheduled');
    assert.equal(decision.delayMs, 0);
  });

  test('counts toward the limit of resumes in a row', () => {
    const run = runWith({ consecutiveCount: 3, streakStartedAtMs: START_MS - 60_000 });

    assert.equal(decideOnFailure(run, USAGE_LIMITED, START_MS, DEFAULT_RESUME_SETTINGS).kind, 'gave-up');
  });

  test('counts toward the hourly limit', () => {
    const resumedAtMs = [1, 2, 3, 4, 5, 6].map((minutes) => START_MS - (minutes * 60_000));

    assert.equal(decideOnFailure(runWith({ resumedAtMs }), USAGE_LIMITED, START_MS, settings).kind, 'gave-up');
  });
});

describe('a whole run', () => {
  test('failures and resumes in turn run up to the limit, give up, and start over after an answer', () => {
    const settings = DEFAULT_RESUME_SETTINGS;
    const turnLengthMs = 5_000;
    let run: ResumeRun = IDLE_RUN;
    let nowMs = START_MS;

    for (let attempt = 1; attempt <= settings.maxConsecutive; attempt += 1) {
      const decision = decideOnFailure(run, OVERLOADED, nowMs, settings);
      assert.ok(decision.kind === 'scheduled', `failure ${attempt}`);
      assert.equal(decision.attempt, attempt);
      assert.equal(decision.delayMs, settings.delaysSeconds[attempt - 1] * 1000);
      assert.equal(decision.run.streakStartedAtMs, START_MS);
      assert.equal(phaseOfRun(decision.run), 'waiting');

      const status = statusOfRun(decision.run, 'session-1', 'agent-1', nowMs, settings);
      assert.equal(status.attempt, attempt);
      assert.equal(status.streak_started_at, new Date(START_MS).toISOString());

      nowMs = decision.run.pending?.dueAtMs ?? nowMs;
      run = runAfterResume(decision.run, nowMs);
      assert.equal(run.consecutiveCount, attempt);
      assert.equal(phaseOfRun(run), 'idle');
      nowMs += turnLengthMs;
    }

    const lastDecision = decideOnFailure(run, OVERLOADED, nowMs, settings);
    assert.equal(lastDecision.kind, 'gave-up');
    assert.equal(lastDecision.run.gaveUpLabel, 'overloaded');
    assert.equal(lastDecision.run.pending, null);
    assert.equal(lastDecision.run.streakStartedAtMs, START_MS);
    assert.equal(phaseOfRun(lastDecision.run), 'gave_up');

    const answeredRun = runAfterAnswer(lastDecision.run);
    assert.equal(phaseOfRun(answeredRun), 'idle');
    assert.equal(answeredRun.resumedAtMs.length, settings.maxConsecutive);

    nowMs += turnLengthMs;
    const freshDecision = decideOnFailure(answeredRun, OVERLOADED, nowMs, settings);
    assert.ok(freshDecision.kind === 'scheduled');
    assert.equal(freshDecision.attempt, 1);
    assert.equal(freshDecision.delayMs, settings.delaysSeconds[0] * 1000);
    assert.equal(freshDecision.run.streakStartedAtMs, nowMs);
  });
});
