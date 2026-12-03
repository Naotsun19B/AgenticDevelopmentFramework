import { defineRpc, defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

/** The longest model name the settings screen sends; the daemon checks the name itself. */
const MAX_MODEL_INPUT_LENGTH = 200;

/** The model setting of the explanation and follow-up questions, as the settings screen shows it. */
export interface ModelSettingState {
  /** The model a new explanation or follow-up question goes to. */
  model: string;

  /** True when the setting file chooses no usable model and the default stands in. */
  isDefault: boolean;

  /** Why the file's content was not used; null when it was, or when there is no file. */
  problem: string | null;

  /** The setting file's absolute path, whether or not it exists. */
  file: string;
}

/** The setting as it crosses the wire. */
const MODEL_SETTING_STATE = z.object({
  model: z.string(),
  isDefault: z.boolean(),
  problem: z.string().nullable(),
  file: z.string(),
});

/** Reads the model setting from the framework's user data area. */
export const modelSettingRead = defineRpc({
  name: 'question-assist.model-setting.read',
  input: z.object({}),
  output: MODEL_SETTING_STATE,
});

/**
 * Chooses the model, keeping the setting file's other keys. Rejects a name the
 * question-assist pack does not accept and a file that is not a JSON object.
 */
export const modelSettingSave = defineRpc({
  name: 'question-assist.model-setting.save',
  input: z.object({ model: z.string().trim().min(1).max(MAX_MODEL_INPUT_LENGTH) }),
  output: MODEL_SETTING_STATE,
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
