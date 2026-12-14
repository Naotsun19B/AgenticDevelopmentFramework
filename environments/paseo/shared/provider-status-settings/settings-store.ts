// The user's choices for the provider status row, kept in the framework's user
// data area rather than in Paseo's own plugin settings, so they live with the
// user's other choices, survive a reinstall of the plugin, and can be edited from
// Plugin Settings while the provider-status plugin reads them. The file is the
// user's: keys this module does not know are kept as they are.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { DEFAULT_SETTINGS, type ProviderStatusSettings, type UpdatePreferences } from './settings';

/** The settings file within the user data area. */
const SETTINGS_RELATIVE_PATH = join('config', 'provider-status.json');

/** The framework's user data area: `ADF_HOME`, else `.adf` in the home folder. */
function adfHome(): string {
  const configured = process.env.ADF_HOME;
  return (configured !== undefined && configured !== '' ? configured : join(homedir(), '.adf'));
}

/** Where the settings file lives. */
export function settingsPath(): string {
  return join(adfHome(), SETTINGS_RELATIVE_PATH);
}

/** The file's whole content as an object; empty when it is missing or not a JSON object. */
function readDocument(): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(settingsPath(), 'utf8'));
    return (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {});
  } catch {
    return {};
  }
}

/** The user's choices; the defaults stand in for a missing file or a missing or mistyped key. */
export function readSettings(): ProviderStatusSettings {
  const document = readDocument();
  const showClaudeFableWeekly = document.showClaudeFableWeekly;
  const updates: Record<string, UpdatePreferences> = Object.create(null);
  if (typeof document.updates === 'object' && document.updates !== null && !Array.isArray(document.updates)) {
    for (const [provider, choice] of Object.entries(document.updates)) {
      if (typeof choice === 'object' && choice !== null && !Array.isArray(choice)) {
        updates[provider] = {
          shouldNotify: choice.shouldNotify === true,
          shouldAutoUpdate: choice.shouldAutoUpdate === true,
        };
      }
    }
  }

  return {
    updates,
    showCopilotInline: document.showCopilotInline === true,
    showClaudeFableWeekly: (
      typeof showClaudeFableWeekly === 'boolean' ?
      showClaudeFableWeekly :
      DEFAULT_SETTINGS.showClaudeFableWeekly
    ),
  };
}

/**
 * Writes the user's choices over the file's own keys, through a temporary file
 * renamed into place so a reader never sees half a file. Throws when the write fails.
 */
export function writeSettings(settings: Readonly<ProviderStatusSettings>): void {
  const path = settingsPath();
  const document = { ...readDocument(), ...settings };
  const temporaryPath = `${path}.${process.pid}.tmp`;

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(temporaryPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  renameSync(temporaryPath, path);
}
