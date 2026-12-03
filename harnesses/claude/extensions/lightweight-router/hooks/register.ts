// Lightweight Router: asks a cheap decision provider (Haiku by default) to
// classify closed, lightweight routing questions, and records how its
// recommendations compare with what the primary model actually did.
//
// Invariants:
// - never touches permissions: no tool.check hook, no deny, no allow
// - never changes the primary model or any subagent (turn.step is observed only)
// - every hook calls next exactly once and swallows its own failures
// - the one exception to "changes nothing" is the turn-ending guard on
//   classic.Stop, which replaces an earlier stop hook script that judged by
//   regexes alone: it blocks a stop exactly where that script did, with the
//   classifier deciding the sentence's meaning and the script's regexes as
//   the fallback
// - shadow (the default) changes nothing the model sees; advisory adds one
//   short context block, and only outside workflow:* skills
//
// Everything that touches `$` lives in this file: the engine follows `$` only
// into functions declared here, so lib/ is pure and providers are codecs.

import type { EngineInterface, Register, ToolCallResult } from 'claude-code'

import {
  CONFIG_KEY,
  DEFAULT_CONFIG,
  isMode,
  MODES,
  parseConfig,
  parseConfigText,
  type RouterConfig,
  serializeConfig,
  SHARED_CONFIG_FILE,
} from '../lib/config'
import type {
  ClosingClassifier,
  ClosingOutcome,
  DecisionProvider,
  ProviderUsage,
  TransportReply,
  TransportRequest,
} from '../lib/decision-provider'
import {
  type DecisionRecord,
  formatGuardStats,
  formatRecord,
  formatStats,
  formatNextCommandStats,
  GUARD_KEY,
  type GuardRecord,
  NEXT_COMMANDS_KEY,
  type NextCommandRecord,
  parseGuardRecords,
  parseNextCommandRecords,
  parseRecords,
  parseSteps,
  RECORDS_KEY,
  type StepCounters,
  STEPS_KEY,
  withGuardRecord,
  withNextAction,
  withNextCommandRecord,
  withRecord,
  withSteps,
} from '../lib/metrics'
import {
  handbackAgentId,
  isHandbackMessage,
  type PendingHandback,
  reportBodyOf,
  takePendingHandback,
  withPendingHandback,
} from '../lib/handback'
import { DEFAULT_PROVIDER_ID, providerIds, resolveClosing, resolveProvider } from '../lib/providers'
import {
  advisoryText,
  cachedResult,
  DecisionCache,
  DEFAULT_TIMEOUT_MS,
  isAdvisable,
  type RouterResult,
  settle,
} from '../lib/router'
import {
  actionLabel,
  type Gate,
  isForcedPrimarySkill,
  isPersonOrigin,
  isShadowOnlyWorkflow,
  matchesRoute,
  MIN_PROMPT_LENGTH,
  promptGate,
  ROUTE_SHORT,
  slashCommandOf,
  toolResultGate,
  type ToolView,
  TURN_END_ACTION,
} from '../lib/routing-policy'
import { primaryFallback } from '../lib/schema'
import { cacheKey, goalExcerpt, pushRecentAction, resultExcerpt, type RoutingInput } from '../lib/snapshot'
import { blockMessage, combinedBlock, recommendationMessage } from '../lib/block-messages';
import { checkRecommendation, findRecommendation } from '../lib/vendored-modules/command-buttons/command-lines';
import { classifyClosing as askClassifier } from '../lib/vendored-modules/lightweight-router/closing-classifier';
import {
  type ClosingInput,
  closingInput,
  decideTurnEnding,
  type GuardVerdict,
  hasWakeSource,
  regexBlock,
} from '../lib/vendored-modules/lightweight-router/turn-ending';
import {
  SESSION_STATUS_DIRECTORY,
  type SessionStatus,
  serializeSessionStatus,
  STALE_STATUS_AGE_MS,
  withStatusPart,
} from '../lib/vendored-modules/lightweight-router/session-status';

/** The user data area below the home directory, when ADF_HOME does not move it. */
const USER_DATA_DIRECTORY = '.adf';

/** The launcher that runs a script of an installed pack, relative to the user data area. */
const LAUNCHER = 'bin/adf_launch.py';

/** The pack's script that removes the status files of sessions long gone, as the launcher takes it. */
const PRUNE_SCRIPT: readonly string[] = ['lightweight-router', 'scripts/prune_sessions.py'];

const TOOL_RESULT_CALLS_PER_TURN = 3

const COMMANDS = [
  { name: 'lr-status', description: 'Lightweight Router: show mode, provider and the last recommendation' },
  { name: 'lr-mode', description: 'Lightweight Router: set the mode', argumentHint: MODES.join('|') },
  { name: 'lr-provider', description: 'Lightweight Router: set the decision provider', argumentHint: providerIds().join('|') },
  { name: 'lr-stats', description: 'Lightweight Router: show recorded routing metrics' },
  { name: 'lr-reset-stats', description: 'Lightweight Router: clear recorded routing metrics' },
  { name: 'lr-last', description: 'Lightweight Router: show the last recommendation in detail' },
  { name: 'lr-guard', description: 'Turn-ending guard: show its record, or turn it on/off', argumentHint: 'on|off|reset' },
] as const

