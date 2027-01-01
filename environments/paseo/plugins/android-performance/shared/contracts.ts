import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

const COUNT = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const SAMPLE = z.object({
  sequence: COUNT,
  endMs: COUNT,
  elapsedMs: COUNT,
  reason: z.enum(['start', 'resume', 'interval', 'background', 'pause', 'mark']),
  ticks: COUNT,
  p95Ms: COUNT.nullable(),
  peakMs: COUNT.nullable(),
  peakAtMs: COUNT.nullable(),
  over100: COUNT,
  over500: COUNT,
  previousRpcMs: COUNT.nullable(),
  previousRpcAtMs: COUNT.nullable(),
  errors: COUNT,
  dropped: COUNT,
});

/** Only numeric timing summaries and fixed labels may reach the recorder. */
export type Sample = z.infer<typeof SAMPLE>;

/** A short batch allows reconnects without replaying one request per missed interval. */
export const RECORD = defineRpc({
  name: 'android-performance.record',
  input: z.object({
    run: z.string().regex(/^[a-z0-9]{1,32}$/),
    sentMs: COUNT,
    samples: z.array(SAMPLE).min(1).max(120),
  }),
  output: z.object({ receivedMs: COUNT, running: COUNT.nullable(), loopMs: z.number().nonnegative().nullable() }),
});
