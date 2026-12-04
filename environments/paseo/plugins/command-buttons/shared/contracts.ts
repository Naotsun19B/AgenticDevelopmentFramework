import { defineRpc, defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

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

  /** The reply the offers were read from, so a press of an outdated pill is refused. */
  messageId: string;

  /** The buttons: the recommended one first, then the alternatives, in the order the reply wrote them. */
  offers: readonly CommandOffer[];
}

/** Every idle Claude agent that holds a runnable recommendation. */
export interface CommandOffersEvent {
  /** The agents, one entry each. */
  agents: readonly AgentCommandOffers[];
}

/**
 * Streams the commands each idle Claude agent was last recommended to run: the
 * whole list when the client subscribes, then again whenever it changes.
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
