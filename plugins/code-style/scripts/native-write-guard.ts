// code-style on write, as hooks for harnesses whose hooks are plain commands. The
// Claude Code extension does the same with an engine at hand; this script keeps
// what it must remember between calls in a small state file per session.
//
// Before a write: the first write of a file that a project's generated rules
// cover is refused once per rule file and session, naming the rule files to read.
// Codex cuts every hook message to about 10 KB, so a rule file it is asked to read
// loses its middle; there the rules come with the refusals instead, one part each.
// After a write: check_style.py runs on each checkable file written, and only the
// findings on lines the write produced are added to the agent's context.
//
// Invariants, as in the Claude Code extension:
// - a write is refused at most once per rule file and session (and again after a
//   compaction or a cleared conversation), and every failure here lets it through;
//   where the rules come in parts, once per part
// - only lines the write produced are reported, so unchanged code is never pushed
//   toward a rewrite; an overwrite is compared with the findings measured before it
// - a run that measured nothing is reported as such, never as clean
//
// The script answers three events, told apart by `hook_event_name`: before a
// write (PreToolUse), after it (PostToolUse) and the start of a session
// (SessionStart, which forgets the rules a compacted or cleared context had).

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { parsePatchFiles } from '../core/patch-files.ts';
import { ancestorDirectories, isCheckable, matchesAnyGlob, relativePath, toForwardSlashes } from '../core/path-globs.ts';
import { MANIFEST_RELATIVE_PATHS, parseManifestOutputs, parseRuleFile, type RuleFile } from '../core/rule-files.ts';
import { formatPartRefusal, formatRulePart, type RulePart, splitRuleFile } from '../core/rule-parts.ts';
import {
  formatFindings,
  formatRuleRequest,
  formatUnmeasured,
  interpretCheck,
  type LineRange,
  replacementLineRanges,
  type StyleFinding,
  withinRanges,
  withoutBaseline,
} from '../core/style-findings.ts';

/** The fields of the hook's input this script reads. */
interface WritePayload {
  /** The session the call belongs to. */
  session_id?: string;

  /** The subagent the call belongs to, for a harness that runs hooks inside subagents. */
  agent_id?: string;

  /** The harness's name for the event. */
  hook_event_name?: string;

  /** Why a session started, for a harness that tells. */
  source?: string;

  /** The agent's working directory, which relative paths in the call are resolved against. */
  cwd?: string;

  /** The harness's name of the writing tool. */
  tool_name?: string;

  /** The tool's identifier of this call, which links the call before the write to the call after it. */
  tool_use_id?: string;

  /** The writing tool's input. */
  tool_input?: Record<string, unknown>;
}

/** One file a write produces, and the lines of it the write produced. */
interface WrittenFile {
  /** The file, absolute, forward slashes. */
  filePath: string;

  /** The written text of each place the write changed; undefined when the write replaces the whole file. */
  changedBlocks: string[] | undefined;

  /** Whether the write replaces a file that may already exist, so old findings must be told apart. */
  isOverwrite: boolean;
}

/** A written file that a project's rules cover. */
interface CoveredFile extends WrittenFile {
  /** The project root holding the cache manifest, forward slashes. */
  root: string;

  /** The file relative to the root, for messages. */
  relative: string;

  /** The rule files whose globs cover the file. */
  rules: readonly RuleFile[];
}

/** What a session's state file holds. */
interface SessionState {
  /** Per loop (the main loop or a subagent), the `root|rule path` keys already requested. */
  coveredByLoop: Record<string, string[]>;

  /** Per loop, how many pieces of each `root|rule path` key were delivered, while some are still to come. */
  deliveredPiecesByLoop: Record<string, Record<string, number>>;

  /** Per pending write, the findings measured before an overwrite, by file. */
  baselines: Record<string, Record<string, StyleFinding[]>>;
}

/** Why a write is refused, and the rules that come with the refusal, if any. */
interface Refusal {
  /** The reason shown for the refused write. */
  reason: string;

  /** Rule text added to the agent's context along with the refusal. */
  context?: string;
}

