// The pure half of the engine-window check: reading a notice out of a message
// and deciding whether the record it names is one of coord.py's.

import { describe, expect, test } from 'claude-code/testing';

import {
  isCoordinationRecordPath,
  normalizeStateRoot,
  parsePeerMessage,
  parseWindowNotice,
  type WindowNotice,
} from '../hooks/helpers/window-notice';

/** Where coord.py keeps every record in these tests. */
const STATE_ROOT = 'C:/Users/someone/.adf/state/session-coordination';

const openNotice = (recordPath: string): WindowNotice => ({ kind: 'open', engine: '5.7', recordPath });

const finishedNotice = (recordPath: string): WindowNotice => ({ kind: 'finished', engine: '5.7', recordPath });

describe('state root', () => {
  test('is normalised to forward slashes without a trailing one', () => {
    expect(normalizeStateRoot('C:\\Users\\someone\\state\\\r\n')).toBe('C:/Users/someone/state');
    expect(normalizeStateRoot('/home/someone/state/\n')).toBe('/home/someone/state');
  });
});

describe('record paths', () => {
  test('a window record below the state root counts', () => {
    expect(isCoordinationRecordPath(openNotice(`${STATE_ROOT}/0123abcd/windows/5.7.json`), STATE_ROOT)).toBe(true);
  });

  test('a drive path matches whatever its case', () => {
    const record = `${STATE_ROOT.toUpperCase()}/0123abcd/windows/5.7.json`;
    expect(isCoordinationRecordPath(openNotice(record), STATE_ROOT)).toBe(true);
  });

  test('a path without a drive letter is compared as it is spelled', () => {
    expect(isCoordinationRecordPath(openNotice('/home/someone/State/k/windows/5.7.json'), '/home/someone/state')).toBe(false);
    expect(isCoordinationRecordPath(openNotice('/home/someone/state/k/windows/5.7.json'), '/home/someone/state')).toBe(true);
  });

  test('a record elsewhere, or reached by climbing out, does not count', () => {
    expect(isCoordinationRecordPath(openNotice('C:/Users/someone/Documents/windows/5.7.json'), STATE_ROOT)).toBe(false);
    expect(isCoordinationRecordPath(openNotice(`${STATE_ROOT}/../elsewhere/windows/5.7.json`), STATE_ROOT)).toBe(false);
    expect(isCoordinationRecordPath(openNotice(`${STATE_ROOT}-other/k/windows/5.7.json`), STATE_ROOT)).toBe(false);
  });

  test('nothing counts while the state root is unknown', () => {
    expect(isCoordinationRecordPath(openNotice('/windows/5.7.json'), '')).toBe(false);
  });

  test('a result record sits one level below its engine folder', () => {
    const results = `${STATE_ROOT}/0123abcd/window-results/5.7`;
    expect(isCoordinationRecordPath(finishedNotice(`${results}/alice.json`), STATE_ROOT)).toBe(true);
    expect(isCoordinationRecordPath(finishedNotice(`${results}/deeper/alice.json`), STATE_ROOT)).toBe(false);
    expect(isCoordinationRecordPath(finishedNotice(`${STATE_ROOT}/0123abcd/windows/5.7.json`), STATE_ROOT)).toBe(false);
  });
});

describe('notices', () => {
  test('the wrapper gives the sender and the body gives the notice', () => {
    const message = parsePeerMessage([
      '<cross-session-message from="uds:/tmp/x.sock" from-session="local_driver" from-name="drv" from-mode="auto">',
      '[session-coordination] engine window 5.7 open until 2026-10-16T12:00:00+00:00',
      'Window record: C:\\state\\k\\windows\\5.7.json',
      '</cross-session-message>',
    ].join('\n'));
    expect(message.fromSession).toBe('local_driver');
    expect(message.fromName).toBe('drv');
    expect(parseWindowNotice(message.body)).toEqual(openNotice('C:/state/k/windows/5.7.json'));
  });

  test('a message that only resembles a notice is not one', () => {
    expect(parseWindowNotice('[session-coordination] engine window 5.7 open until noon')).toBe(undefined);
    expect(parseWindowNotice('Window record: C:/state/k/windows/5.7.json')).toBe(undefined);
  });
});
