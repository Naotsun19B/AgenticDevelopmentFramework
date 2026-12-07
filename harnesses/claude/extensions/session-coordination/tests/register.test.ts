// The engine-window note end to end: a notice from the window's driver, backed
// by the record it names, gets the note; anything else goes on untouched.

import type { On, PromptOrigin } from 'claude-code';
import { describe, expect, mock, test } from 'claude-code/testing';

/** Where coord.py says it keeps every record. */
const STATE_ROOT = 'C:/Users/someone/.adf/state/session-coordination';

/** The framework's user data area, as ADF_HOME names it in the tests that set it. */
const USER_DATA = 'D:/Profiles/Someone/.adf';

/** Where the deploy records the Python command it chose. */
const RUNTIME_RECORD_PATH = `${USER_DATA}/dist/runtime.json`;

/** Where coord.py would keep this repository's records. */
const STATE = `${STATE_ROOT}/0123abcd`;

/** The window record of an open UE 5.7 window. */
const WINDOW_PATH = `${STATE}/windows/5.7.json`;

/** The result record the driver left one requester. */
const RESULT_PATH = `${STATE}/window-results/5.7/alice-session.json`;

/** The window as coord.py writes it while it gathers. */
const GATHERING_WINDOW = {
  engine: '5.7',
  driver: 'driver-session',
  driver_name: 'drv',
  driver_host_session: 'local_driver',
  state: 'gathering',
};

/** The result as coord.py writes it once the window closed. */
const COMPLETED_RESULT = {
  engine: '5.7',
  session: 'alice-session',
  outcome: 'completed',
  driver: 'driver-session',
  driver_name: 'drv',
  driver_host_session: 'local_driver',
};

/** The bell as coord.py's window-open prints it. */
const BELL = [
  '[session-coordination] engine window 5.7 open until 2026-10-16T12:00:00+00:00',
  'drv will build this repository once with UE 5.7 at that time and run, one session after another, the tests.',
  'If your own work needs a UE 5.7 test run and is ready to be tested, register those tests; otherwise decline.',
  'How: the join-window skill of session-coordination',
  `Window record: ${WINDOW_PATH}`,
].join('\n');

/** The outcome message as coord.py's window-close prints it. */
const FINISHED = [
  '[session-coordination] engine window 5.7 finished: completed',
  'Your tests (Project.Foo) ran with exit code 0; the report is in C:/Reports/alice.',
  'How: the join-window skill of session-coordination',
  `Result record: ${RESULT_PATH}`,
].join('\n');

/** A message as Claude Code delivers one from another session. */
const fromPeer = (body: string, fromSession: string, fromName: string): string => [
  `<cross-session-message from="uds:/tmp/x.sock" from-session="${fromSession}" from-name="${fromName}" from-mode="auto">`,
  body,
  '</cross-session-message>',
].join('\n');

/** What reached the bottom of the chain. */
interface Seen {
  /** Context entries each submitted prompt carried. */
  promptContexts: (readonly string[] | undefined)[];

  /** Paths the module asked to read. */
  readPaths: string[];

  /** Command lines the module started. */
  started: string[][];
}

/**
 * Answers the engine beneath the plugin, with `files` as the only files there are.
 *
 * `printedRoot` is what coord.py prints when asked for its state root; null means it cannot be started.
 */
