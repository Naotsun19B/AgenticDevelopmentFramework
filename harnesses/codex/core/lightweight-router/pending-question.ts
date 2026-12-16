import { open } from 'node:fs/promises';

/** Read backwards to the current turn boundary, even when a single tool result spans several chunks. */
async function* latestLines(transcriptPath: string): AsyncGenerator<string> {
  const file = await open(transcriptPath, 'r');
  try {
    const buffer = Buffer.alloc(256 * 1024);
    let position = (await file.stat()).size;
    let suffix: Buffer[] = [];
    while (position > 0) {
      const length = Math.min(position, buffer.length);
      position -= length;
      const { bytesRead } = await file.read(buffer, 0, length, position);
      if (bytesRead !== length) {
        return;
      }

      // Reassemble each line as bytes before decoding so UTF-8 characters can span reads.
      let end = length;
      for (let index = length - 1; index >= 0; index--) {
        if (buffer[index] !== 10) {
          continue;
        }
        const prefix = buffer.subarray(index + 1, end);
        const line = suffix.length === 0 ? prefix : Buffer.concat([prefix, ...suffix.reverse()]);
        yield line.toString('utf8');
        suffix = [];
        end = index;
      }
      suffix.push(Buffer.from(buffer.subarray(0, end)));
    }
    yield Buffer.concat(suffix.reverse()).toString('utf8');
  } finally {
    await file.close();
  }
}

/** A successful async call acknowledges delivery. It does not contain the person's answer. */
export async function hasPendingQuestion(transcriptPath: string, turnId: string): Promise<boolean> {
  try {
    const accepted = new Set<string>();
    let replies = 0;
    let isPending = false;
    for await (const line of latestLines(transcriptPath)) {
      // Skip large unrelated tool results without parsing them.
      if (!/task_started|task_complete|turn_aborted|request_user_input_async|accepted|"user"/.test(line)) {
        continue;
      }
      const entry = JSON.parse(line);
      const item = entry?.payload;
      if (entry?.type === 'event_msg') {
        if (item?.type === 'task_started') {
          return item.turn_id === turnId && isPending;
        }
        if (item?.type === 'task_complete' || item?.type === 'turn_aborted') {
          return false;
        }
      }
      if (entry?.type !== 'response_item') {
        continue;
      }
      if (item?.type === 'message' && item.role === 'user') {
        // A free-text reply can also change direction or cancel the request.
        replies++;
      } else if (
        item?.type === 'function_call_output' && typeof item.call_id === 'string' &&
        typeof item.output === 'string' && /^\s*\{\s*"accepted"\s*:\s*true\s*\}\s*$/.test(item.output)
      ) {
        accepted.add(item.call_id);
      } else if (
        item?.type === 'function_call' && item.name === 'request_user_input_async' && accepted.delete(item.call_id)
      ) {
        if (replies === 0) {
          isPending = true;
        } else {
          replies--;
        }
      }
    }
  } catch {
    // A missing or incomplete record must not prevent a normal stop.
  }
  return false;
}
