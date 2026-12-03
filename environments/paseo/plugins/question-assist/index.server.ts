import type { PluginServerContext } from '@getpaseo/plugin/server';

import { registerPendingQuestions } from './server/pending-questions';
import { registerQuestionBackground } from './server/vendored-modules/question-background/background-service';

/**
 * Serves the question pill: the list of agents waiting on a question, and the
 * background view's reads and small-model calls. Paseo removes the hooks and
 * handlers when the plugin stops, so there is nothing left to clean up here.
 */
export default function contribute(server: PluginServerContext): () => void {
  registerPendingQuestions(server);
  registerQuestionBackground(server);
  return () => {};
}
