// code-style-on-write: makes the model read a project's code-style rules
// before its first write of a file they cover, and reports check_style.py's
// findings on the lines it just wrote.
//
// The rules are not path-scoped rules on purpose: those load on every Read, so
// agents that never write code carried tens of thousands of tokens of rules.
// The first covered write in each loop is refused instead, with the rule files
// to read, so only writers pay for them. A loop that already read the files is
// not refused, and a compaction starts the loop over.
//
// A refusal names the files rather than carrying their text: a refusal cannot
// have context attached, and its text has no promised length.
//
// Invariants:
// - a write is refused at most once per rule file and loop, and every failure
//   here lets the write through; a write is delayed by at most one check run
// - only lines this write produced are reported, so unchanged code is never
//   pushed toward a rewrite
// - a run that measured nothing is reported as such, never as clean
//
// Everything that touches `$` lives in this file. The pure half (paths, rule files, findings) is the
// pack's core, shared with the script hooks of other harnesses, and copied into vendored-modules/.

import type { EngineInterface, PluginOptions, Register, ToolCallInput, ToolCallResult } from 'claude-code';

import { ancestorDirectories, isCheckable, matchesAnyGlob, relativePath, toForwardSlashes } from './vendored-modules/code-style/path-globs';
import {
  GENERATED_RULE_SUFFIX,
  MANIFEST_RELATIVE_PATHS,
  parseManifestOutputs,
  parseRuleFile,
  type RuleFile,
} from './vendored-modules/code-style/rule-files';
import {
  type CheckOutcome,
  formatFindings,
  formatRuleRequest,
  formatUnmeasured,
  interpretCheck,
  replacementLineRanges,
  type StyleFinding,
  withinRanges,
  withoutBaseline,
} from './vendored-modules/code-style/style-findings';
import { readPythonCommand } from './vendored-modules/adf-runtime/python-command';

/** Key of the main loop in the per-loop records; subagents use their agent id. */
const MAIN_LOOP = 'main';

/** How long one check_style.py run may take before it counts as unmeasured. */
const CHECK_TIMEOUT_MS = 5000;

/**
 * Above this size an overwrite skips the before-write check and reports every
 * finding, so one Write never costs two slow runs. Roughly 3000 lines of C++.
 */
const BASELINE_MAX_BYTES = 150_000;

/** How many recent checks `/style-on-write` lists. */
const RECENT_CHECK_LIMIT = 10;

/** The slash command that shows what this module did in the current session. */
const STATUS_COMMAND = 'style-on-write';

/** The plugin's userConfig, defaults filled in. */
interface WriteHookConfig {
  /** Whether the first write of a covered file is refused until the rules are read. */
  shouldRequireRules: boolean;

  /** Whether check_style.py runs after each write of a checkable file. */
  shouldCheck: boolean;

  /** Most errors listed per write; the rest are counted. */
  maxFindings: number;
}

/** A project's generated rules, kept until its manifest changes. */
interface ProjectRules {
  /** Modification time of the manifest the rules were read for. */
  manifestModifiedMs: number;

  /** Every generated rule file the manifest lists. */
  rules: readonly RuleFile[];
}

/** What is known about a write before the tool runs. */
interface WritePlan {
  /** The project root holding the cache manifest, forward slashes. */
  root: string;

  /** The written file, absolute. */
  filePath: string;

  /** The written file relative to the root, for messages. */
  relative: string;

  /** The rule files whose globs cover the file. */
  rules: readonly RuleFile[];

  /** The loop the write happens in. */
  loopId: string;
}

/** One line of the `/style-on-write` listing. */
interface CheckRecord {
  /** The checked file relative to its project root. */
  relative: string;

  /** Errors reported to the model, or undefined when the run measured nothing. */
  errorCount: number | undefined;

  /** Wall time of the run that produced the report. */
  elapsedMs: number;
}

/** Reads a boolean option, falling back when it is unset or of another type. */
function booleanOption(options: PluginOptions, key: string, fallback: boolean): boolean {
  const value = options[key];

  return (typeof value === 'boolean' ? value : fallback);
}

/** Reads a positive number option, falling back when it is unset or invalid. */
function numberOption(options: PluginOptions, key: string, fallback: number): number {
  const value = options[key];

  return (typeof value === 'number' && value > 0 ? value : fallback);
}

