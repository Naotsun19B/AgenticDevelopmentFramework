import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

const LIMIT = z.number().int().min(10).max(100);
const CLOCK = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const IDENTIFIER = z.string().regex(/^[a-f0-9]{32}$/);
export const MAX_APPS = 100;
export const PROCESS_LIST = z.array(z.object({
  name: z.string().min(1).max(260),
  pids: z.array(z.number().int().positive()).min(1),
}));

export const listProcesses = defineRpc({
  name: 'resource-control.processes',
  input: z.object({}),
  output: PROCESS_LIST,
});

export const SETTINGS = z.object({
  limit: LIMIT.default(100),
  presets: z.array(LIMIT).length(5).default([20, 30, 50, 80, 100]),
  low: z.boolean().default(false),
  night: z.boolean().default(false),
  start: CLOCK.default('23:00'),
  end: CLOCK.default('07:00'),
  apps: z.array(z.string().min(1).max(260)).max(MAX_APPS).default([]),
  until: z.number().int().nonnegative().default(0),
  temporary: LIMIT.default(30),
  excluded: z.array(IDENTIFIER).default([]),
});

/** Persisted limits and overrides shared by all workspaces. */
export type Settings = z.output<typeof SETTINGS>;

export const STATUS = z.object({
  limit: LIMIT,
  reason: z.enum(['manual', 'temporary', 'night', 'game']),
  settings: SETTINGS,
  tasks: z.array(z.object({
    id: IDENTIFIER,
    name: z.string(),
    project: z.string().optional(),
    kind: z.string().optional(),
    pid: z.number().int().optional(),
    usage: z.number(),
    rate: z.number().optional(),
    error: z.string(),
  })),
});

export const readStatus = defineRpc({
  name: 'resource-control.read',
  input: z.object({}),
  output: STATUS.extend({ total: z.number().nullable() }),
});

export const updateSettings = defineRpc({
  name: 'resource-control.update',
  input: SETTINGS,
  output: SETTINGS,
});
