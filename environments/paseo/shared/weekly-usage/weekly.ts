import { z } from 'zod';

/** Local token counts measured between weekly quota increases. */
export const weeklySeries = z.object({
  id: z.string(),
  source: z.string(),
  at: z.number(),
  reset: z.number(),
  current: z.number().nullable(),
  previous: z.number().nullable(),
  rate: z.number().nullable(),
  remaining: z.number().nullable(),
  eta: z.number().nullable(),
  points: z.array(z.object({ at: z.number(), value: z.number(), previous: z.boolean() })),
});

/** The latest estimate sent to the status popover, without the chart. */
export type WeeklyEstimate = Omit<z.infer<typeof weeklySeries>, 'points'>;
