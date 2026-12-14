import type {
  PluginButtonContentProps,
  PluginButtonRegistration,
  PluginClientContext,
  PluginText,
} from '@getpaseo/plugin/client';
import { ScrollView } from '@getpaseo/plugin/client/ui';
import type { ComponentType, ReactElement } from 'react';
import { View } from 'react-native';

import { StatusView, pillLabelOf } from './client/status-view';
import { messages } from './client/translations';
import { createAgentPills } from './client/vendored-modules/agent-pills/agent-pills';
import { type LrAgentStatus, lrStatusWatch } from './shared/contracts';

/** The pill's Lucide icon. */
const PILL_ICON = 'Route';

/**
 * The popover's size on a wide window; on a phone the host shows it as a sheet.
 * The host caps a plugin popover at 420 wide and 440 high, so a wider view is
 * cut off instead of wrapping; this leaves room for the host's own padding.
 */
const POPOVER_SIZE = { width: 380, maxHeight: 400 } as const;

/** One pill on screen. */
interface ShownPill {
  // The handle that updates or removes it.
  registration: PluginButtonRegistration<PluginText>;

  // The status it shows, as JSON, to update it only on a change.
  key: string;
}

/** The popover content for one agent's status. */
function statusPopover(status: LrAgentStatus): ComponentType<PluginButtonContentProps> {
  return function AgentLrStatus({ theme, layout }: PluginButtonContentProps): ReactElement {
    return (
      <View style={[(layout.compact ? { flex: 1 } : POPOVER_SIZE), { backgroundColor: theme.colors.surface0 }]}>
        <ScrollView contentContainerStyle={{ padding: (layout.compact ? 16 : 12) }}>
          <StatusView status={status} colors={theme.colors} />
        </ScrollView>
      </View>
    );
  };
}

/** The pill's look and popover for one agent's status. */
function buttonOf(client: PluginClientContext, status: LrAgentStatus): {
  title: PluginText;
  label: string;
  icon: string;
  behavior: { kind: 'popover'; Content: ComponentType<PluginButtonContentProps> };
} {
  return {
    title: client.i18n.t(messages, 'pill.title'),
    label: pillLabelOf(status),
    icon: PILL_ICON,
    behavior: { kind: 'popover', Content: statusPopover(status) },
  };
}

/**
 * Keeps the LR pill above the composer of each agent listed by the daemon.
 */
export default function contribute(client: PluginClientContext): () => void {
  // The pill of each agent, by agent ID.
  const pills = new Map<string, ShownPill>();
  const group = createAgentPills(client, 'lr-status', messages.message('pill.title'));

  const subscription = client.subscribe(lrStatusWatch, {}, (event) => {
    const listed = new Set<string>();
    for (const status of event.agents) {
      listed.add(status.agentId);
      const key = JSON.stringify(status);
      const shown = pills.get(status.agentId);
      if (shown === undefined) {
        const registration = group.add({
          id: `lr-status-${status.agentId.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`,
          workspaceId: status.workspaceId,
          agentId: status.agentId,
          button: buttonOf(client, status),
        });
        pills.set(status.agentId, { registration, key });
      } else if (shown.key !== key) {
        shown.registration.update(buttonOf(client, status));
        shown.key = key;
      }
    }

    for (const [agentId, shown] of pills) {
      if (!listed.has(agentId)) {
        shown.registration.remove();
        pills.delete(agentId);
      }
    }
  });

  return () => {
    subscription();
    for (const shown of pills.values()) {
      shown.registration.remove();
    }
    pills.clear();
    group.dispose();
  };
}