// Directory -> project root holding a cache manifest, or null when none does.
const rootByDirectory = new Map<string, string | null>();

// Project root -> its generated rules.
const rulesByRoot = new Map<string, ProjectRules>();

// Loop id -> keys (`root|rule path`) of the rule files already requested or read there.
const coveredByLoop = new Map<string, Set<string>>();

// The last few check runs, oldest first.
let recentChecks: CheckRecord[] = [];

// Set once python or the script cannot be started; the rule request keeps working.
let isCheckUnavailable = false;

// Options as register() received them.
let config: WriteHookConfig = {
  shouldRequireRules: true,
  shouldCheck: true,
  maxFindings: 20,
};

/** The cache manifest of a directory: the one at the new place, else the legacy one, else undefined. */
async function manifestPathOf($: EngineInterface, directory: string): Promise<string | undefined> {
  const directoryPrefix = (directory.endsWith('/') ? directory : `${directory}/`);
  for (const relativeManifestPath of MANIFEST_RELATIVE_PATHS) {
    const manifestPath = `${directoryPrefix}${relativeManifestPath}`;
    if (await $.fs.exists(manifestPath)) {
      return manifestPath;
    }
  }

  return undefined;
}

/** Finds the nearest directory above the file that holds a cache manifest. */
async function findProjectRoot($: EngineInterface, filePath: string): Promise<string | undefined> {
  const walked: string[] = [];
  let found: string | null = null;

  for (const directory of ancestorDirectories(filePath)) {
    const cached = rootByDirectory.get(directory);
    if (cached !== undefined) {
      found = cached;
      break;
    }

    walked.push(directory);
    if ((await manifestPathOf($, directory)) !== undefined) {
      found = directory;
      break;
    }
  }

  for (const directory of walked) {
    rootByDirectory.set(directory, found);
  }

  return found ?? undefined;
}

/** Loads a project's rule files, rereading them only when the manifest changed. */
async function loadRules($: EngineInterface, root: string): Promise<readonly RuleFile[]> {
  const manifestPath = await manifestPathOf($, root);
  if (manifestPath === undefined) {
    return [];
  }

  const manifestStat = await $.fs.stat(manifestPath);
  const cached = rulesByRoot.get(root);
  if (cached !== undefined && cached.manifestModifiedMs === manifestStat.mtimeMs) {
    return cached.rules;
  }

  const rules: RuleFile[] = [];
  for (const output of parseManifestOutputs(await $.fs.read(manifestPath))) {
    try {
      rules.push(parseRuleFile(output, await $.fs.read(`${root}/${output}`)));
    } catch {
      // A rule file the manifest names but the disk lacks is skipped; the
      // manifest is stale and /code-style:init will say so.
    }
  }

  rulesByRoot.set(root, { manifestModifiedMs: manifestStat.mtimeMs, rules });

  return rules;
}

/** Runs check_style.py on one file and interprets the result. */
async function runCheck($: EngineInterface, root: string, filePath: string): Promise<CheckOutcome> {
  const script = `${toForwardSlashes($.plugin.root)}/scripts/check_style.py`;
  const startedAt = await $.clock.now();

  try {
    const pythonCommand = await readPythonCommand($);
    const run = await $.process.run(
      [pythonCommand, script, '--json', filePath],
      { cwd: root, timeoutMs: CHECK_TIMEOUT_MS },
    );

    return interpretCheck(run.exitCode, run.stdout);
  } catch {
    const elapsedMs = (await $.clock.now()) - startedAt;
    if (elapsedMs >= CHECK_TIMEOUT_MS) {
      return { kind: 'unmeasured', reason: `timed out after ${CHECK_TIMEOUT_MS} ms` };
    }

    // It did not start: python is missing or the script is gone. Say it once.
    if (!isCheckUnavailable) {
      isCheckUnavailable = true;
      $.ui.toast('code-style: check_style.py could not start; rules are still required on write');
    }

    return { kind: 'unmeasured', reason: 'check_style.py could not start' };
  }
}

