import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { storeQuestionImage } from '../plugins/question-assist/server/question-images';
import { MAX_IMAGE_BYTES } from '../plugins/question-assist/shared/image-limits';

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('pasted images get unique daemon paths and invalid data leaves no extra files', async () => {
  const previous = process.env.PASEO_HOME;
  const home = await mkdtemp(path.join(tmpdir(), 'question images '));
  process.env.PASEO_HOME = home;
  try {
    const first = await storeQuestionImage(PIXEL);
    const second = await storeQuestionImage(PIXEL);
    const folder = path.join(home, 'paseo-attachments', 'question-assist');
    assert.equal(path.dirname(first), folder);
    assert.notEqual(first, second);
    assert.equal(path.extname(first), '.png');
    assert.deepEqual(await readFile(first), Buffer.from(PIXEL, 'base64'));
    await assert.rejects(storeQuestionImage(PIXEL + '!'), /Invalid/);
    await assert.rejects(storeQuestionImage(Buffer.from('<svg/>').toString('base64')), /Unsupported/);
    await assert.rejects(storeQuestionImage(Buffer.alloc(MAX_IMAGE_BYTES + 1).toString('base64')), /Invalid/);
    assert.equal((await readdir(folder)).length, 2);
  } finally {
    if (previous === undefined) {
      delete process.env.PASEO_HOME;
    } else {
      process.env.PASEO_HOME = previous;
    }

    await rm(home, { recursive: true });
  }
});
