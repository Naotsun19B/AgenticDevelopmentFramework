// The contract between the router and whoever makes the lightweight decision.
//
// A provider is a pure codec: it turns a RoutingInput into a transport
// request, and the transport's reply into a ProviderOutcome. The hooks module
// owns every transport (the engine's `$` cannot cross a module boundary), so
// a provider never touches the network, the model or the store itself, and
// the router never knows which model or service sits behind a provider.
//
// Adding a provider (Jev, a decisions API, ...):
//   1. implement DecisionProvider in its own file, picking a transport kind
//      ('model' for a Claude model, 'http' for an external service)
//   2. map its native reply onto RouteDecision; validateDecision() in
//      schema.ts is the gate (a label distribution maps to the argmax route
//      and its probability as confidence)
//   3. list it in providers.ts; for 'http' with a key, add its variable to
//      readCredential() in hooks/register.ts (env names must be literals)
// Every failure must come back as { ok: false }; the router turns it into
// PRIMARY.

import type { ParseError, RouteDecision } from './schema'
import type { RoutingInput } from './snapshot'
import type { ClosingDecision, ClosingInput } from './turn-ending'

export type ProviderUsage = {
  input_tokens: number
  output_tokens: number
}

export type ProviderFailure =
  | ParseError
  | 'timeout'
  | 'unavailable'
  | 'api-error'
  | 'http-error'
  | 'empty-reply'
  | 'not-configured'
  | 'not-implemented'
  | 'exception'

export type ProviderOutcome =
  | { ok: true; decision: RouteDecision; usage?: ProviderUsage }
  | { ok: false; failure: ProviderFailure; usage?: ProviderUsage }

export type ModelEffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

// What the hooks module runs on a provider's behalf.
export type TransportRequest =
  | {
      kind: 'model'
      model: string
      system: string
      prompt: string
      maxTokens: number
      effort?: ModelEffortLevel
    }
  | {
      kind: 'http'
      url: string
      method: 'POST' | 'GET'
      headers: Record<string, string>
      body?: string
    }
  // The provider cannot run now (not implemented, no credential, ...).
  | { kind: 'none'; failure: ProviderFailure }

// What the transport came back with. A transport that failed before any
// reply (timeout, refused request) is reported as 'failed'.
export type TransportReply =
  | { kind: 'model'; text: string; usage: ProviderUsage }
  | { kind: 'http'; status: number; ok: boolean; text: string }
  | { kind: 'failed'; failure: ProviderFailure; usage?: ProviderUsage }

export type ProviderContext = {
  // The value of the provider's credentialEnv variable, when it declares one.
  credential?: string
}

// The turn-ending guard's question (turn-ending.ts): what kind of sentence
// closes the turn. Same transports, same failure rules; a failure makes the
// guard fall back to the original regexes.
export type ClosingOutcome =
  | { ok: true; decision: ClosingDecision; usage?: ProviderUsage }
  | { ok: false; failure: ProviderFailure; usage?: ProviderUsage }

export interface ClosingClassifier {
  readonly id: string
  readonly credentialEnv?: string
  // The confidence below which the guard ignores this classifier's label and
  // the regexes decide; CLOSING_CONFIDENCE_MIN when absent. A classifier whose
  // confidence is a calibrated probability can ask for a different floor.
  readonly confidenceMin?: number
  request(input: ClosingInput, context: ProviderContext): TransportRequest
  interpret(reply: Exclude<TransportReply, { kind: 'failed' }>): ClosingOutcome
}

export interface DecisionProvider {
  // Stable id used in settings, metrics and the status line.
  readonly id: string

  /**
   * The name the routing status line and records show instead of the id, for a
   * provider that hands the routing question to another model.
   */
  readonly label?: string;

  // The environment variable holding this provider's key, if any.
  readonly credentialEnv?: string
  request(input: RoutingInput, context: ProviderContext): TransportRequest
  interpret(reply: Exclude<TransportReply, { kind: 'failed' }>): ProviderOutcome
}
