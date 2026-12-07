// The daemon side of the question background view: reads a call with its
// references, and runs the explanation and follow-up questions on the model and
// provider the question-assist setting names (a provider other than Claude
// through a background agent the RPC's Paseo API starts), with the same prompts the question-assist Mod's
// pane uses (its helpers are vendored beside this folder), storing each result
// on the log line so the Mod's pane, the Features panel and this view all show
// it afterwards. The setting is read again for every call.

import type { PluginHandlerContext, PluginServerContext } from '@getpaseo/plugin/server';

import type { QaEntry } from '../question-assist/types';
import { buildExplainPrompt, buildFollowUpPrompt, FOLLOW_UP_SYSTEM } from '../question-assist/explain-prompt';
import {
  backgroundAsk,
  backgroundExplain,
  backgroundRead,
  type BackgroundFollowUp,
  type BackgroundReference,
  type QuestionBackground,
} from '../../../shared/vendored-modules/question-background/contracts';
import { annotateLoggedCall, findLoggedCall, type LoggedCall } from './logged-questions';
import { askModel } from './model-runner';
import { readStoredModelSetting } from './model-setting-file';
import { readSectionExcerpt } from './section-excerpt';

/** The system prompt of the explanation; its instructions travel in the prompt itself, as in the Mod. */
const EXPLAIN_SYSTEM = 'あなたは、AI アシスタントがユーザーに出した質問の補足を書く補助役です。プロンプトの指示どおりの形式だけで答えてください。';

/** How many lines under a reference's title the prompts carry, as the Mod's own references do. */
const PROMPT_DETAIL_LINES = 3;

/** Which call an RPC is about. */
interface CallSelector {
  // The workspace directory whose log holds the call.
  directory: string;

  // The tool call ID; empty when not known.
  recordId: string;

  // The question texts, to find an open call whose ID is not known.
  questionTexts: string[];
}

/** The logged call the selector names; throws when the log has none. */
function requireCall(selector: CallSelector): LoggedCall {
  const call = findLoggedCall(selector.directory, selector.recordId, selector.questionTexts);
  if (call === undefined) {
    throw new Error('This question is not in the Q&A log (the question-assist Mod may not have recorded it).');
  }
  return call;
}

/** The references of a call with the text of each entry. */
function referencesWithExcerpts(directory: string, call: LoggedCall): BackgroundReference[] {
  return call.references.map((reference) => {
    const excerpt = (
      reference.kind === 'feature' ?
      { text: '', isTruncated: false } :
      readSectionExcerpt(directory, reference.file, reference.line)
    );
    return {
      id: reference.id,
      kind: reference.kind,
      title: reference.title,
      file: reference.file,
      excerpt: excerpt.text,
      isExcerptTruncated: excerpt.isTruncated,
    };
  });
}

/** The first plain lines under an excerpt's title, as the Mod's references carry them. */
function detailLines(excerpt: string): string[] {
  return excerpt
    .split('\n')
    .slice(1)
    .map((line) => line.replace(/^\s*(?:[-*>]\s*)+/, '').trim())
    .filter((line) => line !== '')
    .slice(0, PROMPT_DETAIL_LINES);
}

/** The call in the shape the Mod's prompt builders take. */
function toPromptEntry(call: LoggedCall, references: readonly BackgroundReference[]): QaEntry {
  return {
    id: call.id,
    askedAtMs: call.askedMs,
    kind: call.kind,
    status: (call.status === 'stale' ? 'open' : call.status),
    questions: call.questions.map((question) => ({
      question: question.question,
      header: question.header,
      multiSelect: question.multiSelect,
      options: question.options.map((option) => ({ label: option.label, description: option.description })),
    })),
    answers: {},
    references: references.map((reference) => ({
      id: reference.id,
      kind: reference.kind as QaEntry['references'][number]['kind'],
      title: reference.title,
      detail: detailLines(reference.excerpt),
      file: reference.file,
      line: 0,
    })),
    lastPrompt: call.lastPrompt,
    lead: call.lead,
    explainState: (call.explanation === '' ? 'none' : 'done'),
    explanation: call.explanation,
    followUps: call.followUps.map((followUp) => ({
      question: followUp.question,
      reply: followUp.reply,
      state: 'done',
      askedAtMs: Date.parse(followUp.askedAt) || call.askedMs,
      ...(followUp.model === undefined ? {} : { model: followUp.model }),
    })),
  };
}

/** Reads one call with its references for the view, and the model a new call would go to. */
export function readBackground(selector: CallSelector): { background: QuestionBackground | null; model: string } {
  const model = readStoredModelSetting().model;
  const call = findLoggedCall(selector.directory, selector.recordId, selector.questionTexts);
  if (call === undefined) {
    return { background: null, model };
  }

  return {
    model,
    background: {
      id: call.id,
      status: call.status,
      kind: call.kind,
      feature: call.feature,
      askedMs: call.askedMs,
      lastPrompt: call.lastPrompt,
      lead: call.lead,
      questions: call.questions,
      ...(call.freeform !== undefined ? { freeform: call.freeform } : {}),
      explanation: call.explanation,
      followUps: call.followUps,
      references: referencesWithExcerpts(selector.directory, call),
    },
  };
}

/**
 * Writes the explanation of one call and stores it on its log line. `paseo`
 * starts the background agent a provider other than Claude runs on.
 */
export async function explainCall(
  selector: CallSelector,
  paseo: PluginHandlerContext['paseo'],
): Promise<{ explanation: string }> {
  const call = requireCall(selector);
  const entry = toPromptEntry(call, referencesWithExcerpts(selector.directory, call));
  const explanation = await askModel(paseo, readStoredModelSetting(), EXPLAIN_SYSTEM, buildExplainPrompt(entry));
  annotateLoggedCall(selector.directory, call, { explanation });
  return { explanation };
}

/**
 * Answers one follow-up question about a call and appends the exchange to its
 * log line. `paseo` starts the background agent a provider other than Claude
 * runs on.
 */
export async function askAboutCall(
  selector: CallSelector & { question: string },
  paseo: PluginHandlerContext['paseo'],
): Promise<{ followUp: BackgroundFollowUp }> {
  const call = requireCall(selector);
  const entry = toPromptEntry(call, referencesWithExcerpts(selector.directory, call));
  const askedAt = new Date().toISOString();
  const prompt = buildFollowUpPrompt(entry, selector.question);
  const setting = readStoredModelSetting();
  const reply = await askModel(paseo, setting, FOLLOW_UP_SYSTEM, `${prompt.context}\n\n${prompt.conversation}`);
  const followUp: BackgroundFollowUp = { question: selector.question, reply, askedAt, model: setting.model };
  annotateLoggedCall(selector.directory, call, { followUp });
  return { followUp };
}

/** Serves the view's three RPCs from the plugin that hosts it. */
export function registerQuestionBackground(server: PluginServerContext): void {
  server.handle(backgroundRead, readBackground);
  server.handle(backgroundExplain, (selector, context) => explainCall(selector, context.paseo));
  server.handle(backgroundAsk, (selector, context) => askAboutCall(selector, context.paseo));
}