/** Works out whether a Write or Edit is covered. */
async function planWrite($: EngineInterface, event: ToolCallInput, filePath: string): Promise<WritePlan | undefined> {
  const root = await findProjectRoot($, filePath);
  if (root === undefined) {
    return undefined;
  }

  const relative = relativePath(root, filePath);
  if (relative === undefined) {
    return undefined;
  }

  const rules = (await loadRules($, root)).filter((rule) => matchesAnyGlob(relative, rule.globs));
  if (rules.length === 0) {
    return undefined;
  }

  return {
    root,
    filePath,
    relative,
    rules,
    loopId: event.agentId ?? MAIN_LOOP,
  };
}

/** Measures an overwrite's old findings, or returns undefined when there is nothing to compare. */
async function measureBaseline(
  $: EngineInterface,
  plan: WritePlan,
  event: ToolCallInput,
): Promise<readonly StyleFinding[] | undefined> {
  const isMeasuredOverwrite = (
    event.tool === 'Write' &&
    config.shouldCheck &&
    !isCheckUnavailable &&
    isCheckable(plan.filePath)
  );
  if (!isMeasuredOverwrite || !await $.fs.exists(plan.filePath)) {
    return undefined;
  }

  const existing = await $.fs.stat(plan.filePath);
  if (existing.size > BASELINE_MAX_BYTES) {
    return undefined;
  }

  const before = await runCheck($, plan.root, plan.filePath);

  return (before.kind === 'findings' ? before.findings : undefined);
}

/** Returns the refusal for this write, or undefined when the loop has its rules. */
function ruleRequestFor(plan: WritePlan): string | undefined {
  if (!config.shouldRequireRules) {
    return undefined;
  }

  const covered = coveredByLoop.get(plan.loopId) ?? new Set<string>();
  const pending = plan.rules.filter((rule) => !covered.has(`${plan.root}|${rule.relativePath}`));
  if (pending.length === 0) {
    return undefined;
  }

  for (const rule of pending) {
    covered.add(`${plan.root}|${rule.relativePath}`);
  }
  coveredByLoop.set(plan.loopId, covered);

  return formatRuleRequest(plan.relative, plan.root, pending);
}

/** Records that a loop read a generated rule file, so its next write is not refused for it. */
async function recordRuleRead($: EngineInterface, event: ToolCallInput, filePath: string): Promise<void> {
  const root = await findProjectRoot($, filePath);
  const relative = (root === undefined ? undefined : relativePath(root, filePath));
  if (root === undefined || relative === undefined) {
    return;
  }

  const loopId = event.agentId ?? MAIN_LOOP;
  const covered = coveredByLoop.get(loopId) ?? new Set<string>();
  covered.add(`${root}|${relative}`);
  coveredByLoop.set(loopId, covered);
}

/** Checks the written file and renders what the model should see, if anything. */
async function findingsFor(
  $: EngineInterface,
  plan: WritePlan,
  event: ToolCallInput,
  baseline: readonly StyleFinding[] | undefined,
): Promise<string | undefined> {
  if (!config.shouldCheck || isCheckUnavailable || !isCheckable(plan.filePath)) {
    return undefined;
  }

  // An Edit's lines are known only from the file as it now stands.
  let editText: string | undefined;
  if (event.tool === 'Edit') {
    if (event.new_string === '') {
      return undefined;
    }

    editText = await $.fs.read(plan.filePath);
  }

  const startedAt = await $.clock.now();
  const outcome = await runCheck($, plan.root, plan.filePath);
  const elapsedMs = (await $.clock.now()) - startedAt;

  if (outcome.kind === 'unmeasured') {
    recordCheck({ relative: plan.relative, errorCount: undefined, elapsedMs });

    return formatUnmeasured(plan.relative, outcome.reason);
  }

  let findings: readonly StyleFinding[] = outcome.findings;
  if (event.tool === 'Edit' && editText !== undefined) {
    findings = withinRanges(findings, replacementLineRanges(editText, event.new_string));
  } else if (baseline !== undefined) {
    findings = withoutBaseline(findings, baseline);
  }

  recordCheck({
    relative: plan.relative,
    errorCount: findings.filter((finding) => finding.severity === 'error').length,
    elapsedMs,
  });

  return formatFindings(plan.relative, findings, config.maxFindings);
}

/** Keeps the last few check runs for `/style-on-write`. */
function recordCheck(record: CheckRecord): void {
  recentChecks = [...recentChecks, record].slice(-RECENT_CHECK_LIMIT);
}

