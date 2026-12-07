// The Python command the Paseo plugins start pack scripts with: the one the deploy
// recorded in <user data area>/dist/runtime.json, else `python`. Run from the
// repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/python-command.test.ts

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';

import {
  DEFAULT_PYTHON_COMMAND,
  pythonCommand,
  runtimeRecordPath,
} from '../shared/python-command/python-command';

// The scratch folder that holds one user data area per test.
let scratchRoot = '';

// ADF_HOME as it was before the tests, restored after each one.
const originalAdfHome = process.env.ADF_HOME;

/** Makes a new, empty user data area and returns its folder. */
function newDataDirectory(name: string): string {
  const dataDirectory = path.join(scratchRoot, name);
  mkdirSync(dataDirectory, { recursive: true });
  return dataDirectory;
}

/** Writes the runtime record of a user data area with the given text. */
function writeRecord(dataDirectory: string, recordText: string): void {
  const recordPath = runtimeRecordPath(dataDirectory);
  mkdirSync(path.dirname(recordPath), { recursive: true });
  writeFileSync(recordPath, recordText, 'utf8');
}

describe('pythonCommand', () => {
  before(() => {
    scratchRoot = mkdtempSync(path.join(tmpdir(), 'adf-python-command-'));
  });

  afterEach(() => {
    if (originalAdfHome === undefined) {
      delete process.env.ADF_HOME;
    } else {
      process.env.ADF_HOME = originalAdfHome;
    }
  });

  after(() => {
    rmSync(scratchRoot, { recursive: true, force: true });
  });

  test('the record lies in dist/runtime.json of the user data area', () => {
    const dataDirectory = newDataDirectory('record-path');
    assert.equal(runtimeRecordPath(dataDirectory), path.join(dataDirectory, 'dist', 'runtime.json'));
  });

  test('a recorded command is used', () => {
    const dataDirectory = newDataDirectory('recorded');
    writeRecord(dataDirectory, '{"python": "python3"}');
    assert.equal(pythonCommand(dataDirectory), 'python3');
  });

  test('a recorded command with a byte order mark and surrounding spaces is used as the bare name', () => {
    const dataDirectory = newDataDirectory('recorded-with-bom');
    writeRecord(dataDirectory, '﻿{"python": " python3 "}');
    assert.equal(pythonCommand(dataDirectory), 'python3');
  });

  test('a missing record gives python', () => {
    const dataDirectory = newDataDirectory('missing');
    assert.equal(pythonCommand(dataDirectory), DEFAULT_PYTHON_COMMAND);
    assert.equal(DEFAULT_PYTHON_COMMAND, 'python');
  });

  for (const [label, recordText] of [
    ['text that is not JSON', '{"python": '],
    ['a JSON value that is not an object', '["python3"]'],
    ['null', 'null'],
    ['an object without the command', '{"node": "node"}'],
    ['a command that is not a string', '{"python": 3}'],
    ['an empty command', '{"python": ""}'],
    ['a command of spaces only', '{"python": "   "}'],
  ] as const) {
    test(`a record with ${label} gives python`, () => {
      const dataDirectory = newDataDirectory(`broken-${label.replace(/\W+/g, '-')}`);
      writeRecord(dataDirectory, recordText);
      assert.equal(pythonCommand(dataDirectory), DEFAULT_PYTHON_COMMAND);
    });
  }

  test('a record that is a folder gives python', () => {
    const dataDirectory = newDataDirectory('record-is-folder');
    mkdirSync(runtimeRecordPath(dataDirectory), { recursive: true });
    assert.equal(pythonCommand(dataDirectory), DEFAULT_PYTHON_COMMAND);
  });

  test('without a folder given, the record is read below ADF_HOME', () => {
    const dataDirectory = newDataDirectory('adf-home');
    writeRecord(dataDirectory, '{"python": "python3"}');
    process.env.ADF_HOME = dataDirectory;
    assert.equal(pythonCommand(), 'python3');
  });

  test('the record is read again on every call, so a redeploy is picked up', () => {
    const dataDirectory = newDataDirectory('redeployed');
    writeRecord(dataDirectory, '{"python": "python3"}');
    assert.equal(pythonCommand(dataDirectory), 'python3');

    writeRecord(dataDirectory, '{"python": "python"}');
    assert.equal(pythonCommand(dataDirectory), 'python');
  });
});
