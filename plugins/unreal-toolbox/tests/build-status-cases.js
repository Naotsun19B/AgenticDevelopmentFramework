// @ts-check
// The build records every display of a build must read the same way.
//
// Each display that copies core/build-status.js runs this table through its own
// reading path (its file reads, its process check, its clock) and asserts the
// phase: the pack's own test through viewBuild, the VS Code extension through
// its refresh pass, the Paseo plugin through readProjectBuild, and the Claude
// Code status band through its polling. All of them asserting one table is what
// keeps them in agreement.
//
// Times are minutes before "now", turned into files by materializeCase, since
// some displays read the real clock and the real files' modification times.

/**
 * Who wrote a running record: a live process, a process that has exited, or a record without a `pid`.
 *
 * @typedef {'alive' | 'dead' | 'none'} WriterKind
 */

/**
 * One record and what a display must make of it.
 *
 * @typedef {object} BuildStatusCase
 * @property {string} name What the case is about.
 * @property {(at: (minutesAgo: number) => string) => Record<string, unknown>} record
 *   last-build.json without its `pid`, with times from `at`.
 * @property {WriterKind} writer Who wrote the record.
 * @property {number} recordMinutesAgo When last-build.json last changed.
 * @property {{ done: number, total: number, action: string, minutesAgo: number }} [progress]
 *   The latest `[done/total] action` line, and when it was seen; none when UBT has printed none.
 * @property {number} [logMinutesAgo] When last-build.log last changed; none when there is no log.
 * @property {import('../core/build-status.js').BuildPhase} expected The phase a display that can probe a PID shows.
 * @property {import('../core/build-status.js').BuildPhase} [expectedWithoutProcessCheck]
 *   The phase a display that cannot probe a PID shows (the status band), when it differs.
 */

/**
 * The files and observations of one case at a given moment.
 *
 * @typedef {object} MaterializedCase
 * @property {string} resultText The content of last-build.json.
 * @property {number} resultModifiedMs When last-build.json last changed.
 * @property {string | undefined} progressText The content of build-progress.json, when there is one.
 * @property {string | undefined} logText The content of last-build.log, when there is one.
 * @property {number | undefined} logModifiedMs When last-build.log last changed, when there is one.
 * @property {boolean | undefined} isWriterAlive What a display that probes the PID finds.
 */

const MINUTE_MS = 60 * 1000;

