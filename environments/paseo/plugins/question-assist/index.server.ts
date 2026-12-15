import type { PluginServerContext } from '@getpaseo/plugin/server';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { findAnswers } from './shared/antigravity';
import { baseProviderId } from './shared/vendored-modules/provider-aliases/providers';
import { readAntigravityAnswers } from './shared/contracts';
import { logFileName } from './server/vendored-modules/question-assist/qa-log';
import { registerPendingQuestions } from './server/pending-questions';
import { registerQuestionBackground } from './server/vendored-modules/question-background/background-service';

/**
 * Serves the question pill: the list of agents waiting on a question, and the
 * background view's reads and model calls.
 * Paseo removes the hooks and handlers when the plugin stops, so there is
 * nothing left to clean up here.
 */
export default function contribute(server: PluginServerContext): () => void {
  registerPendingQuestions(server);
  registerQuestionBackground(server);
  server.handle(readAntigravityAnswers, async ({ agentId, callId }, { paseo }) => {
    const handle = paseo.agents.ref(agentId);
    const agent = handle.current() ?? (await handle.refresh())?.agent;
    if (!agent || baseProviderId(agent.provider) !== 'antigravity') {
      return null;
    }

    // The permission can have opened on a different day than the completed timeline item.
    const folder = path.join(agent.cwd, '.agents', 'question-assist', 'log');
    const suffix = logFileName(Date.now(), agentId).slice(10);
    const files = await readdir(folder).catch(() => []);
    for (const file of files.filter((name) => name.endsWith(suffix)).sort().reverse()) {
      const content = await readFile(path.join(folder, file), 'utf8').catch(() => '');
      const answers = findAnswers(content.split('\n'), agentId, callId);
      if (answers !== null) {
        return answers;
      }
    }

    return null;
  });
  return () => {};
}
