import { defineRpc, defineSettings, defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

import {
  DEFAULT_CLEAR_CONFIRM_SECONDS,
  MAX_CLEAR_CONFIRM_SECONDS,
  MIN_CLEAR_CONFIRM_SECONDS,
} from './vendored-modules/command-buttons-settings/settings';
import type { WorkflowRouting } from './vendored-modules/workflow-routing/routing';

/**
 * Where the clear pill's settings were kept before they moved to the framework's
 * `config/command-buttons.json`, which Plugin Settings edits. The daemon reads them
 * only to bring the person's choice over once, when that file does not exist yet.
 */
export const clearPillSettings = defineSettings({
  id: 'clear-pill',
  scope: 'host',
  version: 1,
  schema: z.object({
    confirmSeconds: z.number()
      .int()
      .min(MIN_CLEAR_CONFIRM_SECONDS)
      .max(MAX_CLEAR_CONFIRM_SECONDS)
      .default(DEFAULT_CLEAR_CONFIRM_SECONDS),
  }),
});

/** An idle agent the clear pill serves. */
export interface ClearableAgent {
  /** The Paseo agent. */
  agentId: string;

  /** The agent's workspace; the pill is registered there. */
  workspaceId: string;

  /** Whether clearing opens a new chat and keeps the existing one in history. */
  opensNewChat: boolean;
}

/** One button: the commands a press sends, in order. */
export interface CommandOffer {
  /** The words saying in full what a press sends; also what a press names the offer by. */
  label: string;

  /** The command lines a press sends, first to last, each as the person would type it. */
  lines: readonly string[];
}

/** A reply validated for a single press before routing. */
export interface AgentCommandOffers {
  /** The Paseo agent. */
  agentId: string;

  /** Workspace for any new chat. */
  workspaceId: string;

  /** The agent's Paseo provider, such as `claude`; a skill routed to another provider runs in a new chat. */
  provider: string;

  /** Source reply in the chat history. */
  messageId: string | null;

  /** The selected command after provider-specific validation. */
  offer: CommandOffer;
}

/** Clear pill and workflow settings shared by connected clients. */
export interface CommandOffersEvent {
  /** Idle supported agents with no permission pending, each given a clear pill. */
  clearableAgents: readonly ClearableAgent[];

  /** How many seconds the clear pill waits for its second press. */
  clearConfirmSeconds: number;

  /** The model each workflow skill runs on, which a press switches to before it sends the skill. */
  workflowRouting: WorkflowRouting;
}

/** Streams clear pill availability and routing changes. */
export const commandOffersWatch = defineSubscription({
  name: 'command-buttons.watch',
  input: z.object({}),
  event: z.custom<CommandOffersEvent>((value) => typeof value === 'object' && value !== null),
});

/** Resolve the displayed lines against the original message before switching models. */
export const commandOfferPrepare = defineRpc({
  name: 'command-buttons.prepare',
  input: z.object({
    agentId: z.string().min(1),
    messageId: z.string().nullable(),
    lines: z.array(z.string()).min(1),
  }),
  output: z.custom<AgentCommandOffers>(),
});

/** Sends the validated batch in order, stopping on the first unfinished turn. */
export const commandOfferRun = defineRpc({
  name: 'command-buttons.run',
  input: z.object({
    agentId: z.string().min(1),
    messageId: z.string().nullable(),
    label: z.string().min(1),
  }),
  output: z.object({
    isStarted: z.boolean(),
    reason: z.string().nullable(),
  }),
});

/** Confirms the prepared press before opening a chat with another provider. */
export const commandOfferHandOff = defineRpc({
  name: 'command-buttons.hand-off',
  input: z.object({
    agentId: z.string().min(1),
    messageId: z.string().nullable(),
    label: z.string().min(1),
  }),
  output: z.object({
    isStarted: z.boolean(),
    reason: z.string().nullable(),
  }),
});

/**
 * Clears Claude and patched providers in place, or creates an empty chat for
 * stock Codex or Antigravity and returns its ID so the client can open it.
 */
export const commandClearRun = defineRpc({
  name: 'command-buttons.clear',
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: z.object({
    isStarted: z.boolean(),
    reason: z.string().nullable(),
    newAgentId: z.string().optional(),
  }),
});

/**
 * Reads the mode and effort a new chat of a provider starts with, as chosen in
 * Plugin Settings > New Chat, for the new chat a workflow skill is handed to. A
 * null one is left to Paseo.
 */
export const newChatDefaultRead = defineRpc({
  name: 'command-buttons.new-chat-default',
  input: z.object({ provider: z.string().min(1) }),
  output: z.object({
    modeId: z.string().nullable(),
    thinkingOptionId: z.string().nullable(),
  }),
});
