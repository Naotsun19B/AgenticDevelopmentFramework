import type {
  PluginButtonContentProps,
  PluginButtonRegistration,
  PluginClientContext,
  PluginText,
} from '@getpaseo/plugin/client';
import { ScrollView } from '@getpaseo/plugin/client/ui';
import type { ComponentType, ReactElement } from 'react';
import { View } from 'react-native';

import { registerScheduleButton } from './client/schedule-button';
import { registerScheduleCommand } from './client/schedule-command';
import { registerScheduledPostsPills } from './client/scheduled-posts-pills';
import { StatusView, pillLabelOf } from './client/status-view';
import { messages } from './client/translations';
import { createAgentPills } from './client/vendored-modules/agent-pills/agent-pills';
import { type ResumeAgentStatus, resumeCancel, resumeStatusWatch } from './shared/contracts';

/** The pill's Lucide icon while waiting, and once given up. */
const WAITING_ICON = 'TimerReset';
const GAVE_UP_ICON = 'CircleAlert';

/** The popover's size on a wide window; on a phone the host shows it as a sheet. */
const POPOVER_SIZE = { width: 380, maxHeight: 400 } as const;

/** One pill on screen. */
interface ShownPill {
  // The handle that updates or removes it.
  registration: PluginButtonRegistration<PluginText>;

  // The status it shows, as JSON, to update it only on a change.
  key: string;
}

/**
 * Keeps one pill above the composer of each agent whose session is waiting for
 * a resume after an API error, or was given up on. The daemon sends the
 * whole list on every change, so each event adds, updates and removes pills.
 * Also schedules messages to an agent: a clock button in its composer, the
 * `/schedule` command, and a "Scheduled N" pill that lists and cancels them.
 */
export default function contribute(client: PluginClientContext): () => void {
  const stopScheduleButton = registerScheduleButton(client);
  const stopScheduleCommand = registerScheduleCommand(client);
  const stopScheduledPills = registerScheduledPostsPills(client);

  // The pill of each agent, by agent ID.
  const pills = new Map<string, ShownPill>();
  const group = createAgentPills(client, 'auto-resume-status', messages.message('resumePill.title'));

  // Asks the daemon to drop the pending resume; resolves to null when dropped, or why it was not.
  const cancelOf = (agentId: string) => async (): Promise<string | null> => {
    const result = await client.rpc(resumeCancel, { agentId });
    return (result.isCancelled ? null : (result.reason ?? client.i18n.t(messages, 'common.unknown')));
  };

  const popoverOf = (status: ResumeAgentStatus): ComponentType<PluginButtonContentProps> => {
    return function AgentResumeStatus({ theme, layout }: PluginButtonContentProps): ReactElement {
      return (
        <View style={[(layout.compact ? { flex: 1 } : POPOVER_SIZE), { backgroundColor: theme.colors.surface0 }]}>
          <ScrollView contentContainerStyle={{ padding: (layout.compact ? 16 : 12) }}>
            <StatusView status={status} colors={theme.colors} onCancel={cancelOf(status.agentId)} />
          </ScrollView>
        </View>
      );
    };
  };

  const buttonOf = (status: ResumeAgentStatus) => ({
    title: client.i18n.t(messages, 'resumePill.title'),
    label: pillLabelOf(status, client.i18n),
    icon: (status.phase === 'waiting' ? WAITING_ICON : GAVE_UP_ICON),
    behavior: { kind: 'popover' as const, Content: popoverOf(status) },
  });

  const subscription = client.subscribe(resumeStatusWatch, {}, (event) => {
    const listed = new Set<string>();
    for (const status of event.agents) {
      listed.add(status.agentId);
      const key = JSON.stringify(status);
      const shown = pills.get(status.agentId);
      if (shown === undefined) {
        const registration = group.add({
          id: `auto-resume-status-${status.agentId.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`,
          workspaceId: status.workspaceId,
          agentId: status.agentId,
          button: buttonOf(status),
        });
        pills.set(status.agentId, { registration, key });
      } else if (shown.key !== key) {
        shown.registration.update(buttonOf(status));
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
    stopScheduledPills();
    stopScheduleCommand();
    stopScheduleButton();
  };
}
