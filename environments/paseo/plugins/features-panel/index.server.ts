import type { PluginServerContext } from '@getpaseo/plugin/server';

import {
  documentRead,
  featuresWatch,
  itemRange,
  newChatDefaultRead,
  qaSearch,
  qaWatch,
  stageApproval,
} from './shared/contracts';
import { AI_WORK_PARSER } from './server/ai-work-parser';
import { readDocument } from './server/document-reader';
import { readItemRange } from './server/item-range';
import { watchFeatures, watchQa } from './server/features-watcher';
import { searchQa } from './server/qa-searcher';
import { startSettingsService } from './server/settings-watch';
import { newChatDefaultForStart } from './server/vendored-modules/new-chat-defaults/store';
import { registerQuestionBackground } from './server/vendored-modules/question-background/background-service';

/**
 * Serves the Features panel and the Q&A panel from the daemon: the snapshot and
 * Q&A log streams, the document reader, the Q&A search, the question background
 * view and the person's choices for the panels and for a new chat. Each subscription closes its own
 * watchers when the panel releases it; what is left to clean up is the watch of
 * the settings file.
 */
export default function contribute(server: PluginServerContext): () => void {
  server.handle(featuresWatch, watchFeatures);
  server.handle(stageApproval, ({ directory, revision, shouldAdvance }) => {
    AI_WORK_PARSER.setStageApproval(directory, revision, shouldAdvance);
    return true;
  });
  server.handle(qaWatch, watchQa);
  server.handle(documentRead, readDocument);
  server.handle(itemRange, readItemRange);
  server.handle(qaSearch, searchQa);
  server.handle(newChatDefaultRead, ({ provider }) => newChatDefaultForStart(provider));
  registerQuestionBackground(server);
  return startSettingsService(server);
}