/** The writing tool's settings, defaults filled in. */
interface WriteGuardSettings {
  /** Whether the first write of a covered file is refused until the rules are read. */
  shouldRequireRules: boolean;

  /** Whether check_style.py runs after each write of a checkable file. */
  shouldCheck: boolean;

  /** Most errors listed per file; the rest are counted. */
  maxFindings: number;
}

/** Key of the main loop in the per-loop records; subagents use their agent id. */
const MAIN_LOOP = 'main';

/** How long one check_style.py run may take before it counts as unmeasured. */
const CHECK_TIMEOUT_MS = 5000;

/** Above this size an overwrite is not measured before it, so one write never costs two slow runs. */
const BASELINE_MAX_BYTES = 150_000;

/** Where the per-session state lives, relative to the framework's user data area. */
const STATE_DIRECTORY = 'state/code-style/write-guard';

/** The pack's settings file, relative to the framework's user data area. */
const SETTINGS_FILE = 'config/code-style.json';

/** The key of the write guard's settings in that file. */
const SETTINGS_KEY = 'onWrite';

/** Session starts after which the context no longer holds the rules it read. */
const CONTEXT_RESET_SOURCES: readonly string[] = ['compact', 'clear'];

/**
 * Writing tools of harnesses that cut each hook message short but add a refusal's context
 * to the conversation whole: Codex's apply_patch. Their rules come in parts.
 */
const PART_DELIVERY_TOOLS: readonly string[] = ['apply_patch'];

/** The framework's user data area. */
function userDataRoot(): string {
  const launcher = process.env.ADF_LAUNCHER;
  return (launcher ? path.dirname(path.dirname(launcher)) : process.env.ADF_HOME ?? path.join(homedir(), '.adf'));
}

/** The write guard's settings; anything missing or of the wrong type takes its default. */
function readSettings(root: string): WriteGuardSettings {
  let stored: Record<string, unknown> = {};
  try {
    const document = JSON.parse(readFileSync(path.join(root, SETTINGS_FILE), 'utf8')) as Record<string, unknown>;
    const section = document[SETTINGS_KEY];
    stored = (typeof section === 'object' && section !== null ? section as Record<string, unknown> : {});
  } catch {
    // No settings file: the defaults apply.
  }

  return {
    shouldRequireRules: (typeof stored.requireRules === 'boolean' ? stored.requireRules : true),
    shouldCheck: (typeof stored.check === 'boolean' ? stored.check : true),
    maxFindings: (typeof stored.maxFindings === 'number' && stored.maxFindings > 0 ? stored.maxFindings : 20),
  };
}

/** The state file of a session. */
function statePath(root: string, sessionId: string): string {
  return path.join(root, STATE_DIRECTORY, `${sessionId}.json`);
}

/** The state of a session that has requested nothing yet. */
function emptyState(): SessionState {
  return { coveredByLoop: {}, deliveredPiecesByLoop: {}, baselines: {} };
}

/** A session's state, empty when there is none or it cannot be read. */
function readState(root: string, sessionId: string): SessionState {
  try {
    const parsed = JSON.parse(readFileSync(statePath(root, sessionId), 'utf8')) as Partial<SessionState>;
    return {
      coveredByLoop: parsed.coveredByLoop ?? {},
      deliveredPiecesByLoop: parsed.deliveredPiecesByLoop ?? {},
      baselines: parsed.baselines ?? {},
    };
  } catch {
    return emptyState();
  }
}

/** Write a session's state whole, so a reader never sees half of it. */
function writeState(root: string, sessionId: string, state: Readonly<SessionState>): void {
  const target = statePath(root, sessionId);
  mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(state), 'utf8');
  renameSync(temporary, target);
}

/** The first string field of a record that holds a patch, or undefined. */
function patchTextOf(toolInput: Readonly<Record<string, unknown>>): string | undefined {
  return Object.values(toolInput).find(
    (value): value is string => typeof value === 'string' && /^\s*\*\*\* Begin Patch/.test(value),
  );
}