type SessionState = {
  config: RouterConfig
  currentModel: string | null
  goal: string
  workflow: string | null
  recentActions: string[]
  retryCount: number
  turnId: string | null
  toolResultCalls: number
  // The record waiting for "what did the primary do next".
  awaiting: string | null
  // Next actions that arrived before their record was written.
  earlyActions: Map<string, string>
  writtenIds: Set<string>
  seq: number
  steps: Partial<StepCounters>
  // The main loop's last step called AskUserQuestion after its text, so the
  // closing text is a preamble to a question that was actually asked.
  askedAfterText: boolean
  // Agent calls that returned only a stub; their reports arrive as hand-back prompts.
  pendingHandbacks: PendingHandback[]

  // A plugin's slash command was submitted, and the turn it starts runs a skill.
  isSkillTurnPending: boolean;

  // A plugin's skill ran in the main loop's current turn, where the next-command
  // form is checked for a command recommended in prose too.
  hasSkillRunThisTurn: boolean;
}

const freshState = (config: RouterConfig = DEFAULT_CONFIG): SessionState => ({
  config,
  currentModel: null,
  goal: '',
  workflow: null,
  recentActions: [],
  retryCount: 0,
  turnId: null,
  toolResultCalls: 0,
  awaiting: null,
  earlyActions: new Map(),
  writtenIds: new Set(),
  seq: 0,
  steps: {},
  askedAfterText: false,
  pendingHandbacks: [],
  isSkillTurnPending: false,
  hasSkillRunThisTurn: false,
})

/** Whether a command or skill name is a plugin's, which carries the plugin's prefix. */
function isPluginCommandName(name: string | null | undefined): boolean {
  return (typeof name === 'string' && name.includes(':'));
}

const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

const viewOf = (e: { tool: string }): ToolView => {
  const raw = e as unknown as Record<string, unknown>

  return {
    tool: e.tool,
    subagent_type: asString(raw.subagent_type),
    skill: asString(raw.skill),
    command: asString(raw.command),
  }
}

const resultText = (ran: ToolCallResult): string => {
  if (typeof ran.text === 'string') {
    return ran.text
  }

  return typeof ran.result === 'string' ? ran.result : ''
}

const toUsage = (usage: { input_tokens: number; output_tokens: number }): ProviderUsage => ({
  input_tokens: usage.input_tokens,
  output_tokens: usage.output_tokens,
})

let state = freshState()
const cache = new DecisionCache()

// Store writes are read-modify-write; serialise them so concurrent
// decisions (shadow work runs detached) do not lose each other's rows.
let storeQueue: Promise<unknown> = Promise.resolve()
const serialized = (work: () => Promise<void>): Promise<void> => {
  const run = storeQueue.then(work, work)
  storeQueue = run.catch(() => undefined)

  return run
}

const isShadowOnly = (): boolean => state.config.mode !== 'advisory' || isShadowOnlyWorkflow(state.workflow)

const nextId = async ($: EngineInterface): Promise<string> => {
  state.seq += 1

  return `${(await $.clock.now()).toString(36)}-${state.seq}`
}

// The status this session last published, and the writes queued behind each other
// so a slow disk never lets an older status overwrite a newer one.
let publishedStatus: SessionStatus | null = null;
let publishQueue: Promise<unknown> = Promise.resolve();

// The framework's user data area once known, forward slashes.
let userDataDirectory: string | undefined;

// Whether this session already looked for old status files to remove.
let hasPruned = false;

/** Finds the framework's user data area, or undefined when no home directory is known. */
async function findUserDataDirectory($: EngineInterface): Promise<string | undefined> {
  if (userDataDirectory !== undefined) {
    return userDataDirectory;
  }

  const configured = await $.env.get('ADF_HOME');
  if (configured !== undefined && configured !== '') {
    userDataDirectory = configured.replace(/\\/g, '/');

    return userDataDirectory;
  }

  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'));
  userDataDirectory = (home === undefined ? undefined : `${home.replace(/\\/g, '/')}/${USER_DATA_DIRECTORY}`);

  return userDataDirectory;
}

/**
 * Has the pack remove the status files of sessions long gone, once per session
 * and only when the folder holds one. A file cannot be removed from here, so
 * the pack's script does it.
 */
async function pruneOnce($: EngineInterface, directory: string, statusDirectory: string): Promise<void> {
  if (hasPruned) {
    return;
  }

  hasPruned = true;
  try {
    const nowMs = await $.clock.now();
    const entries = await $.fs.list(statusDirectory);
    if (entries.some((entry) => entry.kind === 'file' && nowMs - entry.mtimeMs > STALE_STATUS_AGE_MS)) {
      await $.process.run(['python', `${directory}/${LAUNCHER}`, ...PRUNE_SCRIPT]);
    }
  } catch {
    // Old files only take room; a later session tries again.
  }
}

