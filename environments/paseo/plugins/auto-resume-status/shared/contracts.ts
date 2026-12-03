import { defineRpc, defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

/** What an agent's pending resume is doing: waiting for its time, or given up at a limit. */
export type ResumePhase = 'waiting' | 'gave_up';

/** One agent whose session is waiting for a resume, or was given up on. */
export interface ResumeAgentStatus {
  /** The Paseo agent. */
  agentId: string;

  /** The agent's workspace; the pill is registered there. */
  workspaceId: string;

  /** Waiting for the scheduled resume, or given up. */
  phase: ResumePhase;

  /** The API error's label, such as `overloaded`. */
  label: string;

  /** When the waiting resume fires, as an ISO time; null when given up. */
  dueAt: string | null;

  /** Which resume in a row the waiting one is, from 1. */
  attempt: number;

  /** Most resumes in a row before giving up. */
  maxConsecutive: number;

  /** When the session's file was last written, as an ISO time. */
  updatedAt: string;
}

/** Every agent with a pending or given-up resume. */
export interface ResumeStatusEvent {
  /** The agents, one entry each. */
  agents: readonly ResumeAgentStatus[];
}

/**
 * Streams the agents with a pending or given-up resume: the whole list when the
 * client subscribes, then again whenever it changes.
 */
export const resumeStatusWatch = defineSubscription({
  name: 'auto-resume-status.watch',
  input: z.object({}),
  event: z.custom<ResumeStatusEvent>((value) => typeof value === 'object' && value !== null),
});

/** Drops an agent's pending resume. */
export const resumeCancel = defineRpc({
  name: 'auto-resume-status.cancel',
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: z.object({
    isCancelled: z.boolean(),
    reason: z.string().nullable(),
  }),
});

/**
 * What a scheduled post does when its time comes while the agent is mid-turn:
 * `queue` waits for the turn to end and then sends, `interrupt` stops the turn and sends.
 */
export type ScheduledPostWhenBusy = 'queue' | 'interrupt';

/** The values of {@link ScheduledPostWhenBusy}, for the schemas. */
const WHEN_BUSY_VALUES = ['queue', 'interrupt'] as const;

/** The most a client's clock may be off UTC, in minutes either way (UTC-12:00 to UTC+14:00, with room). */
const MAX_UTC_OFFSET_MINUTES = 14 * 60;

/** One scheduled post, as the composer pill lists it. The full text stays on the daemon. */
export interface ScheduledPostSummary {
  /** The post's ID, unique among the agent's posts; {@link scheduledPostCancel} takes it. */
  id: string;

  /** When the post is sent, as an ISO time. For a post at the limit reset, the reset plus the margin. */
  dueAt: string;

  /** What the post does if the agent is mid-turn at `dueAt`. */
  whenBusy: ScheduledPostWhenBusy;

  /** The first 80 characters of the text, to tell the posts apart. */
  preview: string;

  /** True when the post was scheduled for the usage limit's reset (`reset`) rather than for a time. */
  isAtReset: boolean;
}

/** One agent that has scheduled posts. */
export interface ScheduledPostsAgent {
  /** The Paseo agent. */
  agentId: string;

  /** The agent's workspace; the pill is registered there. */
  workspaceId: string;

  /** The agent's posts, earliest `dueAt` first. Never empty: an agent without posts is left out. */
  posts: readonly ScheduledPostSummary[];
}

/** Every agent with at least one scheduled post. */
export interface ScheduledPostsEvent {
  /** The agents, one entry each. */
  agents: readonly ScheduledPostsAgent[];
}

/**
 * Streams the agents with scheduled posts: the whole list when the client
 * subscribes, then the whole list again whenever any post is added, sent,
 * cancelled or dropped.
 */
export const scheduledPostsWatch = defineSubscription({
  name: 'auto-resume-status.scheduled-posts.watch',
  input: z.object({}),
  event: z.custom<ScheduledPostsEvent>((value) => typeof value === 'object' && value !== null),
});

/**
 * Schedules a post to an agent. The daemon parses `when`, so the client sends it as typed.
 * A refused post answers `isScheduled: false` with the reason rather than throwing.
 */
export const scheduledPostCreate = defineRpc({
  name: 'auto-resume-status.scheduled-post.create',
  input: z.object({
    // The Paseo agent the post goes to.
    agentId: z.string().min(1),

    // The text to send, as the person wrote it.
    text: z.string().min(1),

    // When to send: a clock time (`15:00`, the next one to come), a delay (`30m`, `2h`, `1h30m`),
    // or `reset` for the reset of the agent's used-up usage window.
    when: z.string().min(1),

    // What the post does if the agent is mid-turn at its time.
    whenBusy: z.enum(WHEN_BUSY_VALUES),

    // The client's local time minus UTC, in minutes (UTC+09:00 is 540), so that `15:00` is read
    // as the person's own clock rather than the daemon's.
    utcOffsetMinutes: z.number().int().min(-MAX_UTC_OFFSET_MINUTES).max(MAX_UTC_OFFSET_MINUTES),
  }),
  output: z.object({
    // Whether the post was scheduled.
    isScheduled: z.boolean(),

    // The new post's ID; present when scheduled.
    postId: z.string().optional(),

    // When the post is sent, as an ISO time; present when scheduled.
    dueAt: z.string().optional(),

    // Why it was not scheduled, as an English sentence shown to the person; present when not scheduled.
    reason: z.string().optional(),
  }),
});

/** Drops one scheduled post before it is sent. */
export const scheduledPostCancel = defineRpc({
  name: 'auto-resume-status.scheduled-post.cancel',
  input: z.object({
    // The agent the post belongs to.
    agentId: z.string().min(1),

    // The post, from {@link ScheduledPostSummary.id}.
    postId: z.string().min(1),
  }),
  output: z.object({
    // Whether the post was dropped.
    isCancelled: z.boolean(),

    // Why it was not, as an English sentence (for one, it was already sent); present when not cancelled.
    reason: z.string().optional(),
  }),
});

/**
 * Looks up when the agent's used-up usage window resets, the time a `reset` post would use.
 * The schedule dialog shows it beside "At limit reset" and disables that choice on null.
 */
export const usageResetLookup = defineRpc({
  name: 'auto-resume-status.usage-reset.lookup',
  input: z.object({
    // The Paseo agent whose provider's usage is read.
    agentId: z.string().min(1),
  }),
  output: z.object({
    // The latest reset among the agent's used-up windows, as an ISO time, or null when no window
    // is used up (or the usage cannot be read).
    resetsAt: z.string().nullable(),
  }),
});