/** A path from the call, absolute, forward slashes. */
function absolutePath(filePath: string, workingDirectory: string | undefined): string {
  return toForwardSlashes(path.resolve(workingDirectory ?? process.cwd(), filePath));
}

/** The files a write produces, read from the writing tool's input; empty for any other call. */
export function writtenFiles(toolInput: Readonly<Record<string, unknown>>, workingDirectory?: string): WrittenFile[] {
  const patchText = patchTextOf(toolInput);
  if (patchText !== undefined) {
    return parsePatchFiles(patchText)
      .filter((file) => file.kind !== 'delete')
      .map((file) => ({
        filePath: absolutePath(file.path, workingDirectory),
        changedBlocks: (file.kind === 'add' ? undefined : file.addedBlocks),
        isOverwrite: false,
      }));
  }

  const target = (typeof toolInput.Path === 'string' ? toolInput.Path : undefined);
  if (target === undefined) {
    return [];
  }

  if (typeof toolInput.Replacement === 'string') {
    return [{
      filePath: absolutePath(target, workingDirectory),
      changedBlocks: [toolInput.Replacement],
      isOverwrite: false,
    }];
  }

  if (typeof toolInput.Content === 'string') {
    return [{ filePath: absolutePath(target, workingDirectory), changedBlocks: undefined, isOverwrite: true }];
  }

  return [];
}

/** The nearest directory above a file that holds a cache manifest, with the manifest's path. */
function projectOf(filePath: string): { root: string; manifestPath: string } | undefined {
  for (const directory of ancestorDirectories(filePath)) {
    const prefix = (directory.endsWith('/') ? directory : `${directory}/`);
    for (const relativeManifestPath of MANIFEST_RELATIVE_PATHS) {
      if (existsSync(`${prefix}${relativeManifestPath}`)) {
        return { root: directory, manifestPath: `${prefix}${relativeManifestPath}` };
      }
    }
  }

  return undefined;
}

/** A written file with the rules that cover it, or undefined when no project rule does. */
function coveredFileOf(written: Readonly<WrittenFile>): CoveredFile | undefined {
  const project = projectOf(written.filePath);
  const relative = (project === undefined ? undefined : relativePath(project.root, written.filePath));
  if (project === undefined || relative === undefined) {
    return undefined;
  }

  const rules: RuleFile[] = [];
  for (const output of parseManifestOutputs(readFileSync(project.manifestPath, 'utf8'))) {
    try {
      const rule = parseRuleFile(output, readFileSync(`${project.root}/${output}`, 'utf8'));
      if (matchesAnyGlob(relative, rule.globs)) {
        rules.push(rule);
      }
    } catch {
      // A rule file the manifest names but the disk lacks: the manifest is stale, and init says so.
    }
  }

  return (rules.length === 0 ? undefined : { ...written, root: project.root, relative, rules });
}

/** The command that starts Python, as the launcher passes it. */
function pythonCommand(): string[] {
  const command = (process.env.ADF_PYTHON ?? 'python').trim();
  return command.split(/\s+/);
}

/** Run check_style.py on one file and read its findings. */
function runCheck(root: string, filePath: string): ReturnType<typeof interpretCheck> {
  const script = path.join(path.dirname(import.meta.filename), 'check_style.py');
  const [program, ...programArguments] = pythonCommand();
  const run = spawnSync(program, [...programArguments, script, '--json', filePath], {
    cwd: root,
    encoding: 'utf8',
    timeout: CHECK_TIMEOUT_MS,
  });
  if (run.error !== undefined) {
    const isTimeout = ((run.error as NodeJS.ErrnoException).code === 'ETIMEDOUT');
    const reason = (isTimeout ? `timed out after ${CHECK_TIMEOUT_MS} ms` : 'check_style.py could not start');
    return { kind: 'unmeasured', reason };
  }

  return interpretCheck(run.status ?? 2, run.stdout);
}

/** The loop a call belongs to. */
function loopOf(payload: Readonly<WritePayload>): string {
  return payload.agent_id ?? MAIN_LOOP;
}

