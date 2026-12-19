import assert from 'node:assert/strict';
import { test } from 'node:test';

import { nativeSessionId as lrSessionId } from '../shared/provider-sessions/session-id';

const SESSION_ID = '1b9b4348-9f22-4cb2-be8e-f286f3ca5be0';

test('LR reads the same session ID as the Antigravity Stop hook', () => {
  const wrapped = `plugin:${JSON.stringify({ version: 1, data: { sessionId: SESSION_ID } })}`;
  assert.equal(lrSessionId('antigravity', wrapped), SESSION_ID);
  assert.equal(lrSessionId('antigravity-custom', wrapped), SESSION_ID);
  const switched = { version: 2, data: { sessionId: SESSION_ID, previous: [{ sessionId: 'old' }] } };
  assert.equal(lrSessionId('antigravity-custom', 'plugin:' + JSON.stringify(switched)), SESSION_ID);
  assert.equal(lrSessionId('antigravity', SESSION_ID), SESSION_ID);
  assert.equal(lrSessionId('claude', SESSION_ID), SESSION_ID);
  assert.equal(lrSessionId('codex', SESSION_ID), SESSION_ID);
  assert.equal(lrSessionId('codex', wrapped), undefined);
});

test('LR rejects missing or invalid IDs before it looks for a status file', () => {
  for (const persistenceId of [
    undefined,
    '../status',
    'plugin:{',
    'plugin:null',
    'plugin:{"version":1,"data":{"sessionId":"../status"}}',
    'plugin:{"version":2,"data":{"sessionId":"valid-but-unknown-shape"}}',
  ]) {
    assert.equal(lrSessionId('antigravity', persistenceId), undefined, persistenceId);
  }
});
