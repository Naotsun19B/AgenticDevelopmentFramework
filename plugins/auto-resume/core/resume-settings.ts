// What a person can tune about the resume: whether it runs, how long it waits,
// where it gives up, and whether a turn stopped by a used-up quota is resumed.
// The values live in one file of the user data area, so they are the same
// whichever display runs the resume. Pure shapes and text only.

/** Where the settings live, relative to the framework's user data area. */
export const RESUME_SETTINGS_FILE = 'config/auto-resume.json';

/** The resume's tunable values, defaults filled in. */
export interface ResumeSettings {
  /** Whether resumes are sent at all. When off, failures are still watched and logged. */
  isEnabled: boolean;

  /** The waits before the first, second and later resumes in a row, in seconds. */
  delaysSeconds: readonly number[];

  /** Most resumes in a row before giving up. */
  maxConsecutive: number;

  /** Most resumes within any hour. */
  maxPerHour: number;

  /** How a turn stopped by a used-up quota is resumed. */
  usageLimit: UsageLimitSettings;

  /** What is set for one provider, by the name the development environment gives it. */
  providers: Readonly<Record<string, ProviderSettings>>;
}

/** How a turn stopped by a used-up quota is resumed. */
export interface UsageLimitSettings {
  /** Whether such a turn is resumed once the quota starts over. */
  isEnabled: boolean;

  /** How long after the reset the resume is sent, in seconds. */
  marginSeconds: number;
}

/** What is set for one provider. */
export interface ProviderSettings {
  /** Whether a turn of this provider stopped by a used-up quota is resumed. */
  isUsageLimitEnabled: boolean;
}

/** The values the resume runs with when the file is missing or says nothing. */
export const DEFAULT_RESUME_SETTINGS: ResumeSettings = {
  isEnabled: true,
  delaysSeconds: [60, 180, 600],
  maxConsecutive: 3,
  maxPerHour: 6,
  usageLimit: { isEnabled: true, marginSeconds: 60 },
  providers: {},
};

/** The range of the wait after a reset, in seconds. */
const MARGIN_RANGE_SECONDS: readonly [number, number] = [0, 60 * 60];

/** The shortest and the longest wait a person may set, in seconds. */
const DELAY_RANGE_SECONDS: readonly [number, number] = [1, 24 * 60 * 60];

/** The range of the limit on resumes in a row. */
const MAX_CONSECUTIVE_RANGE: readonly [number, number] = [1, 20];

/** The range of the limit on resumes per hour. */
const MAX_PER_HOUR_RANGE: readonly [number, number] = [1, 60];

/** Returns a whole number within a range, or the fallback when the value is not one. */
function countWithin(value: unknown, range: readonly [number, number], fallback: number): number {
  const isValid = typeof value === 'number' && Number.isInteger(value) && value >= range[0] && value <= range[1];

  return (isValid ? value : fallback);
}

/** Returns the waits a file names, or the fallback unless every one of them is a wait within the range. */
function delaysOf(value: unknown, fallback: readonly number[]): readonly number[] {
  if (!Array.isArray(value) || value.length === 0) {
    return fallback;
  }

  const areValid = value.every(
    (seconds) => (
      typeof seconds === 'number' &&
      Number.isFinite(seconds) &&
      seconds >= DELAY_RANGE_SECONDS[0] &&
      seconds <= DELAY_RANGE_SECONDS[1]
    ),
  );

  return (areValid ? [...value] : fallback);
}

/** Returns a value as the fields of a JSON object, or undefined when it is not one. */
function fieldsOf(value: unknown): Record<string, unknown> | undefined {
  const isObject = typeof value === 'object' && value !== null && !Array.isArray(value);

  return (isObject ? value as Record<string, unknown> : undefined);
}

/** Returns a value as a flag, or the fallback when it is not one. */
function flagOf(value: unknown, fallback: boolean): boolean {
  return (typeof value === 'boolean' ? value : fallback);
}

/** Returns the usage limit's values a file names, each falling back on its own. */
function usageLimitOf(value: unknown): UsageLimitSettings {
  const fields = fieldsOf(value) ?? {};
  const fallback = DEFAULT_RESUME_SETTINGS.usageLimit;

  return {
    isEnabled: flagOf(fields.enabled, fallback.isEnabled),
    marginSeconds: countWithin(fields.marginSeconds, MARGIN_RANGE_SECONDS, fallback.marginSeconds),
  };
}

/** Returns the providers a file names; one that is not an object is left out on its own. */
function providersOf(value: unknown): Record<string, ProviderSettings> {
  const providers: Record<string, ProviderSettings> = {};
  for (const [providerId, providerValue] of Object.entries(fieldsOf(value) ?? {})) {
    const fields = fieldsOf(providerValue);
    if (fields !== undefined) {
      providers[providerId] = { isUsageLimitEnabled: flagOf(fields.usageLimit, true) };
    }
  }

  return providers;
}

/** Whether a turn of the provider stopped by a used-up quota is resumed. */
export function isUsageLimitResumed(settings: Readonly<ResumeSettings>, providerId: string | undefined): boolean {
  if (!settings.usageLimit.isEnabled) {
    return false;
  }

  const isOwnEntry = providerId !== undefined && Object.prototype.hasOwnProperty.call(settings.providers, providerId);

  return !isOwnEntry || settings.providers[providerId]?.isUsageLimitEnabled !== false;
}

/**
 * Reads the settings file's text. Each value falls back to its default on its
 * own, so one mistyped value does not undo the others; a missing or unreadable
 * file gives the defaults.
 */
export function parseResumeSettings(fileText: string | undefined): ResumeSettings {
  let parsed: unknown;
  try {
    parsed = (fileText === undefined ? undefined : JSON.parse(fileText));
  } catch {
    parsed = undefined;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return DEFAULT_RESUME_SETTINGS;
  }

  const fields = parsed as Record<string, unknown>;

  return {
    isEnabled: (typeof fields.enabled === 'boolean' ? fields.enabled : DEFAULT_RESUME_SETTINGS.isEnabled),
    delaysSeconds: delaysOf(fields.delaysSeconds, DEFAULT_RESUME_SETTINGS.delaysSeconds),
    maxConsecutive: countWithin(fields.maxConsecutive, MAX_CONSECUTIVE_RANGE, DEFAULT_RESUME_SETTINGS.maxConsecutive),
    maxPerHour: countWithin(fields.maxPerHour, MAX_PER_HOUR_RANGE, DEFAULT_RESUME_SETTINGS.maxPerHour),
    usageLimit: usageLimitOf(fields.usageLimit),
    providers: providersOf(fields.providers),
  };
}