/** The key under which a rule file is remembered for a loop. */
function ruleKeyOf(root: string, rule: Readonly<RuleFile>): string {
  return `${root}|${rule.relativePath}`;
}

/** The refusal naming the rule files the loop has not been asked to read, or undefined. */
function requestRules(loop: string, covered: readonly CoveredFile[], state: SessionState): Refusal | undefined {
  const requests: string[] = [];
  const coveredKeys = new Set(state.coveredByLoop[loop] ?? []);
  for (const file of covered) {
    const pending = file.rules.filter((rule) => !coveredKeys.has(ruleKeyOf(file.root, rule)));
    for (const rule of pending) {
      coveredKeys.add(ruleKeyOf(file.root, rule));
    }

    if (pending.length > 0) {
      requests.push(formatRuleRequest(file.relative, file.root, pending));
    }
  }

  state.coveredByLoop[loop] = [...coveredKeys];
  return (requests.length === 0 ? undefined : { reason: requests.join('\n\n') });
}

/**
 * The refusal carrying the next part of the rules the loop has not received whole, or undefined.
 * A rule file counts as read once its last piece was delivered; the pieces already delivered
 * are kept per rule file, so writing another file in between resumes instead of starting over.
 */
function deliverRulePart(loop: string, covered: readonly CoveredFile[], state: SessionState): Refusal | undefined {
  const coveredKeys = new Set(state.coveredByLoop[loop] ?? []);
  const delivered = state.deliveredPiecesByLoop[loop] ?? {};
  const pendingParts: { key: string; root: string; part: RulePart }[] = [];
  const relatives: string[] = [];
  const seenKeys = new Set<string>();
  let deliveredCount = 0;
  for (const file of covered) {
    let isFilePending = false;
    for (const rule of file.rules) {
      const key = ruleKeyOf(file.root, rule);
      if (coveredKeys.has(key)) {
        continue;
      }

      isFilePending = true;
      if (seenKeys.has(key)) {
        continue;
      }

      seenKeys.add(key);
      const pieces = splitRuleFile(rule);
      const deliveredPieces = Math.min(delivered[key] ?? 0, pieces.length);
      deliveredCount += deliveredPieces;
      pendingParts.push(...pieces.slice(deliveredPieces).map((part) => ({ key, root: file.root, part })));
    }

    if (isFilePending) {
      relatives.push(file.relative);
    }
  }

  const next = pendingParts[0];
  if (next === undefined) {
    return undefined;
  }

  const partNumber = deliveredCount + 1;
  const partCount = deliveredCount + pendingParts.length;
  if (next.part.pieceNumber === next.part.pieceCount) {
    coveredKeys.add(next.key);
    delete delivered[next.key];
  } else {
    delivered[next.key] = next.part.pieceNumber;
  }

  state.coveredByLoop[loop] = [...coveredKeys];
  state.deliveredPiecesByLoop[loop] = delivered;
  return {
    reason: formatPartRefusal(relatives, partNumber, partCount),
    context: formatRulePart(next.root, next.part, partNumber, partCount),
  };
}

/** Before a write: the refusal that asks for or carries the rules the loop lacks, or undefined. */
function beforeWrite(
  payload: Readonly<WritePayload>,
  covered: readonly CoveredFile[],
  settings: Readonly<WriteGuardSettings>,
  state: SessionState,
): Refusal | undefined {
  if (settings.shouldRequireRules) {
    const loop = loopOf(payload);
    const isDeliveredInParts = PART_DELIVERY_TOOLS.includes(payload.tool_name ?? '');
    const refusal = (
      isDeliveredInParts ?
      deliverRulePart(loop, covered, state) :
      requestRules(loop, covered, state)
    );
    if (refusal !== undefined) {
      return refusal;
    }
  }

  // The write goes ahead: measure what an overwrite replaces, to tell its old findings from new ones.
  const baselines: Record<string, StyleFinding[]> = {};
  for (const file of covered) {
    const isMeasured = (
      settings.shouldCheck &&
      file.isOverwrite &&
      isCheckable(file.filePath) &&
      existsSync(file.filePath) &&
      statSync(file.filePath).size <= BASELINE_MAX_BYTES
    );
    if (isMeasured) {
      const before = runCheck(file.root, file.filePath);
      if (before.kind === 'findings') {
        baselines[file.filePath] = [...before.findings];
      }
    }
  }

  if (payload.tool_use_id !== undefined && Object.keys(baselines).length > 0) {
    state.baselines[payload.tool_use_id] = baselines;
  }

  return undefined;
}

