import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EN_MESSAGES } from '../plugins/resource-control/client/locales/en';
import { JA_MESSAGES } from '../plugins/resource-control/client/locales/ja';

function placeholders(message: string): string[] {
  return [...message.matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]).sort();
}

test('Resource Control translates every label and preserves all interpolation values', () => {
  const keys = Object.keys(EN_MESSAGES) as (keyof typeof EN_MESSAGES)[];
  assert.deepEqual(Object.keys(JA_MESSAGES).sort(), [...keys].sort());
  assert.deepEqual(placeholders(EN_MESSAGES.sidebar), ['cap', 'mode', 'usage']);
  for (const key of keys) {
    assert.ok(EN_MESSAGES[key].trim() && JA_MESSAGES[key].trim(), key);
    assert.deepEqual(placeholders(JA_MESSAGES[key]), placeholders(EN_MESSAGES[key]), key);
  }
});
