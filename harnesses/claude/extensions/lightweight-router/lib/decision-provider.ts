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

import type {
  AnsweredReply,
  ClassifierFailure,
  ProviderContext,
  ProviderUsage,
  TransportRequest,
} from './vendored-modules/lightweight-router/closing-classifier';
import type { ParseError, RouteDecision } from './schema'
import type { RoutingInput } from './snapshot'

// The transports, their replies and the turn-ending classifier's contract are
// the pack's (core/closing-classifier.ts); the routing question uses the same
// transports, so they are passed on from here under the names this folder uses.
export type {
  ClosingClassifier,
  ClosingOutcome,
  ModelEffortLevel,
  ProviderContext,
  ProviderUsage,
  TransportReply,
  TransportRequest,
} from './vendored-modules/lightweight-router/closing-classifier';

/** Why a provider gave no decision. The routing schema's parse errors are the classifier's. */
export type ProviderFailure = ClassifierFailure | ParseError;

export type ProviderOutcome =
  | { ok: true; decision: RouteDecision; usage?: ProviderUsage }
  | { ok: false; failure: ProviderFailure; usage?: ProviderUsage }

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
  interpret(reply: AnsweredReply): ProviderOutcome
}
