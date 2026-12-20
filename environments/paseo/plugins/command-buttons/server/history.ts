import type { PluginSubscriptionContext } from '@getpaseo/plugin/server';

import {
  type CommandCandidate,
  findRecommendation,
  formatCommandLine,
} from '../shared/vendored-modules/command-buttons/command-lines';

type PaseoClient = PluginSubscriptionContext['paseo'];

/** Read older pages only on a press. Never accept arbitrary command text from the client. */
export async function findHistoricalCandidate(
  timeline: ReturnType<PaseoClient['agents']['ref']>['timeline'],
  messageId: string | null,
  lines: readonly string[],
): Promise<CommandCandidate | undefined> {
  const limit = 100;
  let page = await timeline.refetch({ direction: 'tail', limit });
  while (!page.error && !page.staleCursor) {
    for (const { item } of page.entries) {
      // Providers may omit IDs. In that case only accept a complete matching batch
      // in an ID-less assistant reply, never a user message or an arbitrary line.
      if (item.type === 'assistant_message' && (item.messageId ?? null) === messageId) {
        const match = findRecommendation(item.text)?.candidates.find((candidate) => (
          candidate.steps.length === lines.length &&
          candidate.steps.every((step, index) => formatCommandLine(step) === lines[index])
        ));

        if (match || messageId !== null) {
          return match;
        }
      }
    }

    const cursor = page.startCursor;
    if (!page.hasOlder || !cursor) {
      break;
    }

    page = await timeline.refetch({ direction: 'before', cursor, limit });
    if (page.epoch !== cursor.epoch || (page.startCursor && page.startCursor.seq >= cursor.seq)) {
      break;
    }
  }

  return undefined;
}
