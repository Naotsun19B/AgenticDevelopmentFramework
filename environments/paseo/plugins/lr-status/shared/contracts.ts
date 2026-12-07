import { defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

/** One published status line and when it was shown. */
export interface LrStatusLine {
  /** The status line exactly as the Mod's status bar shows it. */
  line: string;

  /** When it was shown, as an ISO time. */
  at: string;
}

/** The routing classifier's latest verdict. */
export interface LrRouteStatus extends LrStatusLine {
  /** The recommended route's short name, such as `primary` or `source-explorer`. */
  route: string;

  /** The classifier's confidence, or null when it fell back. */
  confidence: number | null;
}

/** The turn-ending guard's latest verdict. */
export interface LrGuardStatus extends LrStatusLine {
  /** What the guard blocked the stop for, or null when it let the turn end. */
  block: string | null;

  /** `model` when the classifier decided, `regex` when the regexes did. */
  source: string;
}

/** One agent and the latest status published by its LR guard. */
export interface LrAgentStatus {
  /** The Paseo agent. */
  agentId: string;

  /** The agent's workspace; the pill is registered there. */
  workspaceId: string;

  /** The harness that provides the status. */
  provider: 'claude' | 'codex' | 'antigravity';

  /** When the guard last wrote the status file, or empty before its first verdict. */
  updatedAt: string;

  /** The idle line: the mode, whether the guard is on, and the provider. */
  idle?: LrStatusLine;

  /** The latest routing verdict, absent until the first one. */
  route?: LrRouteStatus;

  /** The latest turn-ending verdict, absent until the first one. */
  guard?: LrGuardStatus;
}

/** Every agent eligible for the LR pill. */
export interface LrStatusEvent {
  /** The agents, one entry each. */
  agents: readonly LrAgentStatus[];
}

/**
 * Streams the agents' latest lightweight-router status: the whole list when the
 * client subscribes, then again whenever any agent's status changes.
 */
export const lrStatusWatch = defineSubscription({
  name: 'lr-status.watch',
  input: z.object({}),
  event: z.custom<LrStatusEvent>((value) => typeof value === 'object' && value !== null),
});
