// Tests of the scheduled messages' pure parts: how a person writes the time,
// the scheduling command, and the per-agent file.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/auto-resume/tests/scheduled-post.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  parseScheduleCommand,
  parseScheduledPosts,
  parseScheduleTime,
  type ScheduledPostRecord,
  serializeScheduledPosts,
} from '../core/scheduled-post.ts';

/** One minute. */
const MINUTE_MS = 60_000;

/** One hour. */
const HOUR_MS = 60 * MINUTE_MS;

/** 14:20 in a time zone nine hours east of UTC, the time every test reads the time at. */
const NOW_MS = Date.parse('2026-12-03T05:20:00.000Z');

/** The offset of that time zone, in minutes. */
const EAST_OFFSET = 9 * 60;

/** A message as the file holds it. */
const RECORD: ScheduledPostRecord = {
  id: 'post-1',
  text: 'ビルドの結果を確認して\n二行目',
  due_at: '2026-12-03T06:00:00.000Z',
  active_turn_behavior: 'interrupt',
  created_at: '2026-12-03T05:20:00.000Z',
};

describe('a time of day', () => {
  test('later today is today, in the person\'s time zone', () => {
    assert.deepEqual(parseScheduleTime('15:00', NOW_MS, EAST_OFFSET), {
      kind: 'at',
      dueAtMs: Date.parse('2026-12-03T06:00:00.000Z'),
    });
    assert.deepEqual(parseScheduleTime('9:05', NOW_MS, 0), {
      kind: 'at',
      dueAtMs: Date.parse('2026-12-03T09:05:00.000Z'),
    });
  });

  test('that has passed today, or is now, is tomorrow', () => {
    assert.deepEqual(parseScheduleTime('14:00', NOW_MS, EAST_OFFSET), {
      kind: 'at',
      dueAtMs: Date.parse('2026-12-04T05:00:00.000Z'),
    });
    assert.deepEqual(parseScheduleTime('14:20', NOW_MS, EAST_OFFSET), {
      kind: 'at',
      dueAtMs: Date.parse('2026-12-04T05:20:00.000Z'),
    });
  });

  test('is read on the person\'s own date in a zone west of UTC', () => {
    // Five hours west of UTC it is 00:20, so the UTC date is the same but both times fall later.
    assert.deepEqual(parseScheduleTime('23:30', NOW_MS, -300), {
      kind: 'at',
      dueAtMs: Date.parse('2026-12-04T04:30:00.000Z'),
    });
    assert.deepEqual(parseScheduleTime('00:00', NOW_MS, -300), {
      kind: 'at',
      dueAtMs: Date.parse('2026-12-04T05:00:00.000Z'),
    });
    assert.deepEqual(parseScheduleTime('00:30', NOW_MS, -300), {
      kind: 'at',
      dueAtMs: Date.parse('2026-12-03T05:30:00.000Z'),
    });
  });

  test('outside the clock is no time', () => {
    for (const spec of ['24:00', '12:60', '1:5', '123:00', ':30']) {
      assert.equal(parseScheduleTime(spec, NOW_MS, EAST_OFFSET), undefined, spec);
    }
  });
});

describe('a wait from now', () => {
  const cases: [string, number][] = [
    ['30m', 30 * MINUTE_MS],
    ['2h', 2 * HOUR_MS],
    ['1h30m', 90 * MINUTE_MS],
    ['90m', 90 * MINUTE_MS],
    ['2H', 2 * HOUR_MS],
    [' 45m ', 45 * MINUTE_MS],
    ['200h', 200 * HOUR_MS],
  ];
  for (const [spec, waitMs] of cases) {
    test(spec, () => {
      assert.deepEqual(parseScheduleTime(spec, NOW_MS, EAST_OFFSET), { kind: 'at', dueAtMs: NOW_MS + waitMs });
    });
  }

  test('of nothing, or written another way, is no time', () => {
    for (const spec of ['0m', '0h0m', '', 'h', '30', '30s', '1d', '-5m', '1.5h', '30m1h', 'soon']) {
      assert.equal(parseScheduleTime(spec, NOW_MS, EAST_OFFSET), undefined, spec);
    }
  });
});

describe('the reset of the quota', () => {
  test('is left for whoever schedules to look up, however it is cased', () => {
    assert.deepEqual(parseScheduleTime('reset', NOW_MS, EAST_OFFSET), { kind: 'reset' });
    assert.deepEqual(parseScheduleTime('Reset', NOW_MS, EAST_OFFSET), { kind: 'reset' });
  });
});

describe('the scheduling command', () => {
  test('takes the time and the message, waiting for a running turn', () => {
    assert.deepEqual(parseScheduleCommand('15:00 ビルドの結果を確認して'), {
      when: '15:00',
      activeTurnBehavior: 'queue',
      text: 'ビルドの結果を確認して',
    });
  });

  test('stops a running turn with the option after the time', () => {
    assert.deepEqual(parseScheduleCommand('2h --interrupt 進捗を報告して'), {
      when: '2h',
      activeTurnBehavior: 'interrupt',
      text: '進捗を報告して',
    });
    assert.equal(parseScheduleCommand('2h --queue 進捗を報告して')?.activeTurnBehavior, 'queue');
  });

  test('keeps the message\'s own lines and an option-like word that is not one', () => {
    assert.deepEqual(parseScheduleCommand('  reset   続きを\nお願いします  '), {
      when: 'reset',
      activeTurnBehavior: 'queue',
      text: '続きを\nお願いします',
    });
    assert.equal(parseScheduleCommand('30m --verbose で実行して')?.text, '--verbose で実行して');
    assert.equal(parseScheduleCommand('30m --interrupted 理由')?.text, '--interrupted 理由');
  });

  test('without a message is no command', () => {
    for (const argumentText of ['', '   ', '15:00', '15:00   ', '2h --interrupt', '2h --interrupt  ']) {
      assert.equal(parseScheduleCommand(argumentText), undefined, JSON.stringify(argumentText));
    }
  });
});

describe('the file of an agent\'s messages', () => {
  test('what is written is read back as it was', () => {
    const fileText = serializeScheduledPosts('agent-1', [RECORD], NOW_MS);
    const parsed = JSON.parse(fileText) as Record<string, unknown>;

    assert.equal(parsed.agent_id, 'agent-1');
    assert.equal(parsed.updated_at, '2026-12-03T05:20:00.000Z');
    assert.deepEqual(parseScheduledPosts(fileText), [RECORD]);
  });

  test('a message that cannot be sent is left out on its own', () => {
    const posts: unknown[] = [
      RECORD,
      { ...RECORD, id: '' },
      { ...RECORD, text: 42 },
      { ...RECORD, due_at: 'tomorrow' },
      'text',
      null,
    ];
    assert.deepEqual(parseScheduledPosts(JSON.stringify({ posts })), [RECORD]);
  });

  test('a missing behavior waits for the turn, and a missing creation time reads as the due time', () => {
    const { active_turn_behavior: _behavior, created_at: _createdAt, ...fields } = RECORD;
    assert.deepEqual(parseScheduledPosts(JSON.stringify({ posts: [{ ...fields, active_turn_behavior: 'other' }] })), [
      { ...fields, active_turn_behavior: 'queue', created_at: RECORD.due_at },
    ]);
  });

  test('a file caught half-written, or holding something else, holds no messages', () => {
    for (const fileText of ['{"posts": [', '[]', 'null', '{}', '{"posts": "none"}']) {
      assert.equal(parseScheduledPosts(fileText), undefined, fileText);
    }
  });
});
