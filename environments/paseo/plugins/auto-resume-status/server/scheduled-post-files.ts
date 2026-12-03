// The files the auto-resume pack keeps scheduled posts in across restarts: one
// `<agent id>.json` per agent under the framework's user data area. The pack's
// supervisor decides what goes in them; this module only reads, writes and
// tidies the files.

import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import type { StoredScheduledPosts } from './vendored-modules/auto-resume/resume-supervisor';
import { parseScheduledPosts, SCHEDULED_POST_DIRECTORY } from './vendored-modules/auto-resume/scheduled-post';

/** The framework's user data area. */
const USER_DATA_DIRECTORY = process.env.ADF_HOME || path.join(homedir(), '.adf');

/** Where one `<agent id>.json` is kept per agent with posts still to be sent. */
const SCHEDULED_DIRECTORY = path.join(USER_DATA_DIRECTORY, ...SCHEDULED_POST_DIRECTORY.split('/'));

/** The extension of a file of scheduled posts. */
const FILE_EXTENSION = '.json';

/** How long a file nobody wrote is kept, and how long past their time its posts are still worth sending. */
const MAXIMUM_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** An agent ID that is safe as a file name: letters, digits, `_`, `-` and `.`, not starting with `.`. */
const SAFE_AGENT_ID = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/;

/** Whether an agent ID may name a file. */
export function isSafeAgentId(agentId: string): boolean {
  return SAFE_AGENT_ID.test(agentId);
}

/** The agent's file, or throws when the ID may not name a file. */
function fileOf(agentId: string): string {
  if (!isSafeAgentId(agentId)) {
    throw new Error('the agent ID cannot name a file');
  }

  return path.join(SCHEDULED_DIRECTORY, `${agentId}${FILE_EXTENSION}`);
}

/** Writes an agent's file beside it and moves it over, so a reader never sees half of it. */
export async function writeScheduledPostFile(agentId: string, fileText: string): Promise<void> {
  const file = fileOf(agentId);
  await mkdir(SCHEDULED_DIRECTORY, { recursive: true });
  const staging = `${file}.${process.pid}.staging`;
  await writeFile(staging, fileText, 'utf8');
  await rename(staging, file);
}

/** Removes an agent's file; a file already gone is not an error. */
export async function removeScheduledPostFile(agentId: string): Promise<void> {
  await unlink(fileOf(agentId)).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
      throw error;
    }
  });
}

/** The agents whose file is in the folder, by the file's name. Names that are not safe IDs are skipped. */
async function storedAgentIds(): Promise<string[]> {
  const names = await readdir(SCHEDULED_DIRECTORY).catch(() => []);

  return names
    .filter((name) => name.endsWith(FILE_EXTENSION))
    .map((name) => name.slice(0, -FILE_EXTENSION.length))
    .filter(isSafeAgentId);
}

/** Every agent's file, for a restore. A file that cannot be read is left out. */
export async function readScheduledPostFiles(): Promise<StoredScheduledPosts[]> {
  const storedFiles: StoredScheduledPosts[] = [];
  for (const agentId of await storedAgentIds()) {
    const fileText = await readFile(fileOf(agentId), 'utf8').catch(() => undefined);
    if (fileText !== undefined) {
      storedFiles.push({ agent: agentId, fileText });
    }
  }

  return storedFiles;
}

/**
 * Removes the files nobody wrote for a long time. A file whose posts are still
 * to come, or came only lately, stays however old it is: writing it is what
 * scheduling does, so a post set far ahead leaves its file untouched until then.
 */
export async function pruneScheduledPostFiles(nowMs: number): Promise<void> {
  for (const agentId of await storedAgentIds()) {
    const file = fileOf(agentId);
    const modifiedMs = await stat(file).then((info) => info.mtimeMs, () => undefined);
    if (modifiedMs === undefined || nowMs - modifiedMs <= MAXIMUM_AGE_MS) {
      continue;
    }

    const records = await readFile(file, 'utf8').then(parseScheduledPosts, () => undefined);
    const isStillDue = (records ?? []).some((record) => Date.parse(record.due_at) > nowMs - MAXIMUM_AGE_MS);
    if (!isStillDue) {
      await unlink(file).catch(() => undefined);
    }
  }
}
