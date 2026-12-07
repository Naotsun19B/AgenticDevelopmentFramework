// session-coordination: lets a session answer an engine-window notice that
// another session sent it, and nothing more.
//
// A message from another session reaches the model as information, not as an
// instruction, so the bell alone would at best be read and set aside. This
// module recognises the two notices coord.py writes (a window opening, and the
// outcome of one), checks each against the record it names - the record must
// exist where coord.py keeps records and name the sender as the window's driver
// - and only then adds a note the model reads: the plugin authorizes following
// /session-coordination:join-window for this message, and no other action.
//
// Where coord.py keeps records is asked of coord.py itself, and only for a
// message that already reads like a notice, so an ordinary message from
// another session costs one pattern match and starts no process.
//
// Invariants: nothing is blocked or rewritten, the prompt is only given context,
// and every failure (no record, unreadable record, a sender that is not the
// driver, a coord.py that does not answer) leaves the message exactly as it came.

import type {
  EngineInterface,
  PromptSubmitInput,
  PromptSubmitResult,
  Register,
} from 'claude-code';

import {
  type DriverRecord,
  isCoordinationRecordPath,
  isFromDriver,
  normalizeStateRoot,
  noticeContext,
  parsePeerMessage,
  parseWindowNotice,
} from './helpers/window-notice';
import { readPythonCommand } from './vendored-modules/adf-runtime/python-command';

/** Prompt origins that carry a message another session sent with SendMessage. */
const PEER_ORIGINS: readonly string[] = ['peer', 'peer-send-message'];

/** How long coord.py may take to say where it keeps its records. */
const STATE_ROOT_TIMEOUT_MS = 10_000;

/** The directory coord.py keeps every record under, or an empty string when it does not say. */
async function stateRoot($: EngineInterface): Promise<string> {
  const script = `${$.plugin.root.replace(/\\/g, '/')}/scripts/coord.py`;
  const pythonCommand = await readPythonCommand($);
  const run = await $.process.run([pythonCommand, script, 'state-root'], { timeoutMs: STATE_ROOT_TIMEOUT_MS });

  return (run.exitCode === 0 ? normalizeStateRoot(run.stdout) : '');
}

/** The note for a message, or undefined when it is not a notice this plugin can vouch for. */
async function contextFor($: EngineInterface, text: string): Promise<string | undefined> {
  const message = parsePeerMessage(text);
  const notice = parseWindowNotice(message.body);
  if (notice === undefined || !isCoordinationRecordPath(notice, await stateRoot($))) {
    return undefined;
  }

  const record = JSON.parse(await $.fs.read(notice.recordPath)) as DriverRecord;
  if (!isFromDriver(notice, record, message)) {
    return undefined;
  }

  const hasDriverName = (typeof record.driver_name === 'string' && record.driver_name !== '');
  const driver = (hasDriverName ? String(record.driver_name) : 'the driver');

  return noticeContext(notice, driver);
}

/** The prompt.submit hook: adds the note under a checked engine-window notice. */
async function onPromptSubmit(
  $: EngineInterface,
  event: PromptSubmitInput,
  next: (input: PromptSubmitInput) => Promise<PromptSubmitResult>,
): Promise<PromptSubmitResult> {
  if (!PEER_ORIGINS.includes(event.origin.kind)) {
    return next(event);
  }

  let note: string | undefined;
  try {
    note = await contextFor($, event.text);
  } catch {
    // An unreadable or missing record vouches for nothing; the message goes on as it came.
  }

  if (note === undefined) {
    return next(event);
  }

  return next({ ...event, context: [...(event.context ?? []), note] });
}

export const register: Register = (on) => {
  on('prompt.submit', onPromptSubmit);
};
