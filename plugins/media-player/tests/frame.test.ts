import assert from 'node:assert/strict';
import test from 'node:test';

import { appendFrameReference, captureFrame, formatPosition } from '../core/frame.ts';

test('rounds before splitting the playback clock and preserves long durations', () => {
  assert.equal(formatPosition(0), '00:00:00.000');
  assert.equal(formatPosition(83.45), '00:01:23.450');
  assert.equal(formatPosition(3599.9999), '01:00:00.000');
  assert.equal(formatPosition(90061.001), '25:01:01.001');
  for (const position of [-1, Infinity, NaN]) {
    assert.throws(() => formatPosition(position), RangeError);
  }
});

test('adds the frame metadata without replacing existing draft text', () => {
  const path = 'F:/作業/clip 1.mp4';
  const time = '00:01:23.450';
  const reference = 'Video: F:/作業/clip 1.mp4\nTime: 00:01:23.450\n';
  assert.equal(appendFrameReference('', path, time), reference);
  assert.equal(appendFrameReference('質問\n末尾  ', path, time), '質問\n末尾  \n' + reference);
  assert.equal(appendFrameReference('first\n', path, time), 'first\n' + reference);
});

test('refuses a stale frame while seeking or before a decoded frame exists', async () => {
  for (const state of [{ seeking: true }, { readyState: 1 }, { readyState: 2, videoWidth: 0 }]) {
    await assert.rejects(captureFrame(state as HTMLVideoElement), /visible/);
  }
});
