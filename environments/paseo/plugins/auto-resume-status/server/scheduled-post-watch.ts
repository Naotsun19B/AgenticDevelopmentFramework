// Serves the scheduled posts to the app: streams every agent's posts for the
// composer pills, schedules and cancels posts, and looks up when an agent's
// used-up usage window resets. The executor keeps the posts; only the first
// characters of each post's text leave the daemon.

import type { PluginServerContext } from '@getpaseo/plugin/server';

import {
  type ScheduledPostsAgent,
  type ScheduledPostsEvent,
  type ScheduledPostSummary,
  scheduledPostCancel,
  scheduledPostCreate,
  scheduledPostsWatch,
  usageResetLookup,
} from '../shared/contracts';
import type { ResumeExecutor } from './resume-executor';
import { isSafeAgentId } from './scheduled-post-files';
import type { ScheduledPostRejection, ScheduledPostView } from './vendored-modules/auto-resume/resume-supervisor';
import { MAX_SCHEDULED_POSTS_PER_AGENT } from './vendored-modules/auto-resume/scheduled-post';
import { usageLimitStateOf } from './vendored-modules/auto-resume/usage-limit';

/** How many characters of a post's text the pill is given. */
const PREVIEW_LENGTH = 80;

/** What the time of a post at the usage limit's reset is written as. */
const RESET_TIME = 'reset';

/** The sentence shown to the person for each reason a post was not scheduled. */
const REJECTION_REASONS: Readonly<Record<ScheduledPostRejection, string>> = {
  'empty-text': 'The message is empty.',
  'invalid-time': 'The time could not be read or has already passed. Use a time such as 15:00, 30m, 2h or 1h30m.',
  'no-usage-limit': 'No usage limit of this agent is used up, so there is no reset to wait for.',
  'too-many': `This agent already has ${MAX_SCHEDULED_POSTS_PER_AGENT} scheduled posts.`,
  'stopped': 'Scheduled posts are stopped on this host. Try again once the plugin has restarted.',
};

/** The key a post at the reset is remembered by. */
function resetKeyOf(agentId: string, postId: string): string {
  return `${agentId}\n${postId}`;
}

/** The first characters of a text, never splitting a character in two. */
function previewOf(text: string): string {
  return Array.from(text).slice(0, PREVIEW_LENGTH).join('');
}

/**
 * Serves the scheduled posts' subscription and calls; returns the cleanup that
 * stops listening to the executor.
 */
export function registerScheduledPostWatch(server: PluginServerContext, executor: ResumeExecutor): () => void {
  // The posts scheduled for the reset, by agent and post. The pack keeps only the time, so this
  // is remembered here; after the daemon restarts, such a post shows its time instead.
  const resetPostKeys = new Set<string>();

  // The latest list sent, and its JSON to send again only on a change.
  let lastEvent: ScheduledPostsEvent = { agents: [] };
  let lastKey = JSON.stringify(lastEvent);

  // The push function of each subscribed client.
  const subscribers = new Set<(event: ScheduledPostsEvent) => Promise<void>>();

  // Set while the list is built, so a change meanwhile does not build it a second time at once.
  let isBuilding = false;

  // Set when the posts changed while the list was built, so it is built once more afterwards.
  let isOutdated = false;

  const summaryOf = (agentId: string, post: Readonly<ScheduledPostView>): ScheduledPostSummary => ({
    id: post.id,
    dueAt: new Date(post.dueAtMs).toISOString(),
    whenBusy: post.activeTurnBehavior,
    preview: previewOf(post.text),
    isAtReset: resetPostKeys.has(resetKeyOf(agentId, post.id)),
  });

  const buildEvent = async (): Promise<ScheduledPostsEvent> => {
    const agents: ScheduledPostsAgent[] = [];
    const listedKeys = new Set<string>();
    for (const agentId of executor.agentsWithScheduledPosts().sort()) {
      const posts = executor.listScheduledPosts(agentId);
      for (const post of posts) {
        listedKeys.add(resetKeyOf(agentId, post.id));
      }

      // An agent whose workspace cannot be looked up has nowhere to show its pill yet.
      const workspaceId = await executor.workspaceOf(agentId);
      if (posts.length === 0 || workspaceId === undefined) {
        continue;
      }

      agents.push({ agentId, workspaceId, posts: posts.map((post) => summaryOf(agentId, post)) });
    }

    for (const key of [...resetPostKeys]) {
      if (!listedKeys.has(key)) {
        resetPostKeys.delete(key);
      }
    }

    return { agents };
  };

  const refresh = async (): Promise<void> => {
    if (isBuilding) {
      isOutdated = true;
      return;
    }

    isBuilding = true;
    try {
      do {
        isOutdated = false;
        const event = await buildEvent();
        const key = JSON.stringify(event);
        if (key !== lastKey) {
          lastKey = key;
          lastEvent = event;
          for (const push of subscribers) {
            void push(lastEvent).catch(() => undefined);
          }
        }
      } while (isOutdated);
    } catch (error: unknown) {
      console.error('[auto-resume-status] could not list the scheduled posts:', error);
    } finally {
      isBuilding = false;
    }
  };

  const stopListening = executor.onScheduledPostsChanged(() => {
    void refresh();
  });

  // Not async: Paseo closes a subscription once its handler's promise settles.
  server.handle(scheduledPostsWatch, (_input, { push, signal, paseo: client }) => {
    executor.takeClient(client);
    subscribers.add(push);
    signal.addEventListener('abort', () => subscribers.delete(push), { once: true });
    void push(lastEvent).catch(() => undefined);
    void refresh();
  });

  server.handle(scheduledPostCreate, async (input, { paseo: client }) => {
    executor.takeClient(client);
    if (!isSafeAgentId(input.agentId)) {
      return { isScheduled: false, reason: 'This agent cannot have scheduled posts.' };
    }

    const result = await executor.schedulePost(input.agentId, {
      text: input.text,
      when: input.when,
      utcOffsetMinutes: input.utcOffsetMinutes,
      activeTurnBehavior: input.whenBusy,
    });
    if (result.kind === 'rejected') {
      return { isScheduled: false, reason: REJECTION_REASONS[result.reason] };
    }

    if (input.when.trim().toLowerCase() === RESET_TIME) {
      resetPostKeys.add(resetKeyOf(input.agentId, result.post.id));
    }

    void refresh();
    return { isScheduled: true, postId: result.post.id, dueAt: new Date(result.post.dueAtMs).toISOString() };
  });

  server.handle(scheduledPostCancel, async ({ agentId, postId }, { paseo: client }) => {
    executor.takeClient(client);
    if (!executor.cancelScheduledPost(agentId, postId)) {
      return { isCancelled: false, reason: 'This post was already sent or cancelled.' };
    }

    void refresh();
    return { isCancelled: true };
  });

  server.handle(usageResetLookup, async ({ agentId }, { paseo: client }) => {
    executor.takeClient(client);
    // The reason the usage could not be read is not passed on: it may name the daemon's connection.
    const windows = await executor.readUsageWindows(agentId).catch(() => undefined);
    if (windows === undefined) {
      return { resetsAt: null };
    }

    // No margin: the dialog shows the reset itself, and a post at the reset adds the margin when scheduled.
    const usage = usageLimitStateOf(windows, Date.now(), 0);
    return { resetsAt: (usage.kind === 'exhausted' ? new Date(usage.resumeAtMs).toISOString() : null) };
  });

  return stopListening;
}