/**
 * Publishes one part of this session's status to its file in the user data
 * area, for hosts such as Paseo that do not draw the status line. Never
 * throws and never waits: a failed write only leaves the file older.
 */
function publishStatus($: EngineInterface, part: Partial<Pick<SessionStatus, 'idle' | 'route' | 'guard'>>): void {
  const write = async (): Promise<void> => {
    const directory = await findUserDataDirectory($);
    if (directory === undefined) {
      return;
    }

    const sessionId = await $.session.id();
    const at = new Date(await $.clock.now()).toISOString();
    const base = (
      publishedStatus?.session_id === sessionId ?
      publishedStatus :
      { session_id: sessionId, updated_at: at }
    );
    publishedStatus = withStatusPart(base, part, at);
    const statusDirectory = `${directory}/${SESSION_STATUS_DIRECTORY}`;
    await $.fs.write(`${statusDirectory}/${sessionId}.json`, serializeSessionStatus(publishedStatus));
    await pruneOnce($, directory, statusDirectory);
  };

  publishQueue = publishQueue.then(write, write).catch(() => undefined);
}

const showIdle = ($: EngineInterface): void => {
  const parts = [
    state.config.mode === 'off' ? undefined : state.config.mode,
    state.config.guard ? 'guard' : undefined,
  ].filter(part => part !== undefined)
  const line = (parts.length === 0 ? undefined : `LR ${parts.join('+')} | ${state.config.provider}`);
  $.ui.status(line)
  if (line !== undefined) {
    publishStatus($, { idle: { line, at: new Date().toISOString() } });
  }
}

// The shared settings file's absolute path once known, and the modification
// time of the copy last read (-1: read it again on the next refresh).
let sharedConfigPath: string | undefined;
let sharedConfigReadMs = -1;

/** The shared settings file's absolute path, or undefined when no home directory is known. */
async function resolveSharedConfigPath($: EngineInterface): Promise<string | undefined> {
  if (sharedConfigPath === undefined) {
    const directory = await findUserDataDirectory($);
    sharedConfigPath = (directory === undefined ? undefined : `${directory}/${SHARED_CONFIG_FILE}`);
  }

  return sharedConfigPath;
}

/** Writes the settings where every host reads them. */
async function saveConfig($: EngineInterface, config: Readonly<RouterConfig>): Promise<void> {
  const path = await resolveSharedConfigPath($);
  if (path === undefined) {
    await $.store.set(CONFIG_KEY, config);

    return;
  }

  await $.fs.write(path, serializeConfig(config));
  sharedConfigReadMs = -1;
}

/**
 * Reads the shared settings, rereading the file only when it changed. The
 * first run with no file carries this host's older $.store setting over.
 */
async function loadConfig($: EngineInterface): Promise<RouterConfig> {
  const path = await resolveSharedConfigPath($);
  if (path === undefined) {
    return parseConfig(await $.store.get(CONFIG_KEY));
  }

  if (!(await $.fs.exists(path))) {
    const carried = parseConfig(await $.store.get(CONFIG_KEY));
    await saveConfig($, carried);

    return carried;
  }

  const modifiedMs = (await $.fs.stat(path)).mtimeMs;
  if (modifiedMs === sharedConfigReadMs) {
    return state.config;
  }

  const config = parseConfigText(await $.fs.read(path));
  sharedConfigReadMs = modifiedMs;

  return config;
}

/** Picks up a setting another session changed; a failure keeps the current one. */
async function refreshConfig($: EngineInterface): Promise<void> {
  try {
    const config = await loadConfig($);
    if (config.provider !== state.config.provider) {
      cache.clear();
    }

    const hasChanged = (
      config.mode !== state.config.mode ||
      config.provider !== state.config.provider ||
      config.guard !== state.config.guard
    );
    state.config = config;
    if (hasChanged) {
      showIdle($);
    }
  } catch {
    // An unreadable file leaves the session on the settings it had.
  }
}

const showResult = ($: EngineInterface, providerId: string, result: RouterResult): void => {
  const what =
    result.outcome === 'fallback'
      ? `fallback(${result.failure ?? 'unknown'})`
      : `${result.decision.confidence.toFixed(2)}${result.outcome === 'cached' ? ' cached' : ''}`
  const line = `LR ${state.config.mode} | ${providerId} ${what} → ${ROUTE_SHORT[result.decision.route]} | ${result.latency_ms}ms`;
  $.ui.status(line)
  publishStatus($, {
    route: {
      line,
      at: new Date().toISOString(),
      route: ROUTE_SHORT[result.decision.route],
      confidence: (result.outcome === 'fallback' ? null : result.decision.confidence),
    },
  });
}

const loadRecords = async ($: EngineInterface): Promise<DecisionRecord[]> => parseRecords(await $.store.get(RECORDS_KEY))

const appendRecord = ($: EngineInterface, row: DecisionRecord): Promise<void> =>
  serialized(async () => {
    await $.store.set(RECORDS_KEY, withRecord(parseRecords(await $.store.get(RECORDS_KEY)), row))
  })

