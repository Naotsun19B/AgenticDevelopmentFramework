// Router settings, changed by /lr-mode, /lr-provider and /lr-guard. Pure: the
// hooks module does the reads and writes.
//
// They live in one file in the framework's user data area, not in $.store:
// $.store is keyed per host (the desktop app loads plugins inline, the CLI and
// VS Code from the marketplace), so a setting kept there would differ between
// sessions started from different places. $.store under CONFIG_KEY is read
// only once, to carry an older setting over when the file does not exist yet.

import { DEFAULT_PROVIDER_ID, resolveProvider } from './providers'
import {
  customizedGuardSettings,
  DEFAULT_GUARD_SETTINGS,
  GUARD_SETTINGS_KEY,
  type GuardSettings,
  parseGuardSettings,
} from './vendored-modules/lightweight-router/guard-settings';

export const MODES = ['off', 'shadow', 'advisory'] as const

export type Mode = (typeof MODES)[number]

export type RouterConfig = {
  mode: Mode
  provider: string
  // The turn-ending guard (the pack's core/turn-ending.ts), independent of the
  // routing mode. It replaces an earlier stop hook script; turn it off before
  // putting that script back into the settings, or both will block.
  guard: boolean

  /**
   * What a person tuned about the guard by editing the shared file: the time
   * limit, the confidence floors and where the local classifier is. No command
   * changes them; a command that rewrites the file keeps them.
   */
  guardOptions: GuardSettings;
}

export const CONFIG_KEY = 'config'

/** The shared settings file, relative to the framework's user data area. */
export const SHARED_CONFIG_FILE = 'config/lightweight-router.json';

/**
 * The settings as the shared file stores them. Of the guard's tunable values,
 * only those that differ from the defaults are written.
 */
export function serializeConfig(config: Readonly<RouterConfig>): string {
  const { guardOptions, ...commandSettings } = config;
  const customized = customizedGuardSettings(guardOptions);
  const stored = (
    customized === undefined ?
    commandSettings :
    { ...commandSettings, [GUARD_SETTINGS_KEY]: customized }
  );

  return `${JSON.stringify(stored, null, 2)}\n`;
}

/**
 * The settings in the shared file's text: defaults for a field that is
 * missing or invalid, and for text that is not JSON at all.
 */
export function parseConfigText(text: string): RouterConfig {
  try {
    return parseConfig(JSON.parse(text));
  } catch {
    return parseConfig(undefined);
  }
}

export const DEFAULT_CONFIG: RouterConfig = {
  mode: 'shadow',
  provider: DEFAULT_PROVIDER_ID,
  guard: true,
  guardOptions: DEFAULT_GUARD_SETTINGS,
};

export const isMode = (value: unknown): value is Mode =>
  typeof value === 'string' && (MODES as readonly string[]).includes(value)

export const parseConfig = (stored: unknown): RouterConfig => {
  if (typeof stored !== 'object' || stored === null) {
    return { ...DEFAULT_CONFIG }
  }
  const { mode, provider, guard, [GUARD_SETTINGS_KEY]: guardOptions } = stored as Record<string, unknown>

  return {
    mode: isMode(mode) ? mode : DEFAULT_CONFIG.mode,
    provider:
      typeof provider === 'string' && resolveProvider(provider) !== undefined ? provider : DEFAULT_CONFIG.provider,
    guard: typeof guard === 'boolean' ? guard : DEFAULT_CONFIG.guard,
    guardOptions: parseGuardSettings(guardOptions),
  }
}