/** @type {readonly BuildStatusCase[]} */
export const BUILD_STATUS_CASES = [
  {
    name: 'a build printing progress is running',
    record: (at) => ({ state: 'running', started_at: at(4) }),
    writer: 'alive',
    recordMinutesAgo: 4,
    progress: { done: 612, total: 1180, action: 'Compile [x64] Foo.cpp', minutesAgo: 0.5 },
    logMinutesAgo: 0.5,
    expected: 'running',
  },
  {
    name: 'a build still writing output before its first progress line is running',
    record: (at) => ({ state: 'running', started_at: at(3) }),
    writer: 'alive',
    recordMinutesAgo: 3,
    logMinutesAgo: 1,
    expected: 'running',
  },
  {
    // Another build holding UnrealBuildTool's mutex looks exactly like this: the
    // record says running, the process is alive, and no progress line ever comes.
    name: 'a build silent before its first progress line is stalled',
    record: (at) => ({ state: 'running', started_at: at(15) }),
    writer: 'alive',
    recordMinutesAgo: 15,
    logMinutesAgo: 14,
    expected: 'stalled',
  },
  {
    name: 'a build that has written no log at all is stalled once the window passes',
    record: (at) => ({ state: 'running', started_at: at(12) }),
    writer: 'alive',
    recordMinutesAgo: 12,
    expected: 'stalled',
  },
  {
    name: 'a build whose progress and output stopped is stalled',
    record: (at) => ({ state: 'running', started_at: at(20) }),
    writer: 'alive',
    recordMinutesAgo: 20,
    progress: { done: 10, total: 519, action: 'Compile [x64] Slow.cpp', minutesAgo: 12 },
    logMinutesAgo: 12,
    expected: 'stalled',
  },
  {
    name: 'output after the last progress line keeps a build running',
    record: (at) => ({ state: 'running', started_at: at(20) }),
    writer: 'alive',
    recordMinutesAgo: 20,
    progress: { done: 518, total: 519, action: 'Link [x64] UnrealEditor-Foo.dll', minutesAgo: 12 },
    logMinutesAgo: 1,
    expected: 'running',
  },
  {
    name: 'progress left from an earlier run does not count',
    record: (at) => ({ state: 'running', started_at: at(3) }),
    writer: 'alive',
    recordMinutesAgo: 3,
    progress: { done: 99, total: 100, action: 'Link', minutesAgo: 30 },
    logMinutesAgo: 1,
    expected: 'running',
  },
  {
    name: 'a running record whose process is gone is interrupted',
    record: (at) => ({ state: 'running', started_at: at(5) }),
    writer: 'dead',
    recordMinutesAgo: 5,
    logMinutesAgo: 4,
    expected: 'interrupted',
    expectedWithoutProcessCheck: 'running',
  },
  {
    // Only a record from an older build.py lacks a pid; it gives no reason to doubt the build.
    name: 'a record without a pid is judged by time alone: running',
    record: (at) => ({ state: 'running', started_at: at(5) }),
    writer: 'none',
    recordMinutesAgo: 5,
    logMinutesAgo: 1,
    expected: 'running',
  },
  {
    name: 'a record without a pid is judged by time alone: stalled',
    record: (at) => ({ state: 'running', started_at: at(20) }),
    writer: 'none',
    recordMinutesAgo: 20,
    logMinutesAgo: 15,
    expected: 'stalled',
  },
  {
    // A live PID this old may have been handed to another process since the build died.
    name: 'a build older than build.py ever runs is abandoned',
    record: (at) => ({ state: 'running', started_at: at(241), notify: true }),
    writer: 'alive',
    recordMinutesAgo: 30,
    logMinutesAgo: 1,
    expected: 'abandoned',
  },
  {
    name: 'a build that succeeded',
    record: (at) => ({
      state: 'completed',
      started_at: at(5),
      finished_at: at(1),
      succeeded: true,
      duration_seconds: 240,
    }),
    writer: 'alive',
    recordMinutesAgo: 1,
    expected: 'succeeded',
  },
  {
    name: 'a build that failed to compile',
    record: (at) => ({
      state: 'completed',
      started_at: at(5),
      finished_at: at(1),
      succeeded: false,
      error_count: 3,
      failure_stage: 'compile',
      errors: ['A.cpp(1): error C2065'],
    }),
    writer: 'dead',
    recordMinutesAgo: 1,
    expected: 'failed',
  },
  {
    name: 'a build whose post-build hook failed',
    record: (at) => ({
      state: 'completed',
      started_at: at(5),
      finished_at: at(1),
      succeeded: false,
      failure_stage: 'post_build_hook',
    }),
    writer: 'dead',
    recordMinutesAgo: 1,
    expected: 'failed',
  },
  {
    // A stopped build also reports succeeded: false, but it is not a failure of the code.
    name: 'a build stopped on purpose is cancelled',
    record: (at) => ({
      state: 'completed',
      started_at: at(5),
      finished_at: at(1),
      succeeded: false,
      exit_code: null,
      error_count: 0,
      failure_stage: 'cancelled',
      cancelled: true,
    }),
    writer: 'dead',
    recordMinutesAgo: 1,
    expected: 'cancelled',
  },
  {
    name: 'a build waiting for the engine with a moving heartbeat is waiting',
    record: (at) => ({
      state: 'running',
      started_at: at(30),
      engine_wait: { since: at(30), updated_at: at(0.3), heartbeat_seconds: 20, holder_purpose: 'UnrealBuildTool (UE_5.8)' },
    }),
    writer: 'alive',
    recordMinutesAgo: 0.3,
    // The log is the previous build's and never grows during the wait.
    logMinutesAgo: 120,
    expected: 'waiting',
  },
  {
    name: 'a wait whose heartbeat stopped is stalled',
    record: (at) => ({
      state: 'running',
      started_at: at(30),
      engine_wait: { since: at(30), updated_at: at(5), heartbeat_seconds: 20 },
    }),
    writer: 'alive',
    recordMinutesAgo: 5,
    logMinutesAgo: 120,
    expected: 'stalled',
  },
  {
    name: 'a wait whose process is gone is interrupted',
    record: (at) => ({
      state: 'running',
      started_at: at(30),
      engine_wait: { since: at(30), updated_at: at(0.3), heartbeat_seconds: 20 },
    }),
    writer: 'dead',
    recordMinutesAgo: 0.3,
    expected: 'interrupted',
    expectedWithoutProcessCheck: 'waiting',
  },
  {
    name: 'a wait whose heartbeat stopped long after build.py would have ended is abandoned',
    record: (at) => ({
      state: 'running',
      started_at: at(300),
      engine_wait: { since: at(300), updated_at: at(5), heartbeat_seconds: 20 },
    }),
    writer: 'alive',
    recordMinutesAgo: 5,
    expected: 'abandoned',
  },
  {
    // Over three hours after build.py began, but only two minutes into compiling.
    name: 'after a long wait, age counts from when compiling started',
    record: (at) => ({ state: 'running', started_at: at(200), build_started_at: at(2), engine_wait_seconds: 11880 }),
    writer: 'alive',
    recordMinutesAgo: 2,
    logMinutesAgo: 1,
    expected: 'running',
  },
  {
    name: 'after a wait, silence counts from when compiling started, not from the old log',
    record: (at) => ({ state: 'running', started_at: at(60), build_started_at: at(15), engine_wait_seconds: 2700 }),
    writer: 'alive',
    recordMinutesAgo: 15,
    logMinutesAgo: 40,
    expected: 'stalled',
  },
];

