// The provider-agnostic part of a decision: the session cache, turning a
// transport reply into a guaranteed answer (any failure becomes PRIMARY), and
// the advisory text. Knows providers only through the DecisionProvider
// contract; the hooks module runs the transport in between.

import type { DecisionProvider, ProviderFailure, ProviderUsage, TransportReply } from './decision-provider'
import type { DecisionOutcome } from './metrics'
import { CONFIDENCE_MEDIUM, primaryFallback, type RouteDecision, validateDecision } from './schema'

export const DEFAULT_TIMEOUT_MS = 5000
export const CACHE_TTL_MS = 5 * 60 * 1000
const CACHE_LIMIT = 100

export type RouterResult = {
  decision: RouteDecision
  outcome: Exclude<DecisionOutcome, 'forced'>
  failure?: ProviderFailure
  latency_ms: number
  usage: ProviderUsage
}

export const NO_USAGE: ProviderUsage = { input_tokens: 0, output_tokens: 0 }

// Session-local only: project state changes, so nothing persists.
export class DecisionCache {
  private readonly entries = new Map<string, { at: number; decision: RouteDecision }>()

  get(key: string, now: number): RouteDecision | undefined {
    const entry = this.entries.get(key)
    if (entry === undefined || now - entry.at >= CACHE_TTL_MS) {
      return undefined
    }

    return entry.decision
  }

  set(key: string, decision: RouteDecision, now: number): void {
    for (const [old, entry] of this.entries) {
      if (now - entry.at >= CACHE_TTL_MS || this.entries.size >= CACHE_LIMIT) {
        this.entries.delete(old)
      }
    }
    this.entries.set(key, { at: now, decision })
  }

  clear(): void {
    this.entries.clear()
  }
}

export const cachedResult = (decision: RouteDecision): RouterResult => ({
  decision,
  outcome: 'cached',
  latency_ms: 0,
  usage: NO_USAGE,
})

// Never throws: a provider that misbehaves is a fallback like any other.
export const settle = (provider: DecisionProvider, reply: TransportReply, latency_ms: number): RouterResult => {
  let outcome
  if (reply.kind === 'failed') {
    outcome = { ok: false as const, failure: reply.failure, usage: reply.usage }
  } else {
    try {
      outcome = provider.interpret(reply)
    } catch {
      outcome = { ok: false as const, failure: 'exception' as const }
    }
  }

  if (outcome.ok) {
    // A provider's own parse is not trusted: the router's gate is the schema.
    const checked = validateDecision(outcome.decision)
    if (checked.ok) {
      return { decision: checked.decision, outcome: 'decided', latency_ms, usage: outcome.usage ?? NO_USAGE }
    }
    outcome = { ok: false as const, failure: checked.error, usage: outcome.usage }
  }

  return {
    decision: primaryFallback(),
    outcome: 'fallback',
    failure: outcome.failure,
    latency_ms,
    usage: outcome.usage ?? NO_USAGE,
  }
}

// Advisory is offered only for a confident, non-PRIMARY recommendation.
export const isAdvisable = (result: RouterResult): boolean =>
  result.outcome !== 'fallback' && result.decision.route !== 'PRIMARY' && result.decision.confidence >= CONFIDENCE_MEDIUM

export const advisoryText = (decision: RouteDecision): string =>
  [
    '[Lightweight Router advisory]',
    `route=${decision.route}`,
    `confidence=${decision.confidence.toFixed(2)}`,
    `reason=${decision.reason_code}`,
    'This is advisory only. Apply the project routing policy yourself.',
  ].join('\n')
