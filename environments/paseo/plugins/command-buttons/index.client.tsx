import type {
  PluginButtonContentProps,
  PluginButtonRegistration,
  PluginClientContext,
  PluginText,
} from '@getpaseo/plugin/client';
import { ScrollView } from '@getpaseo/plugin/client/ui';
import type { ComponentType, ReactElement } from 'react';
import { View } from 'react-native';

import { createClearPills } from './client/clear-pill';
import { OfferList } from './client/offer-list';
import { messages } from './client/translations';
import { createAgentPills } from './client/vendored-modules/agent-pills/agent-pills';
import { applyPressRouting } from './client/workflow-switch';
import { type AgentCommandOffers, type CommandOffer, commandOfferRun, commandOffersWatch } from './shared/contracts';
import { EMPTY_ROUTING, type WorkflowRouting } from './shared/vendored-modules/workflow-routing/routing';

/** The Lucide icon of a pill that sends one offer. */
const SEND_ICON = 'Play';

/** The Lucide icon of a pill whose offer clears the conversation first. */
const CLEAR_FIRST_ICON = 'RotateCcw';

/** The Lucide icon of a pill that opens the list of offers. */
const LIST_ICON = 'ListChecks';

/** The popover's size on a wide window; on a phone the host shows it as a sheet. */
const POPOVER_SIZE = { width: 380, maxHeight: 400 } as const;

/** The pill shown for one agent. */
interface ShownPill {
  // The handle that removes it.
  registration: PluginButtonRegistration<PluginText>;

  // The offers it shows, as JSON, to redraw it only on a change.
  key: string;
}

/** The pill ID of an agent. The app accepts only lowercase letters, digits and hyphens. */
function pillIdOf(agentId: string): string {
  return `command-buttons-${agentId.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`;
}

/**
 * Keeps one pill above each idle Claude agent's composer while the agent holds a
 * recommendation, the counterpart of the command-buttons Mod's buttons, which
 * Paseo does not draw. With one offer the pill sends it, its commands in order.
 * With more, the pill opens a list of them in full, where a press on a row sends
 * that one. The daemon sends the whole list on every change, and hides an agent's
 * pill while it runs, so each event adds and removes pills to match.
 *
 * A press on an offer that runs a workflow skill first switches the agent to the
 * model set for that skill in Plugin Settings, or hands the skill to a new chat when
 * it is set to another provider (see `client/workflow-switch.ts`).
 *
 * Also keeps a clear pill above each idle Claude agent's composer, which clears
 * the conversation and keeps the chat. How long that pill waits for its second
 * press is set in Plugin Settings, and the daemon sends it with the offers.
 */
export default function contribute(client: PluginClientContext): () => void {
  const clearPills = createClearPills(client);

  // The pill of each agent, by agent ID.
  const pills = new Map<string, ShownPill>();
  const group = createAgentPills(client, 'command-buttons', messages.message('offerList.heading'));

  // The model of each workflow skill, as the latest event said.
  let workflowRouting: WorkflowRouting = EMPTY_ROUTING;

  const removePill = (agentId: string): void => {
    pills.get(agentId)?.registration.remove();
    pills.delete(agentId);
  };

  // Switches the model the offer's workflow skill is set to, or hands the skill
  // to a new chat, then asks the daemon to send the offer to its agent.
  const send = async (agent: AgentCommandOffers, offer: CommandOffer): Promise<void> => {
    if (await applyPressRouting(client, agent, offer, workflowRouting) === 'handed-off') {
      return;
    }

    const result = await client.rpc(commandOfferRun, {
      agentId: agent.agentId,
      messageId: agent.messageId,
      label: offer.label,
    });
    if (!result.isStarted) {
      console.warn(`command-buttons: ${offer.label} was not sent: ${result.reason ?? ''}`);
    }
  };

  const popoverOf = (agent: AgentCommandOffers): ComponentType<PluginButtonContentProps> => {
    return function CommandOfferPopover({ theme, layout, close }: PluginButtonContentProps): ReactElement {
      const sendAndClose = (offer: CommandOffer): void => {
        close();
        void send(agent, offer).catch((error: unknown) => {
          console.error(`command-buttons: ${offer.label} was not sent:`, error);
        });
      };

      return (
        <View style={[(layout.compact ? { flex: 1 } : POPOVER_SIZE), { backgroundColor: theme.colors.surface0 }]}>
          <ScrollView contentContainerStyle={{ padding: (layout.compact ? 16 : 12) }}>
            <OfferList offers={agent.offers} colors={theme.colors} onSend={sendAndClose} />
          </ScrollView>
        </View>
      );
    };
  };

  const addPill = (agent: AgentCommandOffers, key: string): void => {
    const [firstOffer] = agent.offers;
    if (firstOffer === undefined) {
      return;
    }

    const button = (
      agent.offers.length === 1 ?
      {
        title: firstOffer.label,
        label: firstOffer.shortLabel,
        icon: (firstOffer.startsWithClear ? CLEAR_FIRST_ICON : SEND_ICON),
        behavior: { kind: 'action' as const, onPress: () => send(agent, firstOffer) },
      } :
      {
        title: agent.offers.map((offer) => offer.label).join('\n'),
        label: client.i18n.t(messages, 'pill.listLabel', { offerCount: agent.offers.length }),
        icon: LIST_ICON,
        behavior: { kind: 'popover' as const, Content: popoverOf(agent) },
      }
    );
    const registration = group.add({
      id: pillIdOf(agent.agentId),
      workspaceId: agent.workspaceId,
      agentId: agent.agentId,
      button,
    });
    pills.set(agent.agentId, { registration, key });
  };

  const subscription = client.subscribe(commandOffersWatch, {}, (event) => {
    workflowRouting = event.workflowRouting ?? EMPTY_ROUTING;
    const listed = new Set<string>();
    for (const agent of event.agents) {
      listed.add(agent.agentId);
      const key = JSON.stringify(agent);
      if (pills.get(agent.agentId)?.key !== key) {
        removePill(agent.agentId);
        addPill(agent, key);
      }
    }

    for (const agentId of [...pills.keys()]) {
      if (!listed.has(agentId)) {
        removePill(agentId);
      }
    }

    clearPills.sync(event);
  });

  return () => {
    subscription();
    for (const agentId of [...pills.keys()]) {
      removePill(agentId);
    }

    clearPills.dispose();
    group.dispose();
  };
}
