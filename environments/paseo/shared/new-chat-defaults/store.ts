// Reads and writes `config/new-chat-defaults.json` in the framework's user data area, on the
// daemon. The file is read each time a chat starts, so a change made in Plugin Settings or by hand
// applies to the next chat without a watch. The file is the person's: keys this module does not
// know are kept as they are when it rewrites a provider's choice.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { baseProviderId } from '../provider-aliases/providers';
import { type NewChatDefault, builtInNewChatDefaultOf, newChatDefaultOf } from './settings';

/** The settings file within the user data area. */
const SETTINGS_RELATIVE_PATH = join('config', 'new-chat-defaults.json');

/** The framework's user data area: `ADF_HOME`, else `.adf` in the home folder. */
function adfHome(): string {
  const configured = process.env.ADF_HOME;
  return (configured !== undefined && configured !== '' ? configured : join(homedir(), '.adf'));
}

/** Where the settings file lives. */
export function newChatDefaultsPath(): string {
  return join(adfHome(), SETTINGS_RELATIVE_PATH);
}

/** Whether `value` is a JSON object. */
function isJsonObject(value: unknown): value is Record<string, unknown> {
  return (typeof value === 'object' && value !== null && !Array.isArray(value));
}

/** The file's whole content as an object; empty when it is missing. Throws when it exists but is not a JSON object. */
function readDocument(): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(newChatDefaultsPath(), 'utf8');
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }

    throw error;
  }

  const parsed: unknown = JSON.parse(text);
  if (!isJsonObject(parsed)) {
    throw new Error(`${newChatDefaultsPath()} is not a JSON object.`);
  }

  return parsed;
}

/**
 * What a new chat of each of `providers` starts with, keyed by provider. Throws when the file
 * exists but cannot be read as a JSON object.
 */
export function readNewChatDefaults(providers: readonly string[]): Record<string, NewChatDefault> {
  const document = readDocument();
  return Object.fromEntries(providers.map((provider) => [provider, newChatDefaultOf(document, provider)]));
}

/**
 * What a chat of `provider` that is about to start takes. A file that cannot be read is logged and
 * gives the built-in choice, so the chat still starts.
 */
export function newChatDefaultForStart(provider: string): NewChatDefault {
  try {
    return newChatDefaultOf(readDocument(), provider);
  } catch (error: unknown) {
    console.error('[new-chat-defaults] reading the settings failed:', error);
    return builtInNewChatDefaultOf(provider);
  }
}

/**
 * Writes one provider's choice, keeping the other providers and the file's other keys, through a
 * temporary file renamed into place so a reader never sees half a file. Throws when the existing
 * file is not a JSON object (it is not overwritten) or when the write fails.
 */
export function writeNewChatDefault(provider: string, choice: Readonly<NewChatDefault>): void {
  const path = newChatDefaultsPath();
  const document = readDocument();
  const providers = (isJsonObject(document.providers) ? document.providers : {});
  const native = baseProviderId(provider);
  const stored = (Object.hasOwn(providers, native) ? providers[native] : undefined);
  const updated = {
    ...document,
    providers: {
      ...providers,
      [native]: {
        ...(isJsonObject(stored) ? stored : {}),
        modeId: choice.modeId,
        thinkingOptionId: choice.thinkingOptionId,
      },
    },
  };
  const temporaryPath = `${path}.${process.pid}.tmp`;

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(temporaryPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
  renameSync(temporaryPath, path);
}
