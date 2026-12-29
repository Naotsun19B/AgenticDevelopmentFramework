import { defineRpc, defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

import { MAX_IMAGE_BYTES } from './image-limits';

/** Only the daemon chooses the filename, on the machine running the agent. */
export const saveQuestionImage = defineRpc({
  name: 'question-assist.save-image',
  input: z.object({
    requestId: z.string().min(1),
    image: z.string().min(1).max(4 * Math.ceil(MAX_IMAGE_BYTES / 3)),
  }),
  output: z.string().min(1),
});

/** Only the daemon resolves the agent's working directory. */
export const readAntigravityAnswers = defineRpc({
  name: 'question-assist.answers',
  input: z.object({ agentId: z.string().min(1), callId: z.string().min(1) }),
  output: z.record(z.string(), z.array(z.string())).nullable(),
});

/** One agent waiting on an AskUserQuestion call. */
export interface PendingQuestion {
  /** The agent that asked. */
  agentId: string;

  /** The agent's workspace; the pill is registered there. */
  workspaceId: string;

  /** The permission request Paseo opened for the call. */
  requestId: string;

  /** The call's tool_use ID, which the question-assist Mod logs it under; empty when the provider gave none. */
  toolUseId: string;

  /** The agent's working directory, whose Q&A log holds the call. */
  directory: string;

  /** The question texts, to find the call when the ID is missing. */
  questionTexts: readonly string[];
}

/** Every agent waiting on a question, as one list. */
export interface PendingQuestionsEvent {
  /** The waiting questions, one per agent at most. */
  pending: readonly PendingQuestion[];
}

/**
 * Streams the questions agents wait on: the current list when the client
 * subscribes, then the whole list again whenever a question opens or closes.
 */
export const pendingQuestionsWatch = defineSubscription({
  name: 'question-assist.pending',
  input: z.object({}),
  event: z.custom<PendingQuestionsEvent>((value) => typeof value === 'object' && value !== null),
});
