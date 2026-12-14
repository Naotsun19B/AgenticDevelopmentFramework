import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

import type { Job, Run, Workflow } from './vendored-modules/github-actions/runs';

const TARGET = z.object({
  workspaceId: z.string(),
  repository: z.string(),
  workflowId: z.number().int().positive(),
});
const RUN_TARGET = TARGET.extend({ runId: z.number().int().positive() });

const SUMMARY = z.object({
  workspaceId: z.string(),
  repository: z.string(),
  workflows: z.array(z.custom<Workflow>()),
  current: z.custom<Run>().optional(),
  jobs: z.array(z.custom<Job>()),
  error: z.string().optional(),
});

/** Workspace menu and badge data. */
export type Summary = z.infer<typeof SUMMARY>;

/** A workflow selected in a workspace. */
export type Target = z.infer<typeof TARGET>;

/** Discover workspace menus and refresh their badges. */
export const OVERVIEW = defineRpc({
  name: 'github-actions.overview',
  input: z.object({}),
  output: z.array(SUMMARY),
});

/** Fetch recent runs for one workflow. */
export const HISTORY = defineRpc({
  name: 'github-actions.history',
  input: TARGET,
  output: z.array(z.custom<Run>()),
});

/** Fetch live job and step status. */
export const JOBS = defineRpc({
  name: 'github-actions.jobs',
  input: RUN_TARGET,
  output: z.array(z.custom<Job>()),
});

/** Fetch the tail of a completed run. */
export const LOG = defineRpc({
  name: 'github-actions.log',
  input: RUN_TARGET,
  output: z.string(),
});

/** Submit an explicit workflow dispatch. */
export const DISPATCH = defineRpc({
  name: 'github-actions.dispatch',
  input: TARGET.extend({
    reference: z.string().trim().min(1),
    inputs: z.record(z.string(), z.string()),
  }),
  output: z.boolean(),
});
