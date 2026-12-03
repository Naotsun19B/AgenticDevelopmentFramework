// Local metrics kept in $.store. Only labels, numbers and short action names
// are kept; prompts and tool output never are. Pure: the hooks
// module does the store reads and writes.

import type { Mode } from './config'
import type { ProviderFailure } from './decision-provider'
import { matchesRoute } from './routing-policy'
import { confidenceBand, type ReasonCode, type Route, ROUTES } from './schema'
import type { RoutingEvent } from './snapshot'
import type { RecommendationViolationKind } from './vendored-modules/command-buttons/command-lines';
import type { NextCommandCheck } from './vendored-modules/lightweight-router/guard-settings';
import type { ClosingKind, GuardBlock, RegexVerdict } from './vendored-modules/lightweight-router/turn-ending'

export type DecisionOutcome = 'decided' | 'fallback' | 'forced' | 'cached'

export type DecisionRecord = {
  id: string
  timestamp: string
  turn_id: string | null
  event: RoutingEvent
  trigger: string
  mode: Mode
  provider: string
  route: Route
  confidence: number
  reason_code: ReasonCode
  outcome: DecisionOutcome
  failure?: ProviderFailure
  latency_ms: number
  input_tokens: number
  output_tokens: number
  actual_next_action: string | null
  matched: boolean | null
}

export type StepCounters = {
  turns: number
  main_requests: number
  subagent_requests: number
  main_input_tokens: number
  main_cache_read_tokens: number
}

// $.store keys; the hooks module does the reads and writes.
export const RECORDS_KEY = 'records'
export const STEPS_KEY = 'steps'
export const RECORD_LIMIT = 500

const EMPTY_STEPS: StepCounters = {
  turns: 0,
  main_requests: 0,
  subagent_requests: 0,
  main_input_tokens: 0,
  main_cache_read_tokens: 0,
}

export const parseRecords = (stored: unknown): DecisionRecord[] =>
  Array.isArray(stored) ? (stored as DecisionRecord[]) : []

export const withRecord = (records: readonly DecisionRecord[], record: DecisionRecord): DecisionRecord[] =>
  [...records, record].slice(-RECORD_LIMIT)

// Fills in what the primary did next; a record already resolved is kept.
export const withNextAction = (records: readonly DecisionRecord[], id: string, action: string): DecisionRecord[] =>
  records.map(record =>
    record.id === id && record.actual_next_action === null
      ? { ...record, actual_next_action: action, matched: matchesRoute(record.route, action) }
      : record,
  )

export const parseSteps = (stored: unknown): StepCounters =>
  typeof stored === 'object' && stored !== null
    ? { ...EMPTY_STEPS, ...(stored as Partial<StepCounters>) }
    : { ...EMPTY_STEPS }

export const withSteps = (steps: StepCounters, delta: Partial<StepCounters>): StepCounters => {
  const next: StepCounters = { ...steps }
  for (const key of Object.keys(delta) as (keyof StepCounters)[]) {
    next[key] = steps[key] + (delta[key] ?? 0)
  }

  return next
}

const PARSE_FAILURES: ReadonlySet<string> = new Set([
  'invalid-json',
  'schema-mismatch',
  'version-mismatch',
  'unknown-route',
  'unknown-reason',
  'confidence-missing',
  'confidence-range',
])

const percent = (part: number, whole: number): string => (whole === 0 ? '-' : `${Math.round((part / whole) * 100)}%`)

const percentile = (values: readonly number[], p: number): number => {
  if (values.length === 0) {
    return 0
  }
  const sorted = [...values].sort((a, b) => a - b)

  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0
}

