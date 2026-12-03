// Which model writes the on-demand explanation and answers the follow-up
// questions. The choice lives in one file of the framework's user data area, so
// every display that runs those calls uses the same model, and no display owns
// it. This module only says where the file is, what it holds and how a choice
// is written into it: each caller reads and writes the file itself, on every
// call, so a change applies without a reload.

/** The user data area's folder in the home folder, when `ADF_HOME` does not move it. */
const USER_DATA_DIRECTORY_NAME = '.adf';

/** Where the setting lives, relative to the framework's user data area. */
export const MODEL_SETTING_FILE = 'config/question-assist.json';

/** The key of the model in that file. */
export const MODEL_SETTING_KEY = 'model';

/** The model used when the file is missing, unreadable or names no usable model. */
export const DEFAULT_MODEL = 'haiku';

/** The aliases a person picks from; each resolves to the current model of its family. */
export const MODEL_ALIASES = ['haiku', 'sonnet', 'opus'] as const;

/** The longest model name accepted, in characters. */
export const MAX_MODEL_NAME_LENGTH = 200;

/**
 * What a model name may look like: an alias, a full ID such as
 * `claude-sonnet-4-5-20250929`, a cloud provider's ID with dots, colons, `@`
 * or slashes, and a context suffix such as `[1m]`. It may not start with `-`,
 * so a name passed on a command line is never read as an option.
 */
const MODEL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@/[\]-]*$/;

/** One of the offered aliases. */
export type ModelAlias = (typeof MODEL_ALIASES)[number];

/** The setting as a caller uses it. */
export interface ModelSetting {
  /** The model to call: the file's choice, or the default. */
  model: string;

  /** True when the file made no usable choice and the default stands in. */
  isDefault: boolean;

  /** Why the file's content was not used; undefined when it was, or when there is no file. */
  problem?: string;
}

/**
 * The setting file's absolute path, forward slashes: under `adfHome` when it is
 * set, else under the user data area's folder in `homeDirectory`. Undefined
 * when neither is known.
 */
export function modelSettingPath(adfHome: string | undefined, homeDirectory: string | undefined): string | undefined {
  let userDataDirectory: string;
  if (adfHome !== undefined && adfHome !== '') {
    userDataDirectory = adfHome;
  } else if (homeDirectory !== undefined && homeDirectory !== '') {
    userDataDirectory = `${homeDirectory.replace(/[\\/]+$/, '')}/${USER_DATA_DIRECTORY_NAME}`;
  } else {
    return undefined;
  }

  return `${userDataDirectory.replace(/\\/g, '/').replace(/\/+$/, '')}/${MODEL_SETTING_FILE}`;
}

/** True when `name` is one of the offered aliases. */
export function isModelAlias(name: string): name is ModelAlias {
  return (MODEL_ALIASES as readonly string[]).includes(name);
}

/** The model name `value` holds, trimmed, or undefined when it is not a usable name. */
export function normalizeModelName(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const name = value.trim();
  const isUsable = (
    name.length > 0 &&
    name.length <= MAX_MODEL_NAME_LENGTH &&
    MODEL_NAME_PATTERN.test(name)
  );

  return (isUsable ? name : undefined);
}

/** How a model is named on screen: an alias capitalized (`Haiku`), a full ID as it is. */
export function modelLabel(model: string): string {
  return (isModelAlias(model) ? `${model.charAt(0).toUpperCase()}${model.slice(1)}` : model);
}

/** The file's text as a JSON object, or a description of why it is not one. */
function parseDocument(fileText: string): { document: Record<string, unknown> } | { problem: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fileText);
  } catch {
    return { problem: 'The file is not valid JSON.' };
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { problem: 'The file does not hold a JSON object.' };
  }

  return { document: parsed as Record<string, unknown> };
}

/**
 * The setting in the file's text; `undefined` stands for a missing file. A
 * file that is not a JSON object, or whose model is missing or not a usable
 * name, gives the default.
 */
export function readModelSetting(fileText: string | undefined): ModelSetting {
  if (fileText === undefined) {
    return { model: DEFAULT_MODEL, isDefault: true };
  }

  const parsed = parseDocument(fileText);
  if ('problem' in parsed) {
    return { model: DEFAULT_MODEL, isDefault: true, problem: parsed.problem };
  }

  const value = parsed.document[MODEL_SETTING_KEY];
  if (value === undefined) {
    return { model: DEFAULT_MODEL, isDefault: true };
  }

  const model = normalizeModelName(value);
  if (model === undefined) {
    return { model: DEFAULT_MODEL, isDefault: true, problem: `"${MODEL_SETTING_KEY}" is not a usable model name.` };
  }

  return { model, isDefault: false };
}

/** The model the file's text chooses, or the default; `undefined` stands for a missing file. */
export function modelOf(fileText: string | undefined): string {
  return readModelSetting(fileText).model;
}

/**
 * The file's new text with `model` chosen and every other key kept as it was;
 * `undefined` stands for a missing file. Throws when `model` is not a usable
 * name, or when the file holds something other than a JSON object, which a
 * person then fixes by hand rather than losing it.
 */
export function withModelSetting(fileText: string | undefined, model: string): string {
  const name = normalizeModelName(model);
  if (name === undefined) {
    throw new Error(
      `"${model}" is not a usable model name: use letters, digits and . _ : @ / [ ] -, ` +
      `start with a letter or digit, and keep it within ${MAX_MODEL_NAME_LENGTH} characters.`,
    );
  }

  let document: Record<string, unknown> = {};
  if (fileText !== undefined && fileText.trim() !== '') {
    const parsed = parseDocument(fileText);
    if ('problem' in parsed) {
      throw new Error(`${parsed.problem} Fix or remove the file, then choose the model again.`);
    }

    document = parsed.document;
  }

  return `${JSON.stringify({ ...document, [MODEL_SETTING_KEY]: name }, null, 2)}\n`;
}
