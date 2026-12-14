// The "Scheduled N" pill above the composer of each agent with scheduled posts,
// and its popover: each post's time, what it does if the agent is busy, the
// start of its text, and a Cancel button. The daemon sends the whole list on
// every change, so each event adds, updates and removes pills. The popover reads
// the latest list from a store, so it stays open while the list changes.

import {
  type PluginButtonContentProps,
  type PluginButtonRegistration,
  type PluginClientContext,
  type PluginHostProps,
  type PluginText,
  useTranslation,
} from '@getpaseo/plugin/client';
import { ScrollView } from '@getpaseo/plugin/client/ui';
import { type ComponentType, type ReactElement, useState, useSyncExternalStore } from 'react';
import { Pressable, Text, View } from 'react-native';

import {
  type ScheduledPostSummary,
  type ScheduledPostsAgent,
  scheduledPostCancel,
  scheduledPostsWatch,
} from '../shared/contracts';
import { dueLabelOf } from './schedule-time';
import { messages } from './translations';
import { createAgentPills } from './vendored-modules/agent-pills/agent-pills';

/** The theme colours the popover draws with. */
type ThemeColors = PluginHostProps['theme']['colors'];

/** The pill's Lucide icon. */
const PILL_ICON = 'CalendarClock';

/** The popover's size on a wide window; on a phone the host shows it as a sheet. */
const POPOVER_SIZE = { width: 380, maxHeight: 420 } as const;

/** One pill on screen. */
interface ShownPill {
  // The handle that updates or removes it.
  registration: PluginButtonRegistration<PluginText>;

  // The number of posts it shows, to update it only on a change.
  count: number;
}

/** The latest posts of each agent, which the popovers read. */
interface PostsStore {
  // Calls the listener on every change; returns the unsubscriber.
  subscribe(listener: () => void): () => void;

  // The agent's posts now; empty when it has none.
  postsOf(agentId: string): readonly ScheduledPostSummary[];

  // Replaces every agent's posts with an event's.
  replace(agents: readonly ScheduledPostsAgent[]): void;
}

/** The posts of an agent with none, shared so the store returns the same value each time. */
const NO_POSTS: readonly ScheduledPostSummary[] = [];

/** Makes the store of the latest posts. */
function createPostsStore(): PostsStore {
  // The posts by agent ID.
  let posts = new Map<string, readonly ScheduledPostSummary[]>();

  // Who to tell about a change.
  const listeners = new Set<() => void>();

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    postsOf(agentId) {
      return posts.get(agentId) ?? NO_POSTS;
    },
    replace(agents) {
      posts = new Map(agents.map((agent) => [agent.agentId, agent.posts]));
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}

/** The pill's label, such as "Scheduled 2". */
function pillLabelOf(client: PluginClientContext, count: number): string {
  return client.i18n.t(messages, 'scheduledPill.label', { count });
}

/** Props of {@link PostRow}. */
interface PostRowProps {
  // The post to show.
  post: ScheduledPostSummary;

  // The theme colours to draw with.
  colors: ThemeColors;

  // Asks the daemon to drop the post; resolves to null when dropped, or why it was not.
  onCancel: () => Promise<string | null>;
}

/** One post of the list, with its Cancel button. */
function PostRow({ post, colors, onCancel }: PostRowProps): ReactElement {
  const { t, locale } = useTranslation(messages);

  // Why the last cancel did not go through, shown under the post.
  const [failure, setFailure] = useState<string | null>(null);

  // Set while the cancel request is in flight, so a second press does nothing.
  const [isCancelling, setIsCancelling] = useState(false);

  const cancel = async (): Promise<void> => {
    if (isCancelling) {
      return;
    }

    setIsCancelling(true);
    setFailure(null);
    try {
      const reason = await onCancel();
      if (reason !== null) {
        setFailure(t('common.couldNotCancel', { reason }));
      }
    } catch (error: unknown) {
      setFailure(t('common.couldNotCancel', { reason: (error instanceof Error ? error.message : String(error)) }));
    } finally {
      setIsCancelling(false);
    }
  };

  const busyLabel = (post.whenBusy === 'interrupt' ? t('scheduledList.interrupts') : t('scheduledList.waits'));
  const dueLabel = dueLabelOf(post.dueAt, locale);
  const timeLabel = (post.isAtReset ? t('scheduledList.atReset', { time: dueLabel }) : dueLabel);
  return (
    <View style={{ gap: 4, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: '600' }}>{timeLabel}</Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{busyLabel}</Text>
        </View>
        <Pressable
          accessibilityRole='button'
          accessibilityLabel={t('scheduledList.cancelAccessibilityLabel', { time: timeLabel })}
          disabled={isCancelling}
          onPress={() => void cancel()}
          style={{
            paddingHorizontal: 10,
            paddingVertical: 4,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: colors.border,
            opacity: (isCancelling ? 0.5 : 1),
          }}
        >
          <Text style={{ color: colors.foreground, fontSize: 12 }}>{t('scheduledList.cancel')}</Text>
        </Pressable>
      </View>
      <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: 13 }}>{post.preview}</Text>
      {(failure !== null ? <Text style={{ color: colors.statusDanger, fontSize: 12 }}>{failure}</Text> : null)}
    </View>
  );
}