/** Renders the `/style-on-write` report. */
function statusText(): string {
  const requireState = (config.shouldRequireRules ? 'on' : 'off');
  const checkState = (config.shouldCheck ? 'on' : 'off');
  const unavailableNote = (isCheckUnavailable ? ' (check_style.py could not start this session)' : '');
  const lines = [`Require rules: ${requireState}, check: ${checkState}${unavailableNote}`];

  for (const [loopId, covered] of coveredByLoop) {
    lines.push(`Rules in ${loopId}: ${[...covered].map((key) => key.split('|')[1]).join(', ')}`);
  }

  if (coveredByLoop.size === 0) {
    lines.push('Rules: none yet');
  }

  lines.push((recentChecks.length === 0 ? 'Recent checks: none' : 'Recent checks:'));
  for (const record of recentChecks) {
    const result = (record.errorCount === undefined ? 'unmeasured' : `${record.errorCount} error(s)`);
    lines.push(`- ${record.relative}: ${result}, ${record.elapsedMs} ms`);
  }

  return lines.join('\n');
}

/** Returns the absolute path a Write or Edit targets, or undefined for any other tool. */
function writtenPath(event: ToolCallInput): string | undefined {
  if (event.tool === 'Write' || event.tool === 'Edit') {
    return event.file_path;
  }

  return undefined;
}

/** The tool.call hook: note rule reads, refuse a first write, report after a write. */
async function onToolCall(
  $: EngineInterface,
  event: ToolCallInput,
  next: (input: ToolCallInput) => Promise<ToolCallResult>,
): Promise<ToolCallResult> {
  if (event.tool === 'Read' && event.file_path.endsWith(GENERATED_RULE_SUFFIX)) {
    const read = await next(event);
    if (read.deny === undefined && read.isError !== true) {
      try {
        await recordRuleRead($, event, event.file_path);
      } catch {
        // Not recorded: the next write asks for a file the loop already has.
      }
    }

    return read;
  }

  const filePath = writtenPath(event);
  if (filePath === undefined) {
    return next(event);
  }

  let plan: WritePlan | undefined;
  let baseline: readonly StyleFinding[] | undefined;
  try {
    plan = await planWrite($, event, filePath);
    const ruleRequest = (plan === undefined ? undefined : ruleRequestFor(plan));
    if (ruleRequest !== undefined) {
      return { deny: ruleRequest };
    }

    baseline = (plan === undefined ? undefined : await measureBaseline($, plan, event));
  } catch {
    // Unknown project state: let the write through untouched.
  }

  const ran = await next(event);
  if (plan === undefined || ran.deny !== undefined || ran.isError === true) {
    return ran;
  }

  const notes: string[] = [];
  try {
    const findings = await findingsFor($, plan, event, baseline);
    if (findings !== undefined) {
      notes.push(findings);
    }
  } catch {
    // Whatever was gathered before the failure is still worth passing on.
  }

  if (notes.length === 0) {
    return ran;
  }

  return { ...ran, context: [...(ran.context ?? []), ...notes] } as ToolCallResult;
}

export const register: Register = (on, options) => {
  config = {
    shouldRequireRules: booleanOption(options, 'requireRules', true),
    shouldCheck: booleanOption(options, 'check', true),
    maxFindings: numberOption(options, 'maxFindings', 20),
  };

  on('session.start', async ($, event, next) => {
    try {
      await $.command.register({
        name: STATUS_COMMAND,
        description: 'code-style: show the rules each loop has and the recent style checks on write',
      });
    } catch {
      // The command is a convenience; writes are covered without it.
    }

    return next(event);
  });

  on('session.end', async (_$, event, next) => {
    if (event.reason === 'clear') {
      coveredByLoop.clear();
      recentChecks = [];
    }

    return next(event);
  });

  // A compaction drops the rules that loop read from its context.
  on('session.append', { door: 'compaction' }, async (_$, event, next) => {
    coveredByLoop.delete(event.agentId ?? MAIN_LOOP);

    return next(event);
  });

  on('tool.call', onToolCall);

  on('command.run', { command: STATUS_COMMAND }, async () => ({ text: statusText() }));
};
