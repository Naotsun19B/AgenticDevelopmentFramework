// Parsing a message sent to another session, and its result, into the lines the row draws.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/peer-message-view/tests/summary.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { summarizeDelivery, summarizeSend } from '../core/summary.ts';

/** The result as the tool stored it for a message waiting unread in another session's inbox. */
const DELIVERED = {
  success: true,
  message: '"ビルド開始を返信" → sample-project-10 (another Claude session on this machine; '
    + 'it is also connected via Remote Control; in that session\'s inbox, not yet read by its Claude — '
    + 'a [Cross-session delivery notice] follows if that session holds it (usually a different permission mode) '
    + 'or refuses it)',
  msg_id: '2ff37fef-6441-4c07-bf68-b86fa488506b',
};

describe('the call', () => {
  test('shows the recipient, the label and the first lines', () => {
    const sendSummary = summarizeSend({
      to: 'sample-project-10',
      summary: 'ビルド開始を返信',
      message: 'ビルドを開始しました。\n5.7 ビルド後はテストを流します。\nエディタは起動しません。\n終わったら連絡します。\n以上です。',
    });

    assert.equal(sendSummary.recipient, 'sample-project-10');
    assert.equal(sendSummary.label, 'ビルド開始を返信');
    assert.deepEqual(sendSummary.previewLines, ['ビルドを開始しました。', '5.7 ビルド後はテストを流します。', 'エディタは起動しません。']);
    assert.deepEqual(sendSummary.remainingLines, ['終わったら連絡します。', '以上です。']);
    assert.equal(sendSummary.isSubscriptionOnly, false);
  });

  test('a short message has nothing folded', () => {
    const sendSummary = summarizeSend({ to: 'a', message: 'one line\n' });

    assert.deepEqual(sendSummary.previewLines, ['one line']);
    assert.deepEqual(sendSummary.remainingLines, []);
    assert.equal(sendSummary.label, '');
  });

  test('a pure idle subscription says so', () => {
    const sendSummary = summarizeSend({ to: 'a', notify_when_idle: true });

    assert.equal(sendSummary.isSubscriptionOnly, true);
    assert.equal(sendSummary.isIdleNoticeRequested, true);
    assert.deepEqual(sendSummary.previewLines, []);
  });

  test('a very long message is capped with a count', () => {
    const message = Array.from({ length: 100 }, (_, index) => `line ${index}`).join('\n');
    const sendSummary = summarizeSend({ to: 'a', message });

    // 100 lines: 3 in the preview, 57 more shown when opened, the last 40 counted.
    assert.equal(sendSummary.remainingLines.at(-1), '… 40 more lines');
  });
});

describe('the delivery', () => {
  test('a delivered message says where it is now', () => {
    const deliverySummary = summarizeDelivery(DELIVERED, false);

    assert.equal(deliverySummary.state, 'delivered');
    assert.equal(deliverySummary.headline, 'Delivered');
    assert.equal(deliverySummary.detail, 'in that session\'s inbox, not yet read by its Claude');
  });

  test('the result kept as JSON text reads the same', () => {
    assert.equal(summarizeDelivery(JSON.stringify(DELIVERED), false).detail, 'in that session\'s inbox, not yet read by its Claude');
    assert.equal(summarizeDelivery({ text: JSON.stringify(DELIVERED) }, false).state, 'delivered');
  });

  test('a refused message says why', () => {
    const deliverySummary = summarizeDelivery({ success: false, message: 'No agent named "x" is running.' }, false);

    assert.equal(deliverySummary.state, 'failed');
    assert.equal(deliverySummary.headline, 'Not delivered: No agent named "x" is running.');
  });

  test('an errored call shows its text', () => {
    const deliverySummary = summarizeDelivery('Several sessions are named "twin"; pick one with its [ref].', true);

    assert.equal(deliverySummary.state, 'failed');
    assert.equal(deliverySummary.headline, 'Several sessions are named "twin"; pick one with its [ref].');
  });

  test('a report without the parenthesis has no detail', () => {
    assert.equal(summarizeDelivery({ success: true, message: 'sent' }, false).detail, '');
  });
});
