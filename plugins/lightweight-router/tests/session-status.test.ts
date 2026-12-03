// The status file of one session: replacing one part of it, and its text.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/lightweight-router/tests/session-status.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { parseSessionStatus, serializeSessionStatus, withStatusPart } from '../core/session-status.ts';

describe('session status', () => {
  test('replaces one part and keeps the others', () => {
    const first = withStatusPart(
      { session_id: 'abc', updated_at: '2026-12-01T00:00:00.000Z' },
      { route: { line: 'LR shadow | haiku 0.80 → primary | 900ms', at: 't1', route: 'primary', confidence: 0.8 } },
      't1',
    );
    const second = withStatusPart(
      first,
      { guard: { line: 'LR guard | haiku report 0.90 → pass | 700ms', at: 't2', block: null, source: 'model' } },
      't2',
    );

    assert.equal(second.route?.route, 'primary');
    assert.equal(second.guard?.block, null);
    assert.equal(second.updated_at, 't2');
    assert.equal(second.session_id, 'abc');
  });

  test('what is written is read back as it was', () => {
    const status = { session_id: 'abc', updated_at: 't' };
    assert.deepEqual(parseSessionStatus(serializeSessionStatus(status)), status);
  });

  test('a file caught half-written, or holding something else, is no status', () => {
    assert.equal(parseSessionStatus('{"session_id": "a'), undefined);
    assert.equal(parseSessionStatus('[]'), undefined);
    assert.equal(parseSessionStatus('null'), undefined);
  });
});