/**
 * Turns a case into files and observations at `nowMs`.
 *
 * @param {BuildStatusCase} testCase
 * @param {number} nowMs
 * @param {{ alive: number, dead: number }} pids The PID of a live process and of one that has exited.
 * @returns {MaterializedCase}
 */
export function materializeCase(testCase, nowMs, pids) {
  /** @param {number} minutesAgo */
  const at = (minutesAgo) => new Date(nowMs - minutesAgo * MINUTE_MS).toISOString();
  /** @param {number} minutesAgo */
  const msAgo = (minutesAgo) => nowMs - minutesAgo * MINUTE_MS;

  /** @type {Record<string, unknown>} */
  const record = { schema: 1, ...testCase.record(at) };
  if (testCase.writer !== 'none') {
    record.pid = (testCase.writer === 'alive' ? pids.alive : pids.dead);
  }

  const progress = testCase.progress;
  const progressLine = (progress === undefined ? '' : `[${progress.done}/${progress.total}] ${progress.action}\n`);
  const hasLog = (testCase.logMinutesAgo !== undefined);

  return {
    resultText: JSON.stringify(record),
    resultModifiedMs: msAgo(testCase.recordMinutesAgo),
    progressText: (
      progress === undefined ?
      undefined :
      JSON.stringify({ done: progress.done, total: progress.total, action: progress.action, updated_at: at(progress.minutesAgo) })
    ),
    logText: (hasLog ? `Using bundled DotNet SDK\n${progressLine}` : undefined),
    logModifiedMs: (hasLog ? msAgo(/** @type {number} */ (testCase.logMinutesAgo)) : undefined),
    isWriterAlive: (testCase.writer === 'none' ? undefined : testCase.writer === 'alive'),
  };
}

/**
 * The phase a display shows for a case, by whether it can probe a PID.
 *
 * @param {BuildStatusCase} testCase
 * @param {boolean} canProbeProcess
 * @returns {import('../core/build-status.js').BuildPhase}
 */
export function expectedPhaseOf(testCase, canProbeProcess) {
  return (canProbeProcess ? testCase.expected : (testCase.expectedWithoutProcessCheck ?? testCase.expected));
}