/** After a write: what the agent should read about the files it wrote, or undefined. */
function afterWrite(
  payload: Readonly<WritePayload>,
  covered: readonly CoveredFile[],
  settings: Readonly<WriteGuardSettings>,
  state: SessionState,
): string | undefined {
  const baselines = (payload.tool_use_id === undefined ? undefined : state.baselines[payload.tool_use_id]);
  if (payload.tool_use_id !== undefined) {
    delete state.baselines[payload.tool_use_id];
  }

  if (!settings.shouldCheck) {
    return undefined;
  }

  const notes: string[] = [];
  for (const file of covered) {
    if (!isCheckable(file.filePath) || !existsSync(file.filePath)) {
      continue;
    }

    const outcome = runCheck(file.root, file.filePath);
    if (outcome.kind === 'unmeasured') {
      notes.push(formatUnmeasured(file.relative, outcome.reason));
      continue;
    }

    let findings: readonly StyleFinding[] = outcome.findings;
    if (file.changedBlocks !== undefined) {
      const fileText = readFileSync(file.filePath, 'utf8');
      const ranges: LineRange[] = file.changedBlocks.flatMap((block) => replacementLineRanges(fileText, block));
      findings = withinRanges(findings, ranges);
    } else if (baselines?.[file.filePath] !== undefined) {
      findings = withoutBaseline(findings, baselines[file.filePath]);
    }

    const rendered = formatFindings(file.relative, findings, settings.maxFindings);
    if (rendered !== undefined) {
      notes.push(rendered);
    }
  }

  return (notes.length === 0 ? undefined : notes.join('\n\n'));
}

/** Handle one hook call and return the output to print, or undefined for none. */
export function handle(payload: Readonly<WritePayload>, root: string): Record<string, unknown> | undefined {
  const sessionId = payload.session_id;
  if (typeof sessionId !== 'string' || !/^[A-Za-z0-9-]+$/.test(sessionId)) {
    return undefined;
  }

  const event = payload.hook_event_name ?? '';
  if (event === 'SessionStart') {
    if (payload.source !== undefined && CONTEXT_RESET_SOURCES.includes(payload.source)) {
      writeState(root, sessionId, emptyState());
    }

    return undefined;
  }

  const covered = writtenFiles(payload.tool_input ?? {}, payload.cwd)
    .map(coveredFileOf)
    .filter((file): file is CoveredFile => file !== undefined);
  if (covered.length === 0) {
    return undefined;
  }

  const settings = readSettings(root);
  const state = readState(root, sessionId);
  if (event === 'PreToolUse') {
    const refusal = beforeWrite(payload, covered, settings, state);
    writeState(root, sessionId, state);
    if (refusal === undefined) {
      return undefined;
    }

    return {
      hookSpecificOutput: {
        hookEventName: event,
        permissionDecision: 'deny',
        permissionDecisionReason: refusal.reason,
        ...(refusal.context === undefined ? {} : { additionalContext: refusal.context }),
      },
    };
  }

  if (event === 'PostToolUse') {
    const context = afterWrite(payload, covered, settings, state);
    writeState(root, sessionId, state);
    if (context === undefined) {
      return undefined;
    }

    return { hookSpecificOutput: { hookEventName: event, additionalContext: context } };
  }

  return undefined;
}

function main(): void {
  const payload = JSON.parse(readFileSync(0, 'utf8')) as WritePayload;
  const output = handle(payload, userDataRoot());
  if (output !== undefined) {
    console.log(JSON.stringify(output));
  }
}

if (import.meta.main) {
  try {
    main();
  } catch (error: unknown) {
    console.error('code-style could not check the write:', error);
  }
}
