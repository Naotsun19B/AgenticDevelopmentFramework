import type { PluginServerContext } from '@getpaseo/plugin/server';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { aiWorkPresence, documentRead, featuresWatch, qaSearch, qaWatch } from './shared/contracts';
import { readDocument } from './server/document-reader';
import { watchFeatures, watchQa } from './server/features-watcher';
import { searchQa } from './server/qa-searcher';
import { QA_LOG_FOLDERS } from './server/snapshot-reader';
import { registerQuestionBackground } from './server/vendored-modules/question-background/background-service';

/**
 * Serves the Features panel and the Q&A panel from the daemon: the snapshot and
 * Q&A log streams, the document reader, the Q&A search and the question background
 * view. Each subscription closes its own watchers when the panel releases it, so
 * there is nothing left to clean up here.
 */
export default function contribute(server: PluginServerContext): () => void {
  server.handle(featuresWatch, watchFeatures);
  server.handle(qaWatch, watchQa);
  server.handle(documentRead, readDocument);
  server.handle(qaSearch, searchQa);
  server.handle(aiWorkPresence, ({ directories }) => ({
    withAiWork: directories.filter((directory) => existsSync(join(directory, '.ai-work'))),
    withQaLog: directories.filter((directory) => QA_LOG_FOLDERS.some((folder) => existsSync(join(directory, folder)))),
  }));
  registerQuestionBackground(server);
  return () => {};
}
