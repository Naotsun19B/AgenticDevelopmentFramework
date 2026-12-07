// Which model writes the on-demand explanation and answers the follow-up
// questions, and which provider runs it: Claude through its own CLI, or any
// other provider a development environment such as Paseo can start an agent
// on. A display that can only call Claude uses the default model whenever the
// choice names another provider. The choice lives in one file of the framework's user data area, so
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

/** The key of the provider in that file; a file without it means Claude. */
export const PROVIDER_SETTING_KEY = 'provider';

/** The provider used when the file names none, or no usable one: Claude, through its own CLI. */
export const DEFAULT_PROVIDER = 'claude';

/** The model used when the file is missing, unreadable or names no usable model. */
export const DEFAULT_MODEL = 'haiku';

/** The aliases a person picks from; each resolves to the current model of its family. */
export const MODEL_ALIASES = ['haiku', 'sonnet', 'opus'] as const;

/** The longest model name accepted, in characters. */
export const MAX_MODEL_NAME_LENGTH = 200;

/** The longest provider ID accepted, in characters. */
export const MAX_PROVIDER_ID_LENGTH = 64;

/**
 * What a provider ID may look like: Paseo's IDs such as `claude`, `codex` or
 * `antigravity`, in lower case letters, digits and `-`, starting with a letter
 * or digit. It never holds the `/` that joins it to a model in Paseo's
 * `provider/model` form.
 */
const PROVIDER_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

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
  /** The provider that runs the model: the file's choice, or the default. */
  provider: string;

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

/** The provider ID `value` holds, trimmed, or undefined when it is not a usable ID. */
export function normalizeProviderId(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const id = value.trim();
  const isUsable = (
    id.length > 0 &&
    id.length <= MAX_PROVIDER_ID_LENGTH &&
    PROVIDER_ID_PATTERN.test(id)
  );

  return (isUsable ? id : undefined);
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

/** The default setting, with why the file's content was not used when there is a reason. */
function defaultSetting(problem?: string): ModelSetting {
  return {
    provider: DEFAULT_PROVIDER,
    model: DEFAULT_MODEL,
    isDefault: true,
    ...(problem === undefined ? {} : { problem }),
  };
}

/**
 * The setting in the file's text; `undefined` stands for a missing file. A
 * file without a provider means Claude. A file that is not a JSON object, whose
 * provider is not a usable ID, or whose model is missing or not a usable name,
 * gives the default provider and model together, since a model only means
 * something to its own provider.
 */
export function readModelSetting(fileText: string | undefined): ModelSetting {
  if (fileText === undefined) {
    return defaultSetting();
  }

  const parsed = parseDocument(fileText);
  if ('problem' in parsed) {
    return defaultSetting(parsed.problem);
  }

  const providerValue = parsed.document[PROVIDER_SETTING_KEY];
  const provider = (providerValue === undefined ? DEFAULT_PROVIDER : normalizeProviderId(providerValue));
  if (provider === undefined) {
    return defaultSetting(`"${PROVIDER_SETTING_KEY}" is not a usable provider ID.`);
  }

  const modelValue = parsed.document[MODEL_SETTING_KEY];
  if (modelValue === undefined) {
    // Another provider without a model chooses nothing that can be called.
    const problem = `"${PROVIDER_SETTING_KEY}" is set but "${MODEL_SETTING_KEY}" is missing.`;
    return defaultSetting((provider === DEFAULT_PROVIDER ? undefined : problem));
  }

  const model = normalizeModelName(modelValue);
  if (model === undefined) {
    return defaultSetting(`"${MODEL_SETTING_KEY}" is not a usable model name.`);
  }

  return { provider, model, isDefault: false };
}

/** The model the file's text chooses, or the default; `undefined` stands for a missing file. */
export function modelOf(fileText: string | undefined): string {
  return readModelSetting(fileText).model;
}

/**
 * The model a display that can only call Claude uses: the file's choice when it
 * names Claude, else the default, since another provider's model cannot be
 * called there. `undefined` stands for a missing file.
 */
export function claudeModelOf(fileText: string | undefined): string {
  const setting = readModelSetting(fileText);
  return (setting.provider === DEFAULT_PROVIDER ? setting.model : DEFAULT_MODEL);
}

/**
 * The file's new text with `model` of `provider` chosen and every other key
 * kept as it was; `undefined` stands for a missing file. Throws when `provider`
 * is not a usable ID or `model` not a usable name, or when the file holds
 * something other than a JSON object, which a person then fixes by hand rather
 * than losing it.
 */
export function withModelSetting(fileText: string | undefined, provider: string, model: string): string {
  const providerId = normalizeProviderId(provider);
  if (providerId === undefined) {
    throw new Error(
      `"${provider}" is not a usable provider ID: use lower case letters, digits and -, ` +
      `start with a letter or digit, and keep it within ${MAX_PROVIDER_ID_LENGTH} characters.`,
    );
  }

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

  const chosen = { ...document, [PROVIDER_SETTING_KEY]: providerId, [MODEL_SETTING_KEY]: name };
  return `${JSON.stringify(chosen, null, 2)}\n`;
}