/** Makes the popover, which lists the posts of the agent whose pill was pressed. */
function popoverOf(client: PluginClientContext, store: PostsStore): ComponentType<PluginButtonContentProps> {
  return function ScheduledPostsPopover(props: PluginButtonContentProps): ReactElement {
    const agentId = (props.context === 'agent' ? props.agentId : '');
    const posts = useSyncExternalStore(store.subscribe, () => store.postsOf(agentId));
    const { theme, layout } = props;
    const { t } = useTranslation(messages);

    // Asks the daemon to drop a post; resolves to null when dropped, or why it was not.
    const cancelOf = (postId: string) => async (): Promise<string | null> => {
      const result = await client.rpc(scheduledPostCancel, { agentId, postId });
      return (result.isCancelled ? null : (result.reason ?? t('common.unknownReason')));
    };

    return (
      <View style={[(layout.compact ? { flex: 1 } : POPOVER_SIZE), { backgroundColor: theme.colors.surface0 }]}>
        <ScrollView contentContainerStyle={{ padding: (layout.compact ? 16 : 12) }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: '600' }}>
            {t('scheduledList.heading')}
          </Text>
          {(posts.length === 0 ?
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{t('scheduledList.empty')}</Text> :
            posts.map((post) => (
              <PostRow key={post.id} post={post} colors={theme.colors} onCancel={cancelOf(post.id)} />
            ))
          )}
        </ScrollView>
      </View>
    );
  };
}

/** Keeps the pills in step with the daemon's scheduled posts; returns the cleanup. */
export function registerScheduledPostsPills(client: PluginClientContext): () => void {
  // The pill of each agent, by agent ID.
  const pills = new Map<string, ShownPill>();
  const group = createAgentPills(client, 'scheduled', messages.message('scheduledPill.title'));
  const store = createPostsStore();
  const behavior = { kind: 'popover' as const, Content: popoverOf(client, store) };

  const subscription = client.subscribe(scheduledPostsWatch, {}, (event) => {
    const agents = event.agents.filter((agent) => agent.posts.length > 0);
    store.replace(agents);

    const listed = new Set<string>();
    for (const agent of agents) {
      listed.add(agent.agentId);
      const count = agent.posts.length;
      const shown = pills.get(agent.agentId);
      if (shown === undefined) {
        const registration = group.add({
          id: `auto-resume-scheduled-${agent.agentId.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`,
          workspaceId: agent.workspaceId,
          agentId: agent.agentId,
          button: {
            title: client.i18n.t(messages, 'scheduledPill.title'),
            label: pillLabelOf(client, count),
            icon: PILL_ICON,
            behavior,
          },
        });
        pills.set(agent.agentId, { registration, count });
      } else if (shown.count !== count) {
        shown.registration.update({ label: pillLabelOf(client, count) });
        shown.count = count;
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
