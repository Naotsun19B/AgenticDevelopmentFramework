import { z } from 'zod';

/** Local token counts measured between weekly quota increases. */
export const weeklySeries = z.object({
  id: z.string(),
  source: z.string(),
  plan: z.string().nullable(),
  basis: z.enum(['raw', 'claude', 'fitted']),
  weights: z.tuple([z.number(), z.number(), z.number()]),
  intervals: z.number().int().nonnegative(),
  at: z.number(),
  reset: z.number(),
  capacity: z.number().nullable(),
  windows: z.array(z.object({
    start: z.number(),
    at: z.number(),
    reset: z.number(),
    plan: z.string().nullable(),
    boundary: z.enum(['plan', 'reset']).nullable(),
    offset: z.number().nullable(),
    used: z.number(),
    percent: z.number(),
    capacity: z.number(),
    isCurrent: z.boolean(),
    isWeighted: z.boolean(),
    isArchived: z.boolean().optional(),
  })),
  current: z.number().nullable(),
  previous: z.number().nullable(),
  rate: z.number().nullable(),
  remaining: z.number().nullable(),
  eta: z.number().nullable(),
  points: z.array(z.object({
    at: z.number(), value: z.number(), previous: z.boolean(), percent: z.number(), capacity: z.number(),
  })),
});

/** The latest estimate sent to the status popover, without the chart. */
export type WeeklyEstimate = Omit<z.infer<typeof weeklySeries>, 'points' | 'windows'>;
