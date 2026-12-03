// The routing question under the local id.
//
// The turn-ending classifier on the local model is the pack's
// (core/local-classifier.ts). The routing question stays with Haiku under this
// id. Sent to the local model with the Haiku prompt, it wrote JSON until the
// token cap (so every reply failed to parse), invented signal names, and held
// the GPU for about 1.5 s per prompt, delaying a turn-ending check that arrived
// meanwhile. Routing on a local model needs its own schema-constrained request
// and an evaluation first.

import type { DecisionProvider } from './decision-provider';
import { haikuProvider } from './haiku-provider';
import { LOCAL_CLASSIFIER_ID } from './vendored-modules/lightweight-router/local-classifier';

/** The routing question under the local id: answered by Haiku until a local routing request is evaluated. */
export const localProvider: DecisionProvider = {
  id: LOCAL_CLASSIFIER_ID,
  // Shown on the routing status line and in records, so they do not claim the local model answered.
  label: 'local(haiku)',

  request(input, context) {
    return haikuProvider.request(input, context);
  },

  interpret(reply) {
    return haikuProvider.interpret(reply);
  },
};
