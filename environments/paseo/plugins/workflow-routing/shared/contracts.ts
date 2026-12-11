import { defineRpc, defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

import type { WorkflowRouting } from './vendored-modules/workflow-routing/routing';

/** The person's workflow routing as the daemon last read it. */
export interface WorkflowRoutingState {
  /** The model each routed skill runs on; empty when nothing is set or the file is missing. */
  routing: WorkflowRouting;

  /** Why the file could not be read, in which case `routing` is the one read before; null when it was read. */
  error: string | null;
}

/** Reads the person's workflow routing from the framework's `config/workflow-routing.json`. */
export const workflowRoutingRead = defineRpc({
  name: 'workflow-routing.read',
  input: z.object({}),
  output: z.custom<WorkflowRoutingState>((value) => typeof value === 'object' && value !== null),
});

/**
 * Streams the person's workflow routing: the routing when the client subscribes,
 * then again whenever the file changes.
 */
export const workflowRoutingWatch = defineSubscription({
  name: 'workflow-routing.watch',
  input: z.object({}),
  event: z.custom<WorkflowRoutingState>((value) => typeof value === 'object' && value !== null),
});

/**
 * Reads the mode and effort a new chat of a provider starts with, as chosen in
 * Plugin Settings > New Chat, for the new chat a skill is run in. A null one is
 * left to Paseo.
 */
export const newChatDefaultRead = defineRpc({
  name: 'workflow-routing.new-chat-default',
  input: z.object({ provider: z.string().min(1) }),
  output: z.object({
    modeId: z.string().nullable(),
    thinkingOptionId: z.string().nullable(),
  }),
});
