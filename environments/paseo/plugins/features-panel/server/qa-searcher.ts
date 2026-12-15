import type { RpcInput, RpcOutput } from '@getpaseo/plugin';

import type { QaRecord } from '../shared/feature-model';
import type { qaSearch } from '../shared/contracts';
import { featureDisplayName } from '../shared/vendored-modules/feature-names/display.js';
import { AI_WORK_PARSER } from './ai-work-parser';

/** Everything a search looks through for one question, lower-cased. */
function searchableText(record: QaRecord): string {
  const parts: string[] = [record.feature, record.explanation, record.freeform ?? ''];
  parts.push(featureDisplayName(record.feature));
  for (const followUp of record.followUps) {
    parts.push(followUp.question, followUp.reply);
  }
  for (const question of record.questions) {
    parts.push(question.header, question.question, question.answer ?? '');
    for (const option of question.options) {
      parts.push(option.label, option.description);
    }
  }
  for (const reference of record.references) {
    parts.push(reference.id, featureDisplayName(reference.id), reference.title);
  }
  return parts.join('\n').toLowerCase();
}

/**
 * Filters the Q&A log the way the VS Code panel does: to one feature when one is
 * given, and to the questions that contain every space-separated word. Returns the
 * newest `limit` matches and how many matched in all.
 */
export function searchQa(input: RpcInput<typeof qaSearch>): RpcOutput<typeof qaSearch> {
  const terms = input.query.toLowerCase().split(/\s+/).filter((term) => term !== '');
  const qaLog = AI_WORK_PARSER.readQaLog(input.directory);
  const matches = qaLog.records.filter((record) => {
    if (input.feature !== null && record.feature !== input.feature) {
      return false;
    }

    if (terms.length === 0) {
      return true;
    }
    const text = searchableText(record);
    return terms.every((term) => text.includes(term));
  });
  return {
    matched: matches.length,
    records: matches.slice(0, input.limit),
  };
}
