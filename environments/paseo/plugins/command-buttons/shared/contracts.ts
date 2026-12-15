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

  /** The words on a pill with little room: no leading `/clear`, and a long text cut in its middle. */
  shortLabel: string;

  /** Whether a press first clears the conversation, which a pill shows as an icon. */
  startsWithClear: boolean;

  /** Whether this is the recommended press, rather than one of the alternatives. */
  isRecommended: boolean;

  /** The command lines a press sends, first to last, each as the person would type it. */
  lines: readonly string[];
}

/** What one idle Claude agent was last recommended to run. */
export interface AgentCommandOffers {
  /** The Paseo agent. */
  agentId: string;

  /** The agent's workspace; the pills are registered there. */
  workspaceId: string;

  /** The agent's Paseo provider, such as `claude`; a skill routed to another provider runs in a new chat. */
  provider: string;

  /** The reply the offers were read from, so a press of an outdated pill is refused. */
  messageId: string;

  /** The buttons: the recommended one first, then the alternatives, in the order the reply wrote them. */
  offers: readonly CommandOffer[];
}

/** Every idle Claude agent that holds a runnable recommendation, and those the clear pill serves. */
export interface CommandOffersEvent {
  /** The agents, one entry each. */
  agents: readonly AgentCommandOffers[];

  /** Idle supported agents with no permission pending, each given a clear pill. */
  clearableAgents: readonly ClearableAgent[];

  /** How many seconds the clear pill waits for its second press. */
  clearConfirmSeconds: number;

  /** The model each workflow skill runs on, which a press switches to before it sends the skill. */
  workflowRouting: WorkflowRouting;
}

/**
 * Streams the commands each idle Claude agent was last recommended to run, and
 * the agents the clear pill serves: the whole list when the client subscribes,
 * then again whenever it changes.
 */
export const commandOffersWatch = defineSubscription({
  name: 'command-buttons.watch',
  input: z.object({}),
  event: z.custom<CommandOffersEvent>((value) => typeof value === 'object' && value !== null),
});

/**
 * Sends one offer's commands to its agent, each after the turn of the one before
 * has finished. Answers at once; the commands run on in the daemon. Refused when
 * the agent no longer holds the recommendation the offer was read from. A press on
 * the recommended offer uses up the agent's whole recommendation, the alternatives
 * included; a press on an alternative uses up that alternative alone.
 */
export const commandOfferRun = defineRpc({
  name: 'command-buttons.run',
  input: z.object({
    agentId: z.string().min(1),
    messageId: z.string().min(1),
    label: z.string().min(1),
  }),
  output: z.object({
    isStarted: z.boolean(),
    reason: z.string().nullable(),
  }),
});

/**
 * Uses up one offer without sending it, as `commandOfferRun` would, after the
 * client has handed its workflow skill to a new chat of another provider. Refused
 * for the same reasons as `commandOfferRun`.
 */
export const commandOfferHandOff = defineRpc({
  name: 'command-buttons.hand-off',
  input: z.object({
    agentId: z.string().min(1),
    messageId: z.string().min(1),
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
