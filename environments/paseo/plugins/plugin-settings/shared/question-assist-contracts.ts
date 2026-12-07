// The RPCs of the Question Assist panel: the model of the AI explanation and
// the follow-up questions, and the Paseo provider that runs it, kept in the framework's config/question-assist.json,
// which the question-assist Mod in Claude Code and the question-assist plugin read too.

import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

/** The longest model name the panel sends; the daemon checks the name itself. */
const MAX_MODEL_INPUT_LENGTH = 200;

/** The longest provider ID the panel sends; the daemon checks the ID itself. */
const MAX_PROVIDER_INPUT_LENGTH = 64;

/** The model setting of the explanation and follow-up questions, as the panel shows it. */
export interface ModelSettingState {
  /** Paseo's ID of the provider that runs the model, such as `claude` or `codex`. */
  provider: string;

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
  provider: z.string(),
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
 * Chooses the provider and its model, keeping the setting file's other keys.
 * Rejects an ID or a name the question-assist pack does not accept and a file
 * that is not a JSON object.
 */
export const modelSettingSave = defineRpc({
  name: 'question-assist.model-setting.save',
  input: z.object({
    provider: z.string().trim().min(1).max(MAX_PROVIDER_INPUT_LENGTH),
    model: z.string().trim().min(1).max(MAX_MODEL_INPUT_LENGTH),
  }),
  output: MODEL_SETTING_STATE,
});
