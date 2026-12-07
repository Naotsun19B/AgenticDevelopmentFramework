// The person's choices for the command-buttons plugin, shared by the plugin,
// whose daemon reads them and sends them to its pills, and Plugin Settings, which
// edits them. They live in `config/command-buttons.json` in the framework's user
// data area; `store.ts` reads and writes that file on the daemon. This module only
// holds the limits and checks the document's shape, so the app can use it too.

/** The fewest seconds the clear pill waits for its second press. */
export const MIN_CLEAR_CONFIRM_SECONDS = 1;

/** The most seconds the clear pill waits for its second press. */
export const MAX_CLEAR_CONFIRM_SECONDS = 10;

/** The seconds the clear pill waits for its second press until the person picks another. */
export const DEFAULT_CLEAR_CONFIRM_SECONDS = 3;

/** The choices made in Plugin Settings > Command Buttons. */
export interface CommandButtonsSettings {
  /** How many whole seconds the clear pill waits for its second press. */
  confirmSeconds: number;
}

/** The settings of a person who has chosen nothing. */
export const DEFAULT_COMMAND_BUTTONS_SETTINGS: Readonly<CommandButtonsSettings> = {
  confirmSeconds: DEFAULT_CLEAR_CONFIRM_SECONDS,
};

/** Why `value` cannot be the clear pill's wait, or null when it can. */
export function confirmSecondsProblem(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return 'The time to press again must be a whole number of seconds.';
  }

  if (value < MIN_CLEAR_CONFIRM_SECONDS || value > MAX_CLEAR_CONFIRM_SECONDS) {
    return `The time to press again must be between ${MIN_CLEAR_CONFIRM_SECONDS} and ${MAX_CLEAR_CONFIRM_SECONDS} seconds.`;
  }

  return null;
}

/** Why `settings` cannot be saved, or null when they can. */
export function commandButtonsSettingsProblem(settings: Readonly<CommandButtonsSettings>): string | null {
  return confirmSecondsProblem(settings.confirmSeconds);
}

/**
 * The settings a stored document holds. A missing or invalid value takes its
 * default, so one bad key does not fail the whole file.
 */
export function commandButtonsSettingsOf(document: unknown): CommandButtonsSettings {
  const isObject = (typeof document === 'object' && document !== null && !Array.isArray(document));
  const confirmSeconds = (isObject ? (document as Record<string, unknown>).confirmSeconds : undefined);
  return {
    confirmSeconds: (
      confirmSecondsProblem(confirmSeconds) === null ?
      confirmSeconds as number :
      DEFAULT_COMMAND_BUTTONS_SETTINGS.confirmSeconds
    ),
  };
}
