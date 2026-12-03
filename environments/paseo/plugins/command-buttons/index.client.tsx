import type { PluginButtonRegistration, PluginClientContext } from '@getpaseo/plugin/client';

import { type AgentCommandOffers, type CommandOffer, commandOfferRun, commandOffersWatch } from './shared/contracts';

/** The pills' Lucide icon. */
const PILL_ICON = 'Play';

/** The longest pill label; a longer one is cut, with the whole of it in the tooltip. */
const MAX_LABEL_LENGTH = 48;

/** The pills shown for one agent. */
interface ShownPills {
  // The handles that remove them.
  registrations: PluginButtonRegistration[];

  // The offers they show, as JSON, to redraw them only on a change.
  key: string;
}

/** A pill ID from its agent and position. The app accepts only lowercase letters, digits and hyphens. */
function pillIdOf(agentId: string, index: number): string {
  return `command-buttons-${agentId.toLowerCase().replace(/[^a-z0-9-]/g, '-')}-${index}`;
}

/** The pill's label: the offer's label, cut short when it runs long. */
function pillLabelOf(offer: CommandOffer): string {
  return (
    offer.label.length > MAX_LABEL_LENGTH ?
    `${offer.label.slice(0, MAX_LABEL_LENGTH - 1)}…` :
    offer.label
  );
}

/**
 * Keeps a pill above each idle Claude agent's composer for every slash command its
 * latest reply recommends, the counterpart of the command-buttons Mod's buttons,
 * which Paseo does not draw. A press sends the commands to that agent in order.
 * The daemon sends the whole list on every change, and hides an agent's pills
 * while it runs, so each event adds and removes pills to match.
 */
export default function contribute(client: PluginClientContext): () => void {
  // The pills of each agent, by agent ID.
  const pills = new Map<string, ShownPills>();

  const removePills = (agentId: string): void => {
    for (const registration of pills.get(agentId)?.registrations ?? []) {
      registration.remove();
    }

    pills.delete(agentId);
  };

  const addPills = (agent: AgentCommandOffers, key: string): void => {
    const registrations = agent.offers.map((offer, index) => client.addComposerPill({
      id: pillIdOf(agent.agentId, index),
      workspaceId: agent.workspaceId,
      agentId: agent.agentId,
      button: {
        title: offer.label,
        label: pillLabelOf(offer),
        icon: PILL_ICON,
        behavior: {
          kind: 'action',
          onPress: async () => {
            const result = await client.rpc(commandOfferRun, {
              agentId: agent.agentId,
              messageId: agent.messageId,
              label: offer.label,
            });
            if (!result.isStarted) {
              console.warn(`command-buttons: ${offer.label} was not sent: ${result.reason ?? ''}`);
            }
          },
        },
      },
    }));
    pills.set(agent.agentId, { registrations, key });
  };

  const subscription = client.subscribe(commandOffersWatch, {}, (event) => {
    const listed = new Set<string>();
    for (const agent of event.agents) {
      listed.add(agent.agentId);
      const key = JSON.stringify(agent);
      if (pills.get(agent.agentId)?.key !== key) {
        removePills(agent.agentId);
        addPills(agent, key);
      }
    }

    for (const agentId of [...pills.keys()]) {
      if (!listed.has(agentId)) {
        removePills(agentId);
      }
    }
  });

  return () => {
    subscription();
    for (const agentId of [...pills.keys()]) {
      removePills(agentId);
    }
  };
}
