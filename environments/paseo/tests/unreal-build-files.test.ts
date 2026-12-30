// The unreal-tasks plugin reading a project's build files, as the deploy generates
// it: the records every display of a build must read the same way, and what this
// plugin adds on top (how long a dead build stays shown).
//
// The plugin is laid out in a scratch folder first, since what it takes from the
// unreal-toolbox pack is only copied in when it is generated. Run from the
// repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/unreal-build-files.test.ts

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  BUILD_STATUS_CASES,
  expectedPhaseOf,
  materializeCase,
  type MaterializedCase,
} from '../../../plugins/unreal-toolbox/tests/build-status-cases.js';

/** The repository root, three levels above this file's folder. */
const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** The tool that writes the plugins as the deploy generates them. */
const LAY_OUT_TOOL = path.join(REPOSITORY_ROOT, 'environments', 'paseo', 'tools', 'lay_out_plugins.py');

/** The command that starts Python: the one tests/run_all.py runs on, else `python`. */
const PYTHON = process.env.ADF_TEST_PYTHON || 'python';

/** What readProjectBuild returns, as far as these tests look at it. */
type ProjectBuildRead = { kind: 'none' } | { kind: 'unreadable' } | { kind: 'build'; build: { phase: string; elapsedMs: number } };

/** The generated build-files module. */
interface BuildFilesModule {
  /** Reads only the log of the expected run. */
  readLogTail: (projectRoot: string, startedAt: string) => Promise<string[]>;

  /** Reads the latest build of a project, as of `nowMs`. */
  readProjectBuild: (projectRoot: string, nowMs: number) => Promise<ProjectBuildRead>;

  /** How long a finished (or dead) build stays on screen after its record last changed. */
  KEEP_RESULT_MS: number;
}

// The scratch folder holding the generated plugins and the projects written for the cases.
let scratchRoot = '';

// The generated plugin's build-files module.
let buildFiles: BuildFilesModule;

// The PID of a process that has exited, for a record whose writer is gone.
let deadPid = 0;

/** Writes a case's files into a new project folder and returns its root. */
function writeProject(name: string, files: MaterializedCase): string {
  const projectRoot = path.join(scratchRoot, 'projects', name);
  const resultDirectory = path.join(projectRoot, 'Saved', 'UnrealToolbox');
  mkdirSync(resultDirectory, { recursive: true });

  const writeWithTime = (fileName: string, text: string, modifiedMs: number): void => {
    const filePath = path.join(resultDirectory, fileName);
    writeFileSync(filePath, text);
    utimesSync(filePath, modifiedMs / 1000, modifiedMs / 1000);
  };

  writeWithTime('last-build.json', files.resultText, files.resultModifiedMs);
  if (files.progressText !== undefined) {
    writeWithTime('build-progress.json', files.progressText, files.resultModifiedMs);
  }

  if (files.logText !== undefined && files.logModifiedMs !== undefined) {
    writeWithTime('last-build.log', files.logText, files.logModifiedMs);
  }

  return projectRoot;
}

before(async () => {
  scratchRoot = mkdtempSync(path.join(tmpdir(), 'adf-paseo-unreal-tasks-'));
  const pluginsRoot = path.join(scratchRoot, 'plugins');
  execFileSync(PYTHON, [LAY_OUT_TOOL, pluginsRoot], { stdio: 'inherit' });

  const modulePath = path.join(pluginsRoot, 'unreal-tasks', 'server', 'build-files.ts');
  buildFiles = await import(pathToFileURL(modulePath).href) as BuildFilesModule;

  const exited = spawnSync(process.execPath, ['-e', '']);
  deadPid = exited.pid ?? 0;
});

after(() => {
  rmSync(scratchRoot, { recursive: true, force: true });
});

describe('the records every display reads the same way', () => {
  for (const [index, testCase] of BUILD_STATUS_CASES.entries()) {
    test(testCase.name, async () => {
      const nowMs = Date.now();
      const files = materializeCase(testCase, nowMs, { alive: process.pid, dead: deadPid });
      const read = await buildFiles.readProjectBuild(writeProject(`case-${index}`, files), nowMs);

      assert.equal(read.kind, 'build');
      assert.equal(read.kind === 'build' ? read.build.phase : read.kind, expectedPhaseOf(testCase, true));
    });
  }
});

test('a tab cannot read the next native build through the shared log file', async () => {
  const nowMs = Date.now();
  const startedAt = new Date(nowMs).toISOString();
  const projectRoot = writeProject('log-rollover', {
    resultText: JSON.stringify({ state: 'running', started_at: startedAt, pid: process.pid }),
    resultModifiedMs: nowMs,
    progressText: undefined,
    logText: 'current run\n',
    logModifiedMs: nowMs,
    isWriterAlive: true,
  });

  assert.deepEqual(await buildFiles.readLogTail(projectRoot, startedAt), ['current run']);
  await assert.rejects(buildFiles.readLogTail(projectRoot, new Date(nowMs - 1000).toISOString()), /no longer available/);
});

describe('a dead build on this plugin', () => {
  test('stays shown for an hour after its record last changed, its time stopped there', async () => {
    const nowMs = Date.now();
    const startedAt = new Date(nowMs - 30 * 60_000).toISOString();
    const record = JSON.stringify({ state: 'running', started_at: startedAt, pid: deadPid });
    const changedMs = nowMs - 20 * 60_000;
    const projectRoot = writeProject('dead-recent', {
      resultText: record,
      resultModifiedMs: changedMs,
      progressText: undefined,
      logText: undefined,
      logModifiedMs: undefined,
      isWriterAlive: false,
    });

    const read = await buildFiles.readProjectBuild(projectRoot, nowMs);
    assert.equal(read.kind === 'build' ? read.build.phase : read.kind, 'interrupted');
    assert.equal(read.kind === 'build' ? read.build.elapsedMs : -1, 10 * 60_000);

    const later = await buildFiles.readProjectBuild(projectRoot, changedMs + buildFiles.KEEP_RESULT_MS + 1000);
    assert.equal(later.kind, 'none');
  });
});
