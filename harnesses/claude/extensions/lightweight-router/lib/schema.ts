// Routing decision schema shared by every decision provider.
// A provider may produce the decision however it likes (JSON text, a label
// distribution, ...), but the router only ever accepts a value that passes
// validateDecision(). Anything else falls back to PRIMARY.

export const SCHEMA_VERSION = 1

export const ROUTES = [
  'PRIMARY',
  'READ_ONLY_INSPECTION',
  'SOURCE_EXPLORER_CANDIDATE',
  'IMPL_WORKER_CANDIDATE',
  'VERIFY_CANDIDATE',
  'USER_DECISION_CANDIDATE',
  'NO_ACTION',
] as const

export type Route = (typeof ROUTES)[number]

export const REASON_CODES = [
  'REQUIRES_DESIGN',
  'REQUIRES_ARCHITECTURE',
  'DURABLE_PROJECT_DECISION',
  'USER_VALUE_JUDGMENT',
  'MULTI_FILE_ENGINE_RESEARCH',
  'SIMPLE_FACT_LOOKUP',
  'IMPLEMENTATION_READY',
  'BUILD_FAILURE_SOURCE',
  'BUILD_FAILURE_LINK',
  'BUILD_FAILURE_ENVIRONMENT',
  'TEST_FAILURE',
  'TOOL_FAILURE',
  'WORKER_COMPLETE',
  'WORKER_INCOMPLETE',
  'WORKER_NEEDS_DECISION',
  'AMBIGUOUS',
  'UNKNOWN',
] as const

export type ReasonCode = (typeof REASON_CODES)[number]

export const SIGNAL_KEYS = [
  'requires_design',
  'requires_durable_decision',
  'requires_user_value_judgment',
  'requires_engine_source',
  'likely_environment_issue',
  'reversible',
] as const

export type SignalKey = (typeof SIGNAL_KEYS)[number]

export type Signals = Partial<Record<SignalKey, boolean>>

export type RouteDecision = {
  schema_version: typeof SCHEMA_VERSION
  route: Route
  confidence: number
  reason_code: ReasonCode
  signals: Signals
}

export type ParseError =
  | 'invalid-json'
  | 'schema-mismatch'
  | 'version-mismatch'
  | 'unknown-route'
  | 'unknown-reason'
  | 'confidence-missing'
  | 'confidence-range'

export type ParseResult =
  | { ok: true; decision: RouteDecision }
  | { ok: false; error: ParseError }

export const CONFIDENCE_HIGH = 0.95
export const CONFIDENCE_MEDIUM = 0.8

export type ConfidenceBand = 'high' | 'medium' | 'low'

export const confidenceBand = (confidence: number): ConfidenceBand =>
  confidence >= CONFIDENCE_HIGH
    ? 'high'
    : confidence >= CONFIDENCE_MEDIUM
      ? 'medium'
      : 'low'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isMember = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (list as readonly string[]).includes(value)

export const validateDecision = (value: unknown): ParseResult => {
  if (!isRecord(value)) {
    return { ok: false, error: 'schema-mismatch' }
  }
  if (value.schema_version !== SCHEMA_VERSION) {
    return { ok: false, error: 'version-mismatch' }
  }
  if (!isMember(ROUTES, value.route)) {
    return { ok: false, error: 'unknown-route' }
  }
  if (!isMember(REASON_CODES, value.reason_code)) {
    return { ok: false, error: 'unknown-reason' }
  }
  if (typeof value.confidence !== 'number' || Number.isNaN(value.confidence)) {
    return { ok: false, error: 'confidence-missing' }
  }
  if (value.confidence < 0 || value.confidence > 1) {
    return { ok: false, error: 'confidence-range' }
  }

  const signals: Signals = {}
  if (value.signals !== undefined) {
    if (!isRecord(value.signals)) {
      return { ok: false, error: 'schema-mismatch' }
    }
    for (const key of SIGNAL_KEYS) {
      const flag = value.signals[key]
      if (flag === undefined) {
        continue
      }
      if (typeof flag !== 'boolean') {
        return { ok: false, error: 'schema-mismatch' }
      }
      signals[key] = flag
    }
  }

  return {
    ok: true,
    decision: {
      schema_version: SCHEMA_VERSION,
      route: value.route,
      confidence: value.confidence,
      reason_code: value.reason_code,
      signals,
    },
  }
}

// Accepts a bare JSON object, optionally wrapped in a code fence or prose.
export const parseDecisionText = (text: string): ParseResult => {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) {
    return { ok: false, error: 'invalid-json' }
  }

  let value: unknown
  try {
    value = JSON.parse(text.slice(start, end + 1))
  } catch {
    return { ok: false, error: 'invalid-json' }
  }

  return validateDecision(value)
}

// The decision every failure path resolves to.
export const primaryFallback = (): RouteDecision => ({
  schema_version: SCHEMA_VERSION,
  route: 'PRIMARY',
  confidence: 0,
  reason_code: 'UNKNOWN',
  signals: {},
})
