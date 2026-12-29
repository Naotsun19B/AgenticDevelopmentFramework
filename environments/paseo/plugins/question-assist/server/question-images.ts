import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import { MAX_IMAGE_BYTES } from '../shared/image-limits';

/** Ignore clipboard filenames and MIME claims, including active formats such as SVG. */
function imageExtension(bytes: Buffer): string {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
    return 'png';
  }

  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') {
    return 'jpg';
  }

  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    return 'webp';
  }

  throw new Error('Unsupported question image');
}

/** Keep attachments outside the working tree so answers remain readable after submission. */
export async function storeQuestionImage(image: string): Promise<string> {
  const bytes = Buffer.from(image, 'base64');
  if (bytes.length > MAX_IMAGE_BYTES || bytes.toString('base64') !== image) {
    throw new Error('Invalid question image');
  }

  const extension = imageExtension(bytes);
  const home = process.env.PASEO_HOME || path.join(homedir(), '.paseo');
  const folder = path.resolve(home, 'paseo-attachments', 'question-assist');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const file = path.join(folder, `${randomUUID()}.${extension}`);
  await writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
  return file;
}
