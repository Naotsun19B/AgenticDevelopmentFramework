import { appendFile, mkdir, open, rename, stat } from 'node:fs/promises';
import path from 'node:path';

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const TAIL_BYTES = 128 * 1024;

function metric(value: unknown): number | null {
  return (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
}

/** Keep only numeric values from the daemon's existing 30-second summary. */
export function latestMetrics(text: string, now: number) {
  for (const line of text.split('\n').reverse()) {
    if (!line.includes('"ws_runtime_metrics"')) {
      continue;
    }

    try {
      const record = JSON.parse(line);
      const time = metric(record.time);
      if (record.msg !== 'ws_runtime_metrics' || time === null || time > now || now - time > 65000) {
        continue;
      }

      const streams = record.outboundSessionMessageTypesTop?.find(
        (entry: unknown) => Array.isArray(entry) && entry[0] === 'agent_stream',
      );
      return {
        time,
        windowMs: metric(record.windowMs),
        running: metric(record.agents?.byLifecycle?.running) ?? (record.agents?.byLifecycle ? 0 : null),
        turns: metric(record.agents?.withActiveForegroundTurn),
        subscriptions: metric(record.agents?.subscriptionCount),
        timelineItems: metric(record.agents?.timelineStats?.totalItems),
        rssBytes: metric(record.memory?.rss),
        loopMs: metric(record.eventLoopDelay?.maxMs),
        loopP99Ms: metric(record.eventLoopDelay?.p99Ms),
        peakRequests: metric(record.runtime?.peakInflightRequests),
        peakBufferBytes: metric(record.bufferedAmount?.max),
        streamMessages: metric(streams?.[1]),
      };
    } catch {
      // A rotated log or an in-progress write can leave partial lines at either end.
    }
  }
  return null;
}

/** No extra agent or workspace queries, even with many active chats. */
export async function readMetrics(log: string, now: number) {
  const handle = await open(log, 'r');
  try {
    const { size } = await handle.stat();
    const buffer = Buffer.alloc(Math.min(TAIL_BYTES, size));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, size - buffer.length);
    return latestMetrics(buffer.toString('utf8', 0, bytesRead), now);
  } finally {
    await handle.close();
  }
}

/** Keep two bounded files under a dedicated state directory, serialized by the RPC handler. */
export async function appendRecord(directory: string, data: unknown, limit = MAX_FILE_BYTES): Promise<void> {
  await mkdir(directory, { recursive: true });
  const current = path.join(directory, 'samples.jsonl');
  const line = JSON.stringify(data) + '\n';
  const size = await stat(current).then((info) => info.size, (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error;
    }
    return 0;
  });
  if (size && size + Buffer.byteLength(line) > limit) {
    await rename(current, path.join(directory, 'previous.jsonl'));
  }

  await appendFile(current, line, { encoding: 'utf8', mode: 0o600 });
}