export const formatStats = (records: readonly DecisionRecord[], steps: StepCounters): string => {
  const called = records.filter(r => r.outcome === 'decided' || r.outcome === 'fallback')
  const decided = records.filter(r => r.outcome === 'decided')
  const fallbacks = records.filter(r => r.outcome === 'fallback')
  const parseFailures = fallbacks.filter(r => r.failure !== undefined && PARSE_FAILURES.has(r.failure))
  const latencies = called.map(r => r.latency_ms)
  const avgLatency = latencies.length === 0 ? 0 : Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
  const judged = records.filter(r => r.matched !== null)
  const matched = judged.filter(r => r.matched === true)
  const turns = new Set(called.map(r => r.turn_id ?? r.id)).size
  const inputTokens = called.reduce((sum, r) => sum + r.input_tokens, 0)
  const outputTokens = called.reduce((sum, r) => sum + r.output_tokens, 0)
  const failureKinds = new Map<string, number>()
  for (const r of fallbacks) {
    failureKinds.set(r.failure ?? 'unknown', (failureKinds.get(r.failure ?? 'unknown') ?? 0) + 1)
  }

  const lines = [
    `Records: ${records.length} (provider calls ${called.length}, cached ${records.filter(r => r.outcome === 'cached').length}, forced ${records.filter(r => r.outcome === 'forced').length})`,
    `Latency: avg ${avgLatency} ms / p95 ${percentile(latencies, 95)} ms`,
    `Fallback to PRIMARY: ${percent(fallbacks.length, called.length)} (parse ${percent(parseFailures.length, called.length)})${
      failureKinds.size > 0 ? ` [${[...failureKinds].map(([k, n]) => `${k}:${n}`).join(', ')}]` : ''
    }`,
    `PRIMARY share: ${percent(records.filter(r => r.route === 'PRIMARY').length, records.length)}`,
    `High confidence: ${percent(decided.filter(r => confidenceBand(r.confidence) === 'high').length, decided.length)} of answered`,
    `Next-action match: ${percent(matched.length, judged.length)} (${matched.length}/${judged.length} observable)`,
    `Provider calls per turn: ${turns === 0 ? '-' : (called.length / turns).toFixed(2)}`,
    `Router tokens: in ${inputTokens} / out ${outputTokens}`,
    `Primary steps: ${steps.main_requests} requests over ${steps.turns} turns (subagent ${steps.subagent_requests}), cache read ${steps.main_cache_read_tokens}`,
    '',
    'By route (answered: high-conf / match):',
  ]
  for (const route of ROUTES) {
    const rows = decided.filter(r => r.route === route)
    if (rows.length === 0) {
      continue
    }
    const rowJudged = rows.filter(r => r.matched !== null)
    lines.push(
      `  ${route}: ${rows.length} (high ${percent(rows.filter(r => confidenceBand(r.confidence) === 'high').length, rows.length)}, match ${percent(
        rowJudged.filter(r => r.matched === true).length,
        rowJudged.length,
      )})`,
    )
  }

  return lines.join('\n')
}

// ---- turn-ending guard ----

export const GUARD_KEY = 'guard'
const GUARD_LIMIT = 500

export type GuardRecord = {
  timestamp: string
  provider: string
  // The classifier's label, or null when it failed.
  kind: ClosingKind | null
  confidence: number | null
  failure?: ProviderFailure
  latency_ms: number
  source: 'model' | 'regex'
  regex: RegexVerdict
  // What the guard did, and what the original script would have done.
  block: GuardBlock | null
  regex_block: GuardBlock | null
  has_wake_source: boolean
  // Kept only when the two disagree, so the cases can be reviewed by hand.
  sentence?: string
  // Set when the reply ended with the next-command block, so the sentence judged
  // was the one before it and a declaration was let through.
  ends_with_recommendation?: true
}

export const parseGuardRecords = (stored: unknown): GuardRecord[] =>
  Array.isArray(stored) ? (stored as GuardRecord[]) : []

export const withGuardRecord = (records: readonly GuardRecord[], record: GuardRecord): GuardRecord[] =>
  [...records, record].slice(-GUARD_LIMIT)

const blockLabel = (block: GuardBlock | null): string => block ?? 'pass'

