import { defineRpc, defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

/** What an agent's pending resume is doing: waiting for its time, or given up at a limit. */
export type ResumePhase = 'waiting' | 'gave_up';

/** One Claude agent whose session the auto-resume Mod is resuming, or has given up on. */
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

  /** Most resumes in a row before the Mod gives up. */
  maxConsecutive: number;

  /** When the Mod last wrote the session's file, as an ISO time. */
  updatedAt: string;
}

/** Every Claude agent with a pending or given-up resume. */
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

/** Sends `/auto-resume cancel` to an agent, dropping its pending resume. */
export const resumeCancel = defineRpc({
  name: 'auto-resume-status.cancel',
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: z.object({
    isSent: z.boolean(),
    reason: z.string().nullable(),
  }),
});
