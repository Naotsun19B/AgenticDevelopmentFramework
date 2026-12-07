// Which program the Claude Code extensions start Python with: the command the
// deploy recorded in the user data area, or `python` when there is no usable
// record. The engine is stood in for by an object that answers only the calls
// the module makes.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./harnesses/claude/tests/support/resolve-ts.mjs --test harnesses/claude/tests/adf-runtime/python-command.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { EngineInterface } from 'claude-code';

import {
  DEFAULT_PYTHON_COMMAND,
  parsePythonCommand,
  readPythonCommand,
  resolveUserDataDirectory,
} from '../../core/adf-runtime/python-command.ts';

/** A home folder that belongs to nobody. */
const HOME = 'D:/Profiles/Someone';

/** What the stand-in engine saw and answered. */
interface FakeEngine {
  /** The stand-in, typed as the engine the module takes. */
  engine: EngineInterface;

  /** The paths read, in order. */
  readPaths: string[];
}

/** Builds an engine whose environment holds `variables` and whose disk holds `files`. */
function fakeEngine(
  variables: Readonly<Record<string, string>>,
  files: Readonly<Record<string, string>> = {},
): FakeEngine {
  const readPaths: string[] = [];
  const engine = {
    env: {
      get: async (name: string): Promise<string | undefined> => variables[name],
    },
    fs: {
      read: async (path: string): Promise<string> => {
        readPaths.push(path);
        const text = files[path];
        if (text === undefined) {
          throw new Error(`ENOENT: ${path}`);
        }

        return text;
      },
    },
  };

  return { engine: engine as unknown as EngineInterface, readPaths };
}

describe('resolveUserDataDirectory', () => {
  test('ADF_HOME wins, with forward slashes', async () => {
    const { engine } = fakeEngine({ ADF_HOME: 'E:\\Data\\adf', USERPROFILE: HOME });
    assert.equal(await resolveUserDataDirectory(engine), 'E:/Data/adf');
  });

  test('an empty ADF_HOME falls back to .adf below the home folder', async () => {
    const { engine } = fakeEngine({ ADF_HOME: '', USERPROFILE: 'D:\\Profiles\\Someone' });
    assert.equal(await resolveUserDataDirectory(engine), `${HOME}/.adf`);
  });

  test('HOME is used where USERPROFILE is unset', async () => {
    const { engine } = fakeEngine({ HOME: '/srv/someone' });
    assert.equal(await resolveUserDataDirectory(engine), '/srv/someone/.adf');
  });

  test('nothing is known without ADF_HOME or a home folder', async () => {
    const { engine } = fakeEngine({});
    assert.equal(await resolveUserDataDirectory(engine), undefined);
  });
});

describe('parsePythonCommand', () => {
  test('the recorded command is used, without surrounding blanks', () => {
    assert.equal(parsePythonCommand('{"python": " python3 "}'), 'python3');
  });

  test('a byte order mark before the record is ignored', () => {
    assert.equal(parsePythonCommand('\uFEFF{"python": "python3"}'), 'python3');
  });

  test('a record that cannot be used gives python', () => {
    const unusableRecords = ['', 'not json', '[]', 'null', '"python3"', '{}', '{"python": ""}', '{"python": 3}'];
    for (const recordText of unusableRecords) {
      assert.equal(parsePythonCommand(recordText), DEFAULT_PYTHON_COMMAND, recordText);
    }
  });
});

describe('readPythonCommand', () => {
  test('the record in the user data area is read on every call', async () => {
    const files: Record<string, string> = { [`${HOME}/.adf/dist/runtime.json`]: '{"python": "python3"}' };
    const { engine, readPaths } = fakeEngine({ USERPROFILE: HOME }, files);
    assert.equal(await readPythonCommand(engine), 'python3');

    // A redeploy that records another command is picked up by the next call.
    files[`${HOME}/.adf/dist/runtime.json`] = '{"python": "python"}';
    assert.equal(await readPythonCommand(engine), 'python');
    assert.deepEqual(readPaths, [`${HOME}/.adf/dist/runtime.json`, `${HOME}/.adf/dist/runtime.json`]);
  });

  test('a user data area the caller already knows is not looked up again', async () => {
    const files = { 'E:/Data/adf/dist/runtime.json': '{"python": "python3"}' };
    const { engine } = fakeEngine({}, files);
    assert.equal(await readPythonCommand(engine, 'E:/Data/adf'), 'python3');
  });

  test('a missing record gives python', async () => {
    const { engine } = fakeEngine({ USERPROFILE: HOME });
    assert.equal(await readPythonCommand(engine), DEFAULT_PYTHON_COMMAND);
  });

  test('no user data area gives python without reading anything', async () => {
    const { engine, readPaths } = fakeEngine({});
    assert.equal(await readPythonCommand(engine), DEFAULT_PYTHON_COMMAND);
    assert.deepEqual(readPaths, []);
  });
});
