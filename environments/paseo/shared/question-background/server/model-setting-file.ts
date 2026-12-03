// The model setting of the explanation and follow-up questions, on disk. Where
// the file is, what it holds and how a choice is written into it belong to the
// question-assist pack (its model-setting module, vendored beside this folder);
// this file only carries the text to and from disk. Both are read again on
// every call, so a choice made anywhere applies without a reload.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';

import {
  modelSettingPath,
  readModelSetting,
  withModelSetting,
  type ModelSetting,
} from '../question-assist/model-setting';

/** The setting with the file it was read from. */
export interface StoredModelSetting extends ModelSetting {
  /** The setting file's absolute path, whether or not it exists. */
  file: string;
}

/** The setting file's absolute path. */
export function modelSettingFile(): string {
  // The home folder is always known on the daemon, so the pack's rule always yields a path.
  return modelSettingPath(process.env.ADF_HOME, homedir()) ?? '';
}

/** The file's text, or undefined when it does not exist. Throws when it exists and cannot be read. */
function readFileText(file: string): string | undefined {
  return (existsSync(file) ? readFileSync(file, 'utf8') : undefined);
}

/** The current setting; a file that cannot be read gives the default with the reason. */
export function readStoredModelSetting(): StoredModelSetting {
  const file = modelSettingFile();
  try {
    return { ...readModelSetting(readFileText(file)), file };
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error));
    return { ...readModelSetting(undefined), problem: `The file could not be read: ${reason}`, file };
  }
}

/** The model the next explanation or follow-up question goes to. */
export function configuredModel(): string {
  return readStoredModelSetting().model;
}

/**
 * Chooses `model`, keeping the file's other keys, through a temporary file
 * renamed into place so a reader never sees half a file. Throws when the name
 * is not usable, when the file holds something other than a JSON object, or
 * when the write fails; the file is then left as it was.
 */
export function writeStoredModelSetting(model: string): StoredModelSetting {
  const file = modelSettingFile();
  const text = withModelSetting(readFileText(file), model);
  const temporaryFile = `${file}.${process.pid}.tmp`;

  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(temporaryFile, text, 'utf8');
    renameSync(temporaryFile, file);
  } catch (error) {
    rmSync(temporaryFile, { force: true });
    throw error;
  }

  return readStoredModelSetting();
}
