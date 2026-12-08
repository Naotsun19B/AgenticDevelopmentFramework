// Reads and writes `config/folders.json` in the framework's user data area, on the daemon. The
// settings live there rather than in Paseo's own plugin settings so they sit with the person's
// other choices, survive a reinstall of the plugin, and can be edited from Plugin Settings while
// multi-root reads them. The file is the person's: keys this module does not know are kept as
// they are when it rewrites the settings.

import { mkdirSync, readFileSync, renameSync, unwatchFile, watchFile, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { type FoldersSettings, foldersSettingsOf, foldersSettingsProblem } from './settings';

/** The settings file within the user data area. */
const SETTINGS_RELATIVE_PATH = join('config', 'folders.json');

/** How often `watchFoldersSettings` checks the file for a change made in Plugin Settings or by hand. */
const SETTINGS_CHECK_INTERVAL_MS = 2 * 1000;

/** The framework's user data area: `ADF_HOME`, else `.adf` in the home folder. */
function adfHome(): string {
  const configured = process.env.ADF_HOME;
  return (configured !== undefined && configured !== '' ? configured : join(homedir(), '.adf'));
}

/** Where the settings file lives. */
export function foldersSettingsPath(): string {
  return join(adfHome(), SETTINGS_RELATIVE_PATH);
}

/** The file's whole content as an object; empty when it is missing. Throws when it exists but is not a JSON object. */
function readDocument(): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(foldersSettingsPath(), 'utf8');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }

    throw error;
  }

  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${foldersSettingsPath()} is not a JSON object.`);
  }

  return parsed as Record<string, unknown>;
}

/**
 * The person's settings; the defaults stand in for a missing file or a missing or invalid value.
 * Throws when the file exists but cannot be read as a JSON object.
 */
export function readFoldersSettings(): FoldersSettings {
  return foldersSettingsOf(readDocument());
}

/**
 * Calls `listener` whenever the file changes, appears or goes away, until the returned function is
 * called. The file's state is polled rather than watched for events: a write renames a new file
 * into place, which ends an event watch on the old one, and the file may not exist yet.
 */
export function watchFoldersSettings(listener: () => void): () => void {
  const path = foldersSettingsPath();
  const onChange = (): void => listener();
  watchFile(path, { interval: SETTINGS_CHECK_INTERVAL_MS, persistent: false }, onChange);
  return () => unwatchFile(path, onChange);
}

/**
 * Writes the settings over the file's own keys, keeping its other keys, through a temporary file
 * renamed into place so a reader never sees half a file. Returns the settings as saved. Throws when
 * the settings are invalid, when the existing file is not JSON (it is not overwritten), or when the
 * write fails.
 */
export function writeFoldersSettings(settings: Readonly<FoldersSettings>): FoldersSettings {
  const problem = foldersSettingsProblem(settings);
  if (problem !== null) {
    throw new Error(problem);
  }

  const path = foldersSettingsPath();
  const document = { ...readDocument(), markSize: settings.markSize, markOverhang: settings.markOverhang };
  const temporaryPath = `${path}.${process.pid}.tmp`;

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(temporaryPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  renameSync(temporaryPath, path);
  return foldersSettingsOf(document);
}