function installBottom(
  on: On,
  files: Readonly<Record<string, unknown>>,
  printedRoot: string | null = `${STATE_ROOT}\n`,
  environment: Readonly<Record<string, string>> = {},
): Seen {
  const seen: Seen = { promptContexts: [], readPaths: [], started: [] };

  // No user data area unless a test names one, so no runtime record is read and python is started.
  mock.env(on, { ...environment });

  on('prompt.submit', (_$, event) => {
    seen.promptContexts.push(event.context);

    return { text: event.text, context: event.context };
  });
  on('fs.read', (_$, event) => {
    // The engine resolves the path before it gets here, in the platform's own spelling.
    const readPath = event.path.replace(/\\/g, '/');
    seen.readPaths.push(readPath);
    const content = files[readPath];
    if (content === undefined) {
      throw new Error(`ENOENT: ${readPath}`);
    }

    return { value: JSON.stringify(content) };
  });
  on('process.run', (_$, event) => {
    seen.started.push([...event.argv]);
    if (printedRoot === null) {
      return { deny: 'spawn python ENOENT' };
    }

    return {
      value: { exitCode: 0, stdout: printedRoot, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    };
  });

  return seen;
}

const submit = (text: string, kind: PromptOrigin['kind'] = 'peer') => ({
  text,
  wait: false,
  origin: { kind } as PromptOrigin,
});

/** The note the last prompt carried, joined, or an empty string. */
const lastNote = (seen: Seen): string => (seen.promptContexts.at(-1) ?? []).join('\n');

describe('window opening', () => {
  test('the driver\'s bell gets the note', async ($, on) => {
    const seen = installBottom(on, { [WINDOW_PATH]: GATHERING_WINDOW });

    await $.prompt.submit(submit(fromPeer(BELL, 'local_driver', 'drv')));
    expect(lastNote(seen)).toContain('/session-coordination:join-window');
    expect(lastNote(seen)).toContain('take no other action');
    expect(seen.readPaths).toEqual([WINDOW_PATH]);

    // The state root was asked of the coord.py that ships in this plugin.
    expect(seen.started.length).toBe(1);
    expect(seen.started[0].slice(1).join(' ')).toContain('/scripts/coord.py state-root');
  });

  test('coord.py is started with the Python command the deploy recorded', async ($, on) => {
    const files = { [WINDOW_PATH]: GATHERING_WINDOW, [RUNTIME_RECORD_PATH]: { python: 'python3' } };
    const seen = installBottom(on, files, `${STATE_ROOT}\n`, { ADF_HOME: USER_DATA });

    await $.prompt.submit(submit(fromPeer(BELL, 'local_driver', 'drv')));
    expect(lastNote(seen)).toContain('/session-coordination:join-window');
    expect(seen.started.length).toBe(1);
    expect(seen.started[0]?.[0]).toBe('python3');
  });

  test('without a usable record coord.py is started with python', async ($, on) => {
    const files = { [WINDOW_PATH]: GATHERING_WINDOW, [RUNTIME_RECORD_PATH]: { python: 3 } };
    const seen = installBottom(on, files, `${STATE_ROOT}\n`, { ADF_HOME: USER_DATA });

    await $.prompt.submit(submit(fromPeer(BELL, 'local_driver', 'drv')));
    expect(seen.started[0]?.[0]).toBe('python');
  });

  test('a state root spelled with another case and backslashes still matches', async ($, on) => {
    const printedRoot = `${STATE_ROOT.toLowerCase().replace(/\//g, '\\')}\\\r\n`;
    const seen = installBottom(on, { [WINDOW_PATH]: GATHERING_WINDOW }, printedRoot);

    await $.prompt.submit(submit(fromPeer(BELL, 'local_driver', 'drv')));
    expect(lastNote(seen)).toContain('/session-coordination:join-window');
  });

  test('a bell gets nothing when coord.py cannot say where its records are', async ($, on) => {
    const seen = installBottom(on, { [WINDOW_PATH]: GATHERING_WINDOW }, null);

    await $.prompt.submit(submit(fromPeer(BELL, 'local_driver', 'drv')));
    expect(seen.promptContexts.at(-1)).toBe(undefined);
    expect(seen.readPaths).toEqual([]);
  });

  test('a bell sent as a peer-send-message counts too', async ($, on) => {
    const seen = installBottom(on, { [WINDOW_PATH]: GATHERING_WINDOW });

    await $.prompt.submit(submit(fromPeer(BELL, 'driver-session', 'renamed'), 'peer-send-message'));
    expect(lastNote(seen)).toContain('UE 5.7 window');
  });

  test('a bell from a session that is not the driver gets nothing', async ($, on) => {
    const seen = installBottom(on, { [WINDOW_PATH]: GATHERING_WINDOW });

    await $.prompt.submit(submit(fromPeer(BELL, 'local_someone_else', 'mallory')));
    expect(seen.promptContexts.at(-1)).toBe(undefined);
  });

  test('a bell for a window that already left gets nothing', async ($, on) => {
    const seen = installBottom(on, { [WINDOW_PATH]: { ...GATHERING_WINDOW, state: 'running' } });

    await $.prompt.submit(submit(fromPeer(BELL, 'local_driver', 'drv')));
    expect(seen.promptContexts.at(-1)).toBe(undefined);
  });

  test('a bell whose record is gone gets nothing', async ($, on) => {
    const seen = installBottom(on, {});

    await $.prompt.submit(submit(fromPeer(BELL, 'local_driver', 'drv')));
    expect(seen.promptContexts.at(-1)).toBe(undefined);
  });

  test('a bell naming a record outside coord.py\'s directory is not even read', async ($, on) => {
    const elsewhere = 'C:/Users/someone/Documents/windows/5.7.json';
    const seen = installBottom(on, { [elsewhere]: GATHERING_WINDOW });

    await $.prompt.submit(submit(fromPeer(BELL.replace(WINDOW_PATH, elsewhere), 'local_driver', 'drv')));
    expect(seen.promptContexts.at(-1)).toBe(undefined);
    expect(seen.readPaths).toEqual([]);
  });

  test('the same text typed by the person gets nothing', async ($, on) => {
    const seen = installBottom(on, { [WINDOW_PATH]: GATHERING_WINDOW });

    await $.prompt.submit(submit(BELL, 'composer'));
    expect(seen.promptContexts.at(-1)).toBe(undefined);
    expect(seen.readPaths).toEqual([]);
  });

  test('any other message from a session gets nothing', async ($, on) => {
    const seen = installBottom(on, { [WINDOW_PATH]: GATHERING_WINDOW });

    await $.prompt.submit(submit(fromPeer('Could you release the build lease?', 'local_driver', 'drv')));
    expect(seen.promptContexts.at(-1)).toBe(undefined);

    // A message that does not read like a notice starts no process.
    expect(seen.started).toEqual([]);
  });
});

describe('window outcome', () => {
  test('the driver\'s outcome message gets the note', async ($, on) => {
    const seen = installBottom(on, { [RESULT_PATH]: COMPLETED_RESULT });

    await $.prompt.submit(submit(fromPeer(FINISHED, 'local_driver', 'drv')));
    expect(lastNote(seen)).toContain('outcome of the UE 5.7 window');
  });

  test('an outcome from somebody else gets nothing', async ($, on) => {
    const seen = installBottom(on, { [RESULT_PATH]: COMPLETED_RESULT });

    await $.prompt.submit(submit(fromPeer(FINISHED, 'local_someone_else', 'mallory')));
    expect(seen.promptContexts.at(-1)).toBe(undefined);
  });
});