const resolveNextAction = ($: EngineInterface, id: string, action: string): Promise<void> =>
  serialized(async () => {
    await $.store.set(RECORDS_KEY, withNextAction(parseRecords(await $.store.get(RECORDS_KEY)), id, action))
  })

const addSteps = ($: EngineInterface, delta: Partial<StepCounters>): Promise<void> =>
  serialized(async () => {
    await $.store.set(STEPS_KEY, withSteps(parseSteps(await $.store.get(STEPS_KEY)), delta))
  })

const resetMetrics = ($: EngineInterface): Promise<void> =>
  serialized(async () => {
    await $.store.delete(RECORDS_KEY)
    await $.store.delete(STEPS_KEY)
  })

const noteAction = ($: EngineInterface, action: string): void => {
  const id = state.awaiting
  if (id === null) {
    return
  }
  state.awaiting = null
  if (state.writtenIds.has(id)) {
    void resolveNextAction($, id, action)
  } else {
    state.earlyActions.set(id, action)
  }
}

// Env names must be literals at the call site, so each provider key a
// provider declares as credentialEnv is listed here.
const readCredential = async ($: EngineInterface, provider: { credentialEnv?: string }): Promise<string | undefined> => {
  switch (provider.credentialEnv) {
    case 'JEV_API_KEY':
      return $.env.get('JEV_API_KEY')
    default:
      return undefined
  }
}

const runTransport = async ($: EngineInterface, request: TransportRequest, timeoutMs: number): Promise<TransportReply> => {
  if (request.kind === 'none') {
    return { kind: 'failed', failure: request.failure }
  }

  if (request.kind === 'model') {
    let reply
    try {
      reply = await $.model.complete({
        model: request.model,
        system: request.system,
        prompt: request.prompt,
        maxTokens: request.maxTokens,
        effort: request.effort,
        timeoutMs,
      })
    } catch {
      // The engine refused to send it (blocked model, bad cap).
      return { kind: 'failed', failure: 'unavailable' }
    }
    if (!reply.isAnswered) {
      return { kind: 'failed', failure: reply.reason === 'aborted' ? 'timeout' : reply.reason, usage: toUsage(reply.usage) }
    }

    return { kind: 'model', text: reply.text, usage: toUsage(reply.usage) }
  }

  let timer: { cancel: () => void } | undefined
  const timeout = new Promise<'timeout'>(resolve => {
    timer = $.clock.after(timeoutMs, () => resolve('timeout'))
  })
  try {
    const response = await Promise.race([
      $.http.fetch(request.url, { method: request.method, headers: request.headers, body: request.body }),
      timeout,
    ])
    if (response === 'timeout') {
      return { kind: 'failed', failure: 'timeout' }
    }

    return response.ok
      ? { kind: 'http', status: response.status, ok: true, text: response.text }
      : { kind: 'failed', failure: 'http-error' }
  } catch {
    return { kind: 'failed', failure: 'unavailable' }
  } finally {
    timer?.cancel()
  }
}

const decide = async ($: EngineInterface, provider: DecisionProvider, input: RoutingInput): Promise<RouterResult> => {
  const key = `${provider.id}|${cacheKey(input)}`
  const startedAt = await $.clock.now()
  const hit = cache.get(key, startedAt)
  if (hit !== undefined) {
    return cachedResult(hit)
  }

  let reply: TransportReply
  try {
    const request = provider.request(input, { credential: await readCredential($, provider) })
    reply = await runTransport($, request, DEFAULT_TIMEOUT_MS)
  } catch {
    reply = { kind: 'failed', failure: 'exception' }
  }
  const result = settle(provider, reply, Math.max(0, (await $.clock.now()) - startedAt))
  if (result.outcome === 'decided') {
    cache.set(key, result.decision, startedAt)
  }

  return result
}

const baseInput = (): Omit<RoutingInput, 'event'> => ({
  current_model: state.currentModel,
  user_goal: state.goal,
  active_workflow: state.workflow,
  recent_actions: state.recentActions,
  retry_count: state.retryCount,
})

const record = async (
  $: EngineInterface,
  id: string,
  input: RoutingInput,
  trigger: string,
  providerId: string,
  result: RouterResult | null,
): Promise<void> => {
  const decision = result?.decision ?? primaryFallback()
  const actual = state.earlyActions.get(id) ?? null
  state.earlyActions.delete(id)
  const row: DecisionRecord = {
    id,
    timestamp: new Date(await $.clock.now()).toISOString(),
    turn_id: state.turnId,
    event: input.event,
    trigger,
    mode: state.config.mode,
    provider: providerId,
    route: decision.route,
    confidence: decision.confidence,
    reason_code: decision.reason_code,
    outcome: result?.outcome ?? 'forced',
    failure: result?.failure,
    latency_ms: result?.latency_ms ?? 0,
    input_tokens: result?.usage.input_tokens ?? 0,
    output_tokens: result?.usage.output_tokens ?? 0,
    actual_next_action: actual,
    matched: actual === null ? null : matchesRoute(decision.route, actual),
  }
  await appendRecord($, row)
  state.writtenIds.add(id)
}

