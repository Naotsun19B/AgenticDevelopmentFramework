// Reading the input of a call that asks the person, telling a go-ahead from a real choice, and
// checking that a real choice carries what the person needs to answer it
// without scrolling back: what is being decided and what each option leads to.

import type { QaKind, QaQuestion } from './types';

/** Shortest option description, in characters, a real choice may carry. */
export const MIN_DESCRIPTION_LENGTH = 10;

/** Shortest question text, in characters, that can still name its subject. */
export const MIN_QUESTION_LENGTH = 12;

/** The marker the person's rules put on the recommended option. */
const RECOMMENDED_MARK = /[（(]\s*(推奨|recommended)\s*[)）]/i;

/** Labels that only say go, wait or stop. */
const APPROVAL_LABEL = new RegExp(
  [
    '^(はい|いいえ|ok|yes|no)$',
    '^(進め|続け|実行|承認|適用|反映|コミット|push|プッシュ|マージ|開始|再開)',
    '(見送|中止|やめ|止め|後で|保留|しない|待つ)',
  ].join('|'),
  'i',
);

/** One problem found in a question, phrased for the agent to fix. */
export interface LintIssue {
  /** 0-based index of the question the problem is in. */
  questionIndex: number;

  /** What to change, in the person's language. */
  message: string;
}

/** Reads one string field of an unknown record, '' when absent. */
function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];

  return (typeof value === 'string' ? value : '');
}

/** Turns the tool's `questions` input into plain questions, dropping malformed ones. */
export function toQuestions(raw: unknown): QaQuestion[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  return raw.flatMap((item): QaQuestion[] => {
    if (item === null || typeof item !== 'object') {
      return [];
    }

    const record = item as Record<string, unknown>;
    const rawOptions = (Array.isArray(record.options) ? record.options : []);
    const options = rawOptions.flatMap((option) => {
      if (option === null || typeof option !== 'object') {
        return [];
      }

      const optionRecord = option as Record<string, unknown>;
      const preview = stringField(optionRecord, 'preview');

      return [{
        label: stringField(optionRecord, 'label'),
        description: stringField(optionRecord, 'description'),
        ...(preview === '' ? {} : { preview }),
      }];
    });

    return [{
      question: stringField(record, 'question'),
      header: stringField(record, 'header'),
      multiSelect: record.multiSelect === true,
      options,
    }];
  });
}

/** The label without the recommended marker. */
export function bareLabel(label: string): string {
  return label.replace(RECOMMENDED_MARK, '').trim();
}

/** Whether the label carries the recommended marker. */
export function isRecommended(label: string): boolean {
  return RECOMMENDED_MARK.test(label);
}

/**
 * A call is an approval when every question has at most three options and
 * one of them is a plain go / stop answer. Erring toward approval only
 * relaxes the checks, so the test is loose on purpose.
 */
export function classifyQuestions(questions: readonly QaQuestion[]): QaKind {
  if (questions.length === 0) {
    return 'approval';
  }

  const isApproval = questions.every((question) => (
    question.options.length <= 3 &&
    question.options.some((option) => APPROVAL_LABEL.test(bareLabel(option.label)))
  ));

  return (isApproval ? 'approval' : 'decision');
}

/** How the asking tool shapes its options. */
export interface LintOptions {
  /**
   * Whether an option carries a description apart from its label. A tool whose
   * options are plain text has to say in that text what the option leads to,
   * so the text itself is held to the length a description would be.
   */
  hasOptionDescriptions: boolean;
}

/** The shape of the options of a tool that gives each option a label and a description. */
const DESCRIBED_OPTIONS: LintOptions = { hasOptionDescriptions: true };

/** Checks the questions; an approval is held only to the recommended-first rule. */
export function lintQuestions(
  questions: readonly QaQuestion[],
  kind: QaKind,
  lintOptions: Readonly<LintOptions> = DESCRIBED_OPTIONS,
): LintIssue[] {
  const issues: LintIssue[] = [];

  questions.forEach((question, questionIndex) => {
    const questionNumber = questionIndex + 1;
    const recommendedIndexes = question.options
      .map((option, optionIndex) => (isRecommended(option.label) ? optionIndex : -1))
      .filter((optionIndex) => optionIndex >= 0);

    if (recommendedIndexes.length > 1) {
      issues.push({ questionIndex, message: `Q${questionNumber}: (推奨) は 1 つの選択肢にだけ付けてください` });
    } else if (recommendedIndexes.length === 1 && recommendedIndexes[0] !== 0) {
      issues.push({ questionIndex, message: `Q${questionNumber}: (推奨) を付けた選択肢を先頭に置いてください` });
    }

    if (kind === 'approval') {
      return;
    }

    if (question.question.trim().length < MIN_QUESTION_LENGTH) {
      issues.push({
        questionIndex,
        message: `Q${questionNumber}: 何についての質問か分かるよう、対象（機能名・ファイル・D-### など）を質問文に入れてください`,
      });
    }

    for (const option of question.options) {
      if (!lintOptions.hasOptionDescriptions) {
        if (bareLabel(option.label).length < MIN_DESCRIPTION_LENGTH) {
          issues.push({
            questionIndex,
            message: `Q${questionNumber} の「${bareLabel(option.label)}」: 選択肢が短すぎます。選ぶと何が起きるか（影響・トレードオフ）も選択肢の文に書いてください`,
          });
        }

        continue;
      }

      const description = option.description.trim();
      const isTooShort = (
        description.length < MIN_DESCRIPTION_LENGTH ||
        bareLabel(description) === bareLabel(option.label)
      );
      if (isTooShort) {
        issues.push({
          questionIndex,
          message: `Q${questionNumber} の「${bareLabel(option.label)}」: 説明が短すぎます。選ぶと何が起きるか（影響・トレードオフ）を書いてください`,
        });
      }
    }
  });

  return issues;
}

/** The deny text the agent reads, listing every issue. */
export function denyReason(issues: readonly LintIssue[]): string {
  return [
    'question-assist: この質問はユーザーが会話をさかのぼらずに答えられる形になっていません。',
    '次を直して質問を出し直してください（出し直した 1 回目は検査せずに通します）。',
    ...issues.map((issue) => `- ${issue.message}`),
  ].join('\n');
}
