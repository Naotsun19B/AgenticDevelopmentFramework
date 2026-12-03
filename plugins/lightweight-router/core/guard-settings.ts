// What a person can tune about the turn-ending guard: how long a classifier may
// take, how sure it must be, and where the local classifier lives; and what the
// same stop does with a reply that breaks the next-command form. The values
// sit in the pack's settings file in the framework's user data area, under one
// key, beside the settings the commands change.
//
// Only what differs from the defaults is written back, so that a default
// changed here later reaches everyone who never touched that value.

/** Where the local classifier is, and how far its label is trusted. */
export interface LocalClassifierSettings {
  /** The chat endpoint of the local model server. The closing sentence is sent here. */
  url: string;

  /** The model asked, by the name the server knows it under. */
  model: string;

  /** How long the server keeps the model loaded after a request, in the server's own notation. */
  keepAlive: string;

  /** Below this probability of the chosen label, the label is ignored and the regexes decide. */
  labelProbabilityMin: number;
}

/** What the check of the next-command form does with a reply that breaks it. */
export const NEXT_COMMAND_CHECKS = ['off', 'record', 'block'] as const;

/** `off` checks nothing, `record` only records a broken reply, and `block` also sends it back once. */
export type NextCommandCheck = (typeof NEXT_COMMAND_CHECKS)[number];

/** The guard's tunable values. */
export interface GuardSettings {
  /** How long a classifier may take before the regexes decide, in milliseconds. */
  timeoutMs: number;

  /** Below this confidence a label is ignored, for a classifier that names no floor of its own. */
  confidenceMin: number;

  /** The local classifier. */
  local: LocalClassifierSettings;

  /**
   * What the stop does with a reply that breaks the agreed form of a next-command recommendation
   * (the command-buttons pack's rule). Independent of whether the turn-ending guard is on.
   */
  nextCommands: NextCommandCheck;
}

/** The key the guard's values sit under in the settings file. */
export const GUARD_SETTINGS_KEY = 'guardOptions';

/** Shortest and longest time a classifier may be given, in milliseconds. */
const TIMEOUT_RANGE_MS = { min: 500, max: 30_000 } as const;

/**
 * The values used when the settings file names none.
 *
 * The local model and its floor were chosen by an offline evaluation on a
 * labeled sample of stops. The time limit covers the first request after a
 * break, which pays for loading the model from disk.
 */
export const DEFAULT_GUARD_SETTINGS: GuardSettings = {
  timeoutMs: 4000,
  confidenceMin: 0.6,
  local: {
    url: 'http://127.0.0.1:11434/api/chat',
    model: 'qwen3.5:2b',
    keepAlive: '30m',
    labelProbabilityMin: 0.8,
  },
  nextCommands: 'block',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// A probability from the file, or the default when it is missing or out of range.
function probabilityOf(value: unknown, defaultValue: number): number {
  return (typeof value === 'number' && value >= 0 && value <= 1 ? value : defaultValue);
}

// A non-empty text from the file, or the default.
function textOf(value: unknown, defaultValue: string): string {
  return (typeof value === 'string' && value.trim() !== '' ? value : defaultValue);
}

// An HTTP address from the file, or the default.
function addressOf(value: unknown, defaultValue: string): string {
  return (typeof value === 'string' && /^https?:\/\/\S+$/.test(value) ? value : defaultValue);
}

// What the next-command check does, from the file, or the default.
function nextCommandCheckOf(value: unknown, defaultValue: NextCommandCheck): NextCommandCheck {
  return ((NEXT_COMMAND_CHECKS as readonly unknown[]).includes(value) ? (value as NextCommandCheck) : defaultValue);
}

/**
 * Reads the guard's values from what the settings file holds under its key.
 *
 * A value that is missing or invalid takes its default, one by one, so that
 * one mistyped value does not undo the others.
 */
export function parseGuardSettings(stored: unknown): GuardSettings {
  const values = (isRecord(stored) ? stored : {});
  const local = (isRecord(values.local) ? values.local : {});
  const defaults = DEFAULT_GUARD_SETTINGS;
  const isTimeoutValid = (
    typeof values.timeoutMs === 'number' &&
    values.timeoutMs >= TIMEOUT_RANGE_MS.min &&
    values.timeoutMs <= TIMEOUT_RANGE_MS.max
  );

  return {
    timeoutMs: (isTimeoutValid ? (values.timeoutMs as number) : defaults.timeoutMs),
    confidenceMin: probabilityOf(values.confidenceMin, defaults.confidenceMin),
    local: {
      url: addressOf(local.url, defaults.local.url),
      model: textOf(local.model, defaults.local.model),
      keepAlive: textOf(local.keepAlive, defaults.local.keepAlive),
      labelProbabilityMin: probabilityOf(local.labelProbabilityMin, defaults.local.labelProbabilityMin),
    },
    nextCommands: nextCommandCheckOf(values.nextCommands, defaults.nextCommands),
  };
}

// The entries of `values` that differ from `defaults`, or undefined when none does.
function differingEntries<TValues extends object>(
  values: Readonly<TValues>,
  defaults: Readonly<TValues>,
): Partial<TValues> | undefined {
  const differing: Partial<TValues> = {};
  for (const key of Object.keys(values) as (keyof TValues)[]) {
    if (values[key] !== defaults[key]) {
      differing[key] = values[key];
    }
  }

  return (Object.keys(differing).length > 0 ? differing : undefined);
}

/**
 * Returns what the settings file should hold under the guard's key: only the
 * values that differ from the defaults, or undefined when none does.
 */
export function customizedGuardSettings(settings: Readonly<GuardSettings>): Record<string, unknown> | undefined {
  const defaults = DEFAULT_GUARD_SETTINGS;
  const { local, ...general } = settings;
  const { local: defaultLocal, ...defaultGeneral } = defaults;
  const customized: Record<string, unknown> = { ...differingEntries(general, defaultGeneral) };
  const customizedLocal = differingEntries(local, defaultLocal);
  if (customizedLocal !== undefined) {
    customized.local = customizedLocal;
  }

  return (Object.keys(customized).length > 0 ? customized : undefined);
}