const runDecision = async ($: EngineInterface, id: string, input: RoutingInput, trigger: string): Promise<RouterResult> => {
  const provider = resolveProvider(state.config.provider) ?? resolveProvider(DEFAULT_PROVIDER_ID)
  if (provider === undefined) {
    throw new Error('no decision provider registered')
  }
  const result = await decide($, provider, input)
  const providerLabel = provider.label ?? provider.id
  showResult($, providerLabel, result)
  await record($, id, input, trigger, providerLabel, result)

  return result
}

// Shadow work runs on a timer so it never holds up the dispatch it came from.
const detach = ($: EngineInterface, id: string, input: RoutingInput, trigger: string): void => {
  $.clock.after(1, () => {
    runDecision($, id, input, trigger).catch(() => undefined)
  })
}

// Asks the provider about one tool result, or about a hand-back report that
// stands in for an Agent call's result. Returns the decision only when it
// should be shown to the model as advice; the caller checks the per-turn cap.
const routeToolResult = async (
  $: EngineInterface,
  view: ToolView,
  gate: Extract<Gate, { action: 'classify' }>,
  text: string,
): Promise<RouterResult | undefined> => {
  state.toolResultCalls += 1

  const id = await nextId($)
  const input: RoutingInput = {
    event: 'tool_result',
    ...baseInput(),
    last_tool: view.tool,
    last_tool_role: gate.role,
    result_status: gate.status,
    result_excerpt: resultExcerpt(text),
  }
  const trigger = actionLabel(view)
  state.awaiting = id

  if (isShadowOnly()) {
    detach($, id, input, trigger)

    return undefined
  }

  const decided = await runDecision($, id, input, trigger)

  return isAdvisable(decided) ? decided : undefined
}

// A hand-back prompt: the report of an Agent call that returned only a stub.
// Judged as that call's tool result; returns advice for the prompt's context.
const routeHandback = async ($: EngineInterface, text: string): Promise<RouterResult | undefined> => {
  const { match, rest } = takePendingHandback(state.pendingHandbacks, text)
  state.pendingHandbacks = rest
  if (match === undefined || isForcedPrimarySkill(state.workflow)) {
    return undefined
  }

  const report = reportBodyOf(text)
  const gate = toolResultGate(match.view, { isDenied: false, isError: false, text: report })
  if (gate.action !== 'classify' || state.toolResultCalls >= TOOL_RESULT_CALLS_PER_TURN) {
    return undefined
  }

  return routeToolResult($, match.view, gate, report)
}

const appendGuardRecord = ($: EngineInterface, row: GuardRecord): Promise<void> =>
  serialized(async () => {
    await $.store.set(GUARD_KEY, withGuardRecord(parseGuardRecords(await $.store.get(GUARD_KEY)), row))
  })

/** Adds one reply that broke the next-command form to the records. */
function appendNextCommandRecord($: EngineInterface, row: NextCommandRecord): Promise<void> {
  return serialized(async () => {
    const records = parseNextCommandRecords(await $.store.get(NEXT_COMMANDS_KEY));
    await $.store.set(NEXT_COMMANDS_KEY, withNextCommandRecord(records, row));
  });
}

/** The names of the plugin commands this session loaded, or none when they cannot be listed. */
async function pluginCommandNames($: EngineInterface): Promise<ReadonlySet<string>> {
  try {
    const sessionCommands = await $.command.list();

    return new Set(
      sessionCommands
        .filter((command) => command.source !== 'builtin' && isPluginCommandName(command.name))
        .map((command) => command.name),
    );
  } catch {
    return new Set();
  }
}

/**
 * Checks a final reply against the next-command form (the command-buttons pack's
 * rule), records a reply that breaks it, and answers the message that sends it
 * back when the settings say to block. Never throws.
 */
async function checkNextCommands($: EngineInterface, text: string): Promise<string | undefined> {
  const check = state.config.guardOptions.nextCommands;
  if (check === 'off') {
    return undefined;
  }

  try {
    const isSkillTurn = state.hasSkillRunThisTurn;
    const commandNames = (isSkillTurn ? await pluginCommandNames($) : new Set<string>());
    const violation = checkRecommendation(text, { isSkillTurn, commandNames });
    if (violation === null) {
      return undefined;
    }

    const row: NextCommandRecord = {
      timestamp: new Date(await $.clock.now()).toISOString(),
      violation: violation.kind,
      action: check,
      is_skill_turn: isSkillTurn,
    };
    await appendNextCommandRecord($, row).catch(() => undefined);

    return (check === 'block' ? recommendationMessage(violation) : undefined);
  } catch {
    return undefined;
  }
}

/** The turn-ending classifier the settings select, set up with the guard's tunable values. */
function selectedClassifier(): ClosingClassifier | undefined {
  const guardOptions = state.config.guardOptions;

  return resolveClosing(state.config.provider, guardOptions) ?? resolveClosing(DEFAULT_PROVIDER_ID, guardOptions);
}