export const formatGuardStats = (records: readonly GuardRecord[]): string => {
  const byModel = records.filter(r => r.source === 'model')
  const disagreements = records.filter(r => r.block !== r.regex_block)
  const latencies = records.filter(r => r.kind !== null || r.failure !== undefined).map(r => r.latency_ms)
  const avg = latencies.length === 0 ? 0 : Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)

  const lines = [
    `Stops judged: ${records.length} (classifier decided ${byModel.length}, regex fallback ${records.length - byModel.length})`,
    `Blocked: ask ${records.filter(r => r.block === 'ask').length}, declare ${records.filter(r => r.block === 'declare').length}`,
    `Original script would have blocked: ask ${records.filter(r => r.regex_block === 'ask').length}, declare ${
      records.filter(r => r.regex_block === 'declare').length
    }`,
    `Disagreements with the script: ${disagreements.length}`,
    `Classifier latency: avg ${avg} ms / p95 ${percentile(latencies, 95)} ms`,
  ]
  if (disagreements.length > 0) {
    lines.push('', 'Recent disagreements (guard / script):')
    for (const r of disagreements.slice(-8)) {
      lines.push(`  ${blockLabel(r.block)} / ${blockLabel(r.regex_block)}  ${r.kind ?? r.failure ?? '?'}  「${r.sentence ?? ''}」`)
    }
  }

  return lines.join('\n')
}

// ---- next-command form ----

/** The store key of the records of replies that broke the next-command form. */
export const NEXT_COMMANDS_KEY = 'next-commands';

/** How many of those records are kept, the newest. */
const NEXT_COMMANDS_LIMIT = 200;

/** One reply that broke the next-command form. Its text is never kept. */
export interface NextCommandRecord {
  /** When the stop came, as an ISO time. */
  timestamp: string;

  /** How the reply broke the form. */
  violation: RecommendationViolationKind;

  /** What the check was set to do, and so did: record only, or also send the reply back. */
  action: Exclude<NextCommandCheck, 'off'>;

  /** Whether a plugin's skill ran in the turn. */
  is_skill_turn: boolean;
}

/** The records held under the key, or none when the stored value is not a list. */
export function parseNextCommandRecords(stored: unknown): NextCommandRecord[] {
  return (Array.isArray(stored) ? (stored as NextCommandRecord[]) : []);
}

/** The records with one more, the oldest dropped past the limit. */
export function withNextCommandRecord(
  records: readonly NextCommandRecord[],
  record: NextCommandRecord,
): NextCommandRecord[] {
  return [...records, record].slice(-NEXT_COMMANDS_LIMIT);
}

/** The lines `/lr-guard` shows about the next-command check. */
export function formatNextCommandStats(check: NextCommandCheck, records: readonly NextCommandRecord[]): string {
  const countOf = (violation: RecommendationViolationKind): number => (
    records.filter((record) => record.violation === violation).length
  );
  const sentBackCount = records.filter((record) => record.action === 'block').length;

  return [
    `Next-command check: ${check}`,
    `Replies that broke the form: ${records.length} (broken block ${countOf('broken-block')}, ` +
    `recommended in prose ${countOf('prose-recommendation')}; sent back ${sentBackCount})`,
  ].join('\n');
}

export const formatRecord =(record: DecisionRecord): string =>
  [
    `Event: ${record.event === 'user_prompt' ? 'User prompt' : `Tool result (${record.trigger})`}`,
    `Recommendation: ${record.route}`,
    `Confidence: ${record.confidence.toFixed(2)}`,
    `Reason: ${record.reason_code}`,
    `Outcome: ${record.outcome}${record.failure !== undefined ? ` (${record.failure})` : ''}`,
    `Provider: ${record.provider}`,
    `Latency: ${record.latency_ms} ms`,
    `Mode: ${record.mode}`,
    `Actual next action: ${record.actual_next_action ?? '(pending)'}${record.matched === null ? '' : record.matched ? ' — matched' : ' — differed'}`,
  ].join('\n')
