// Runs a pressed offer's workflow skill on the model the person set for it in
// Plugin Settings. Paseo lets a plugin change a chat's model only from the app
// (through the agent's composer), so the switch is made here, before the daemon
// is asked to send the lines, and the lines then run on the switched agent.
//
// The offer's lines always go to the agent the pill belongs to: a `/clear` in an
// offer is handled in place by Claude or patched Codex. The daemon drops it
// for providers without support. So the switch is made on that
// agent's composer. Its model is the one the first workflow skill among the
// lines is set to; any lines before that skill run on it too, since the lines
// are sent one after another by the daemon.
//
// A running chat cannot change its provider. When the skill is set to another
// provider, it is handed to a new chat of that provider and model in the same
// workspace instead, written in that provider's notation and started in that
// provider's new-chat mode (Plugin Settings > New Chat). Only an offer whose
// lines are the skill alone, after an optional `/clear` that the new chat makes
// unnecessary, is handed over: other commands were recommended for this chat and
// cannot be carried over faithfully, so such an offer runs here as recommended.

import type { PluginClientContext } from '@getpaseo/plugin/client';

import {
  type AgentCommandOffers,
  type CommandOffer,
  commandOfferHandOff,
  newChatDefaultRead,
} from '../shared/contracts';
import { type WorkflowRouting, newChatRequestFor } from '../shared/vendored-modules/workflow-routing/routing';
import { newChatProviderId } from '../shared/vendored-modules/provider-aliases/providers';
import { pressRoutingOf } from './press-routing';

/** What the press goes on to do once the routing is applied. */
export type RoutedPress = 'send' | 'handed-off';

/**
 * Applies the routing of a pressed offer: switches the agent's model, or hands
 * the skill to a new chat. Answers whether the lines are still to be sent to the
 * agent. A switch the provider refuses is logged and the lines are sent anyway,
 * on the model the chat has: the person asked for the command to run. Throws when
 * a hand-off fails, so the pill reports it.
 */
export async function applyPressRouting(
  client: PluginClientContext,
  agent: AgentCommandOffers,
  offer: CommandOffer,
  routing: Readonly<WorkflowRouting>,
): Promise<RoutedPress> {
  const [composer] = client.composers({ agentId: agent.agentId });
  const provider = composer?.agent.provider ?? agent.provider;
  const pressRouting = pressRoutingOf(offer.lines, routing, provider, composer?.agent.model ?? null);

  switch (pressRouting.kind) {
    case 'send':
      return 'send';
    case 'send-unrouted': {
      const target = pressRouting.target;
      console.warn(`command-buttons: ${offer.label} runs in this chat, not on ${target.provider}: ${pressRouting.reason}.`);
      return 'send';
    }
    case 'switch-model':
      if (composer === undefined) {
        console.warn(`command-buttons: the composer of ${agent.agentId} was not found, so its model was not switched.`);
        return 'send';
      }

      try {
        await composer.setModel(pressRouting.target.model);
      } catch (error: unknown) {
        const reason = (error instanceof Error ? error.message : String(error));
        console.warn(`command-buttons: could not switch to ${pressRouting.target.model}: ${reason}`);
      }

      return 'send';
    case 'new-chat': {
      // Read before the offer is used up, so a failed read leaves it on the pill.
      const snapshot = await client.paseo.providers.snapshot();
      const targetProvider = newChatProviderId(pressRouting.target.provider, snapshot.entries);
      const { modeId } = await client.rpc(newChatDefaultRead, { provider: targetProvider });
      const handOff = await client.rpc(commandOfferHandOff, {
        agentId: agent.agentId,
        messageId: agent.messageId,
        label: offer.label,
      });
      if (!handOff.isStarted) {
        throw new Error(handOff.reason ?? 'The offer could not be handed to a new chat.');
      }

      const request = newChatRequestFor({ ...pressRouting.target, provider: targetProvider }, pressRouting.invocation);
      const newAgent = await client.paseo.workspaces.ref(agent.workspaceId).agents.create({
        config: { provider: request.provider, modeId: modeId ?? undefined },
        prompt: request.prompt,
      });
      client.workspaceLayout(agent.workspaceId).open({ panelId: 'paseo/agent', params: { agentId: newAgent.id } });
      return 'handed-off';
    }
  }
}