/** Asks the selected classifier about a closing sentence, on this engine's transports. Never throws. */
async function classifyClosing(
  $: EngineInterface,
  classifier: ClosingClassifier | undefined,
  input: ClosingInput,
): Promise<ClosingOutcome> {
  if (classifier === undefined) {
    return { ok: false, failure: 'unavailable' };
  }

  try {
    return await askClassifier(
      classifier,
      input,
      (request, timeoutMs) => runTransport($, request, timeoutMs),
      { credential: await readCredential($, classifier), timeoutMs: state.config.guardOptions.timeoutMs },
    );
  } catch {
    return { ok: false, failure: 'exception' };
  }
}

// Classifies the closing sentence, decides, records the comparison with the
// original script, and never throws. A reply that ends with the next-command
// block is not sent back for a declaration: the next step is the person's press,
// so nothing has to wake the session.
const judgeClosing = async (
  $: EngineInterface,
  input: ClosingInput,
  wake: boolean,
  endsWithRecommendation: boolean,
): Promise<GuardVerdict> => {
  const startedAt = await $.clock.now()
  const classifier = selectedClassifier();
  const outcome = await classifyClosing($, classifier, input)
  const latency_ms = Math.max(0, (await $.clock.now()) - startedAt)
  const decided = decideTurnEnding(
    input.closing_sentence,
    outcome.ok ? outcome.decision : null,
    wake,
    classifier?.confidenceMin ?? state.config.guardOptions.confidenceMin,
  )
  const verdict = (endsWithRecommendation && decided.block === 'declare' ? { ...decided, block: null } : decided);
  const regex_block = regexBlock(verdict.regex, wake)

  const row: GuardRecord = {
    timestamp: new Date(startedAt).toISOString(),
    provider: state.config.provider,
    kind: outcome.ok ? outcome.decision.kind : null,
    confidence: outcome.ok ? outcome.decision.confidence : null,
    failure: outcome.ok ? undefined : outcome.failure,
    latency_ms,
    source: verdict.source,
    regex: verdict.regex,
    block: verdict.block,
    regex_block,
    has_wake_source: wake,
    sentence: verdict.block !== regex_block ? input.closing_sentence : undefined,
    ends_with_recommendation: (endsWithRecommendation ? true : undefined),
  }
  await appendGuardRecord($, row).catch(() => undefined)

  const what = outcome.ok ? `${outcome.decision.kind} ${outcome.decision.confidence.toFixed(2)}` : `fallback(${outcome.failure})`
  const line = `LR guard | ${state.config.provider} ${what} → ${verdict.block ?? 'pass'} | ${latency_ms}ms`;
  $.ui.status(line)
  publishStatus($, {
    guard: { line, at: row.timestamp, block: verdict.block ?? null, source: verdict.source },
  });

  return verdict
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    try {
      sharedConfigReadMs = -1;
      // An unreadable settings file still lets the commands register, on the defaults.
      state = freshState(await loadConfig($).catch(() => DEFAULT_CONFIG));
      for (const command of COMMANDS) {
        await $.command.register(command)
      }
      showIdle($)
    } catch {
      // The router failing to start must not stop the session.
    }

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      state = freshState(state.config)
      cache.clear()
    }

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    // A plugin's slash command runs its skill in the turn this prompt starts,
    // which begins inside next(e); turn.start takes the mark over.
    if (isPluginCommandName(e.command?.name ?? slashCommandOf(e.text))) {
      state.isSkillTurnPending = true;
    }

    // A setting changed from a session started elsewhere applies from the next prompt.
    await refreshConfig($);
    if (state.config.mode === 'off') {
      return next(e)
    }

    let context: readonly string[] | undefined
    try {
      const origin = e.origin.kind
      if (isPersonOrigin(origin)) {
        const command = slashCommandOf(e.text)
        if (command !== null) {
          state.workflow = isShadowOnlyWorkflow(command) ? command : null
        }
        if (e.text.trim().length >= MIN_PROMPT_LENGTH) {
          state.goal = goalExcerpt(e.text)
        }
      }

      if (origin === 'peer' && isHandbackMessage(e.text) && state.pendingHandbacks.length > 0) {
        const decided = await routeHandback($, e.text)
        if (decided !== undefined) {
          context = [...(e.context ?? []), advisoryText(decided.decision)]
        }
      }

      const gate = promptGate(e.text, origin)
      if (gate.action === 'forced') {
        await record($, await nextId($), { event: 'user_prompt', ...baseInput() }, gate.why, 'policy', null)
      } else if (gate.action === 'classify') {
        const id = await nextId($)
        const input: RoutingInput = { event: 'user_prompt', ...baseInput() }
        state.awaiting = id
        if (isShadowOnly()) {
          detach($, id, input, 'prompt')
        } else {
          const result = await runDecision($, id, input, 'prompt')
          if (isAdvisable(result)) {
            context = [...(e.context ?? []), advisoryText(result.decision)]
          }
        }
      }
    } catch {
      // Fall through: the prompt goes on untouched.
    }

    return next(context === undefined ? e : { ...e, context })
  })

  on('turn.start', ($, e, next) => {
    state.turnId = e.turnId
    state.toolResultCalls = 0
    state.retryCount = 0
    state.askedAfterText = false
    if (e.agentId === undefined) {
      state.hasSkillRunThisTurn = state.isSkillTurnPending;
      state.isSkillTurnPending = false;
    }

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    // Noted whatever the routing mode: the next-command check reads it at the stop.
    if (e.agentId === undefined && e.tool === 'Skill' && isPluginCommandName(viewOf(e).skill)) {
      state.hasSkillRunThisTurn = true;
    }

    if (state.config.mode === 'off' || e.agentId !== undefined) {
      return next(e)
    }

    const view = viewOf(e)
    try {
      noteAction($, actionLabel(view))
      if (view.tool === 'Skill' && isShadowOnlyWorkflow(view.skill)) {
        state.workflow = view.skill ?? null
      }
    } catch {
      // Observation only.
    }

    const ran = await next(e)

    try {
      const result = { isDenied: ran.deny !== undefined, isError: ran.isError === true, text: resultText(ran) }
      state.retryCount = result.isError ? state.retryCount + 1 : 0
      state.recentActions = pushRecentAction(state.recentActions, `${actionLabel(view)}${result.isError ? ' (error)' : ''}`)

      const stubAgentId = view.tool === 'Agent' ? handbackAgentId(result.text) : undefined
      if (stubAgentId !== undefined) {
        state.pendingHandbacks = withPendingHandback(state.pendingHandbacks, { agentId: stubAgentId, view })
      }

      if (isForcedPrimarySkill(state.workflow)) {
        return ran
      }
      const gate = toolResultGate(view, result)
      if (gate.action !== 'classify' || state.toolResultCalls >= TOOL_RESULT_CALLS_PER_TURN) {
        return ran
      }

      const decided = await routeToolResult($, view, gate, result.text)
      if (decided !== undefined && ran.deny === undefined) {
        return { ...ran, context: [...(ran.context ?? []), advisoryText(decided.decision)] } as ToolCallResult
      }
    } catch {
      // Fall through with the tool's own result.
    }

    return ran
  })

  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) {
      state.currentModel = e.model
    }

    const result = yield* next(e)

    try {
      // The guard's deterministic half: a question asked with the tool after
      // the text covers that text; any later text uncovers it again.
      if (e.agentId === undefined) {
        if (result.toolUses.some(use => use.name === 'AskUserQuestion')) {
          state.askedAfterText = true
        } else if (result.answer.trim() !== '') {
          state.askedAfterText = false
        }
      }
      if (state.config.mode === 'off') {
        return result
      }
      if (e.agentId === undefined) {
        state.steps.main_requests = (state.steps.main_requests ?? 0) + 1
        state.steps.main_input_tokens = (state.steps.main_input_tokens ?? 0) + (result.usage?.input_tokens ?? 0)
        state.steps.main_cache_read_tokens =
          (state.steps.main_cache_read_tokens ?? 0) + (result.usage?.cache_read_input_tokens ?? 0)
      } else {
        state.steps.subagent_requests = (state.steps.subagent_requests ?? 0) + 1
      }
    } catch {
      // Observation only.
    }

    return result
  })

  on('turn.complete', async ($, e, next) => {
    if (state.config.mode === 'off' || e.agentId !== undefined) {
      return next(e)
    }

    try {
      noteAction($, TURN_END_ACTION)
      const steps = { ...state.steps, turns: 1 }
      state.steps = {}
      await addSteps($, steps)
    } catch {
      // Observation only.
    }

    return next(e)
  })

  // The turn-ending guard. It replaces the earlier stop hook script in the settings
  // and blocks a stop in the same two cases: a prose question, and a
  // declaration with nothing in flight to wake the session. The settings
  // hooks beneath (notify, auto commit) run while the classifier works.
  //
  // The same stop checks the next-command form (the command-buttons pack's
  // rule), on its own setting, so a reply whose recommendation the buttons
  // cannot read is sent back once too.
  on('classic.Stop', async ($, e, next) => {
    const text = e.last_assistant_message ?? ''
    const isOwnFirstStop = (
      !e.stop_hook_active &&
      e.agent_id === undefined &&
      !state.askedAfterText &&
      text.trim() !== ''
    );
    const isJudged = state.config.guard && isOwnFirstStop

    // A reply that ends with the next-command block is judged by the sentence
    // before the block: the block's heading is no sentence of the reply.
    const recommendation = (isOwnFirstStop ? findRecommendation(text) : null);
    const endsWithRecommendation = (recommendation !== null && recommendation.isAtEnd);

    let judging: Promise<{ verdict: GuardVerdict; sentence: string } | null> = Promise.resolve(null)
    if (isJudged) {
      const input = closingInput(recommendation !== null && endsWithRecommendation ? recommendation.textBefore : text)
      if (input.closing_sentence !== '') {
        const wake = hasWakeSource(e.background_tasks, e.session_crons)
        judging = judgeClosing($, input, wake, endsWithRecommendation)
          .then(verdict => ({ verdict, sentence: input.closing_sentence }))
          .catch(() => null)
      }
    }

    const checking = (isOwnFirstStop ? checkNextCommands($, text) : Promise.resolve(undefined));

    // The hooks beneath always run: answering without them would skip the
    // notification, the auto commit and the other packs' stop guards.
    const below = await next(e)
    const judged = await judging
    const recommendationBlock = await checking
    const turnEndingBlock = (
      judged === null || judged.verdict.block === null ?
      undefined :
      blockMessage(judged.verdict.block, judged.sentence, endsWithRecommendation)
    );
    const ownBlock = combinedBlock(turnEndingBlock, recommendationBlock);
    if (ownBlock === undefined) {
      return below
    }

    // A stop the hooks beneath also refuse is answered once, with every reason.
    return { ...below, block: combinedBlock(below.block, ownBlock) }
  })

  on('command.run', { command: 'lr-guard' }, async ($, e) => {
    // Start from the shared file so one change does not undo another made elsewhere.
    await refreshConfig($);
    const wanted = e.args.trim()
    if (wanted === 'on' || wanted === 'off') {
      state.config = { ...state.config, guard: wanted === 'on' }
      await saveConfig($, state.config)
      showIdle($)

      return { text: `Turn-ending guard: ${wanted}` }
    }
    if (wanted === 'reset') {
      await serialized(async () => {
        await $.store.delete(GUARD_KEY);
        await $.store.delete(NEXT_COMMANDS_KEY);
      });

      return { text: 'Turn-ending guard records cleared.' }
    }

    return {
      text: [
        `Turn-ending guard: ${state.config.guard ? 'on' : 'off'} (classifier: ${state.config.provider}, fallback: original regexes)`,
        formatGuardStats(parseGuardRecords(await $.store.get(GUARD_KEY))),
        '',
        formatNextCommandStats(
          state.config.guardOptions.nextCommands,
          parseNextCommandRecords(await $.store.get(NEXT_COMMANDS_KEY)),
        ),
      ].join('\n'),
    }
  })

  on('command.run', { command: 'lr-status' }, async $ => {
    await refreshConfig($);
    const records = await loadRecords($)
    const last = records.at(-1)

    return {
      text: [
        `Mode: ${state.config.mode}`,
        `Provider: ${state.config.provider} (available: ${providerIds().join(', ')})`,
        `Active workflow: ${state.workflow ?? '-'}${isShadowOnlyWorkflow(state.workflow) ? ' (shadow-only)' : ''}`,
        `Records: ${records.length}`,
        last === undefined
          ? 'Last: -'
          : `Last: ${last.route} ${last.confidence.toFixed(2)} (${last.reason_code}, ${last.outcome}) ${last.latency_ms}ms`,
      ].join('\n'),
    }
  })

  on('command.run', { command: 'lr-mode' }, async ($, e) => {
    // Start from the shared file so one change does not undo another made elsewhere.
    await refreshConfig($);
    const wanted = e.args.trim()
    if (wanted === '') {
      return { text: `Mode: ${state.config.mode} (choose one of ${MODES.join(', ')})` }
    }
    if (!isMode(wanted)) {
      return { text: `Unknown mode "${wanted}". Choose one of ${MODES.join(', ')}.` }
    }
    state.config = { ...state.config, mode: wanted }
    await saveConfig($, state.config)
    showIdle($)

    return { text: `Lightweight Router mode: ${wanted}` }
  })

  on('command.run', { command: 'lr-provider' }, async ($, e) => {
    // Start from the shared file so one change does not undo another made elsewhere.
    await refreshConfig($);
    const wanted = e.args.trim()
    if (wanted === '') {
      return { text: `Provider: ${state.config.provider} (choose one of ${providerIds().join(', ')})` }
    }
    if (resolveProvider(wanted) === undefined) {
      return { text: `Unknown provider "${wanted}". Choose one of ${providerIds().join(', ')}.` }
    }
    state.config = { ...state.config, provider: wanted }
    await saveConfig($, state.config)
    cache.clear()
    showIdle($)

    return { text: `Lightweight Router provider: ${wanted}` }
  })

  on('command.run', { command: 'lr-stats' }, async $ => ({
    text: formatStats(await loadRecords($), parseSteps(await $.store.get(STEPS_KEY))),
  }))

  on('command.run', { command: 'lr-reset-stats' }, async $ => {
    await resetMetrics($)
    cache.clear()
    state.writtenIds.clear()
    state.earlyActions.clear()
    state.awaiting = null

    return { text: 'Lightweight Router metrics cleared.' }
  })

  on('command.run', { command: 'lr-last' }, async $ => {
    const last = (await loadRecords($)).at(-1)

    return { text: last === undefined ? 'No recommendation recorded yet.' : formatRecord(last) }
  })
}
