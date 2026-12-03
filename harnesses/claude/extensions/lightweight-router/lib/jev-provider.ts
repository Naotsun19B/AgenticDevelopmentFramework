// Placeholder for a Jev-backed decision provider.
//
// Jev answers a typed single-choice question with a probability per label.
// The intended shape is:
//   request  : an 'http' transport carrying only the RoutingInput snapshot
//              (never the transcript), keyed by JEV_API_KEY
//   question : route (ROUTES) and, if needed, reason_code (REASON_CODES)
//   interpret: route = the most probable label, confidence = its probability,
//              then validateDecision()
//
// The API's request/response format is still unconfirmed, so request()
// answers 'not-implemented' and the router falls back to PRIMARY. Selecting
// it with /lr-provider jev is safe and exercises the fallback path end to end.

import type { ClosingClassifier, DecisionProvider } from './decision-provider'

// The turn-ending question is shaped for Jev: a single choice over
// CLOSING_KINDS with probabilities.
export const jevClosing: ClosingClassifier = {
  id: 'jev',
  credentialEnv: 'JEV_API_KEY',

  request(_input, context) {
    if (context.credential === undefined || context.credential === '') {
      return { kind: 'none', failure: 'not-configured' }
    }

    return { kind: 'none', failure: 'not-implemented' }
  },

  interpret() {
    return { ok: false, failure: 'not-implemented' }
  },
}

export const jevProvider: DecisionProvider = {
  id: 'jev',
  credentialEnv: 'JEV_API_KEY',

  request(_input, context) {
    if (context.credential === undefined || context.credential === '') {
      return { kind: 'none', failure: 'not-configured' }
    }

    return { kind: 'none', failure: 'not-implemented' }
  },

  interpret() {
    return { ok: false, failure: 'not-implemented' }
  },
}
