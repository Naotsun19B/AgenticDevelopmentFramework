import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import test from 'node:test';

import { loadPolicy, MEDIA_EXTENSIONS, mediaType, openPreview, playbackError } from '../core/playback.ts';

test('registers only known audio and video containers', () => {
  assert.deepEqual(MEDIA_EXTENSIONS, ['mp4', 'webm', 'mp3', 'ogg', 'wav', 'flac']);
  assert.equal(mediaType('MP4'), 'video/mp4');
  assert.equal(mediaType('mp3'), 'audio/mpeg');
  assert.equal(mediaType('constructor'), undefined);
  assert.equal(mediaType('txt'), undefined);
});

test('uses decimal MB and guards both sides of the consent boundaries', () => {
  assert.equal(loadPolicy(0), 'empty');
  assert.equal(loadPolicy(1), 'auto');
  assert.equal(loadPolicy(100_000_000), 'auto');
  assert.equal(loadPolicy(100_000_001), 'confirm');
  assert.equal(loadPolicy(500_000_000), 'confirm');
  assert.equal(loadPolicy(500_000_001), 'warn');
  assert.equal(loadPolicy(NaN), 'warn');
});

test('keeps only the requested byte range and revokes the URL on close', async () => {
  const controller = new AbortController();
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const url = await openPreview(async () => bytes.subarray(1, 3), 'audio/wav', controller.signal);
  assert.ok(url);
  const blob = resolveObjectURL(url);
  assert.ok(blob);
  assert.equal(blob.type, 'audio/wav');
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), new Uint8Array([2, 3]));
  controller.abort();
  assert.equal(resolveObjectURL(url), undefined);
});

test('a read finishing after tab close does not create a URL', async () => {
  const controller = new AbortController();
  const pending = openPreview(async () => new Uint8Array([1]), 'audio/wav', controller.signal);
  controller.abort();
  assert.equal(await pending, undefined);
});

test('reports read failures and distinguishes a failed seek from a damaged file', async () => {
  const { signal } = new AbortController();
  await assert.rejects(openPreview(() => Promise.reject(new Error('gone')), 'video/mp4', signal), /gone/);
  assert.match(playbackError(2, 'FFmpegDemuxer: demuxer seek failed'), /earlier/);
  assert.match(playbackError(3), /Decoding/);
  assert.match(playbackError(4), /not supported/);
});
