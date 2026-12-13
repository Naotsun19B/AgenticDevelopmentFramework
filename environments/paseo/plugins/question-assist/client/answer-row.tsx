import { type PluginTimelineItemProps, useRpc, useTranslation } from '@getpaseo/plugin/client';
import { useQuery } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { z } from 'zod';

import { readAntigravityAnswers } from '../shared/contracts';
import { type Translate, messages } from './translations';
import { resultTextOf, summarizeAnswers, summarizeNativeAnswers } from './vendored-modules/question-assist/answer-summary';
import type { QaAnsweredQuestion, QaCallEnd, QaOption } from './vendored-modules/question-assist/types';

/** The tool whose finished rows this plugin redraws. */
export const QUESTION_TOOL = 'AskUserQuestion';

/** The plugin row's kind and version, shared by the transformer and the renderer. */
export const ANSWER_ROW_KIND = 'question-answer';
export const ANSWER_ROW_VERSION = 1;

/** Longest result text kept in a row; a longer one is cut, since the row data travels with the timeline. */
const MAX_RESULT_LENGTH = 4000;

/** Longest preview kept for one question. */
const MAX_PREVIEW_LENGTH = 1000;

/** One option as the row keeps it. */
const optionSchema = z.object({
  label: z.string(),
  description: z.string(),
});

/** One question as the row keeps it. */
const questionSchema = z.object({
  header: z.string(),
  question: z.string(),
  isAnswered: z.boolean(),
  chosen: z.array(optionSchema),
  others: z.array(optionSchema),
  freeText: z.string(),
  notes: z.string(),
  preview: z.string(),
});

/** What one answered-question row carries. */
export const answerRowSchema = z.object({
  outcome: z.enum(['answered', 'responded', 'unanswered', 'refused', 'cancelled', 'unreadable']),
  questions: z.array(questionSchema),
  response: z.string(),
  resultText: z.string(),
});

/** The data of one answered-question row. */
export type AnswerRow = z.infer<typeof answerRowSchema>;

/** The data of one question of a row. */
type AnswerRowQuestion = AnswerRow['questions'][number];

/** The headline message of each outcome that was not answered, saying why. */
const NOT_ANSWERED_KEYS = {
  unanswered: 'answerRow.unanswered',
  refused: 'answerRow.refused',
  cancelled: 'answerRow.cancelled',
  unreadable: 'answerRow.unreadable',
} as const satisfies Readonly<Record<Exclude<AnswerRow['outcome'], 'answered' | 'responded'>, string>>;

/** Cuts text to a maximum length, ending it with an ellipsis when cut. */
function clip(text: string, maxLength: number): string {
  return (text.length <= maxLength ? text : `${text.slice(0, maxLength - 1)}…`);
}

/** An option without its preview, which the row does not show. */
function rowOption(option: QaOption): z.infer<typeof optionSchema> {
  return { label: option.label, description: option.description };
}

/** One question as the row keeps it. */
function rowQuestion(answered: QaAnsweredQuestion): AnswerRowQuestion {
  return {
    header: answered.question.header,
    question: answered.question.question,
    isAnswered: answered.isAnswered,
    chosen: answered.chosenOptions.map((option) => rowOption(option)),
    others: answered.otherOptions.map((option) => rowOption(option)),
    freeText: answered.freeText,
    notes: answered.notes,
    preview: clip(answered.preview, MAX_PREVIEW_LENGTH),
  };
}

/**
 * Reads a finished call from its input and its stored result. Paseo keeps a result that is
 * not JSON under `output.output`; a failed call may carry its text in the error instead.
 * Undefined when the input holds no question, so Paseo's own row stays.
 */
export function buildAnswerRow(
  input: unknown,
  output: unknown,
  error: unknown,
  callEnd: QaCallEnd,
): AnswerRow | undefined {
  const rawQuestions = (
    typeof input === 'object' && input !== null ?
    (input as { questions?: unknown }).questions :
    undefined
  );
  const resultText = resultTextOf(output) || resultTextOf(error);
  const summary = summarizeAnswers(rawQuestions, resultText, callEnd);
  return answerRowOf(summary);
}

/** Builds a row from the typed question metadata of a Codex call. */
export function buildNativeAnswerRow(metadata: unknown, callEnd: QaCallEnd): AnswerRow | undefined {
  const data = metadata as { questions?: unknown; answers?: unknown } | null | undefined;
  return answerRowOf(summarizeNativeAnswers(data?.questions, data?.answers, callEnd));
}

function answerRowOf(summary: ReturnType<typeof summarizeAnswers>): AnswerRow | undefined {
  if (summary.questions.length === 0) {
    return undefined;
  }

  return {
    outcome: summary.outcome,
    questions: summary.questions.map((answered) => rowQuestion(answered)),
    response: summary.response,
    resultText: clip(summary.resultText, MAX_RESULT_LENGTH),
  };
}

/** The transcript contains questions only. Answers stay in the agent's log. */
export const antigravityRowSchema = z.object({
  callId: z.string(),
  questions: z.array(z.object({
    id: z.string(),
    question: z.string(),
    header: z.string(),
    multiSelect: z.boolean(),
    options: z.array(z.object({ label: z.string() })),
  })).min(1),
});

/** Retry briefly when the completed event arrives before the permission hook writes the answer. */
export function AntigravityAnswerView(
  props: PluginTimelineItemProps<z.infer<typeof antigravityRowSchema>>,
): ReactElement {
  const { agentId, item } = props;
  const { callId, questions } = item.data;
  const readAnswers = useRpc(readAntigravityAnswers);
  const result = useQuery({
    queryKey: ['question-assist.answers', agentId, callId],
    queryFn: async () => {
      const answers = await readAnswers({ agentId, callId });
      if (answers === null) {
        throw new Error('No matching answer in the question log');
      }

      return answers;
    },
    retry: 2,
    retryDelay: 500,
  });
  const row = buildNativeAnswerRow({ questions, answers: result.data }, 'completed');
  if (row === undefined) {
    return <View />;
  }

  if (row.outcome === 'unanswered') {
    row.outcome = 'unreadable';
  }

  return <AnswerRowView {...props} item={{ ...item, data: row }} isLoadingAnswers={result.isPending} />;
}

/** The muted summary beside the tool name. */
function headlineOf(row: AnswerRow, t: Translate): string {
  if (row.outcome === 'answered') {
    const answeredCount = row.questions.filter((question) => question.isAnswered).length;
    const questionCount = row.questions.length;

    return (
      answeredCount === questionCount ?
      t('answerRow.answeredAll', { count: questionCount }) :
      t('answerRow.answeredSome', { answered: answeredCount, count: questionCount })
    );
  }

  if (row.outcome === 'responded') {
    return t('answerRow.responded');
  }

  return t(NOT_ANSWERED_KEYS[row.outcome]);
}

/** The props of one question's block. */
interface QuestionBlockProps {
  // The question to draw.
  question: AnswerRowQuestion;

  // Whether the row as a whole was answered, so an unanswered question says so.
  isRowAnswered: boolean;

  // The theme's colors.
  colors: PluginTimelineItemProps['theme']['colors'];
}

/**
 * One question: its header and text, the picked options with their descriptions or the typed
 * answer, the notes and the preview, and the options not picked behind a press.
 */
function QuestionBlock({ question, isRowAnswered, colors }: QuestionBlockProps): ReactElement {
  const { t } = useTranslation(messages);
  const [isExpanded, setIsExpanded] = useState(false);
  const hasAnswer = (question.chosen.length > 0 || question.freeText !== '');
  const otherCount = question.others.length;
  const detailStyle = { color: colors.foregroundMuted, paddingLeft: 16 };

  // An answered row folds the options not picked; an unanswered one folds them all.
  const showOptionsText = (
    isRowAnswered ?
    t('answerRow.showOtherOptions', { count: otherCount }) :
    t('answerRow.showOptions', { count: otherCount })
  );
  const hideOptionsText = (isRowAnswered ? t('answerRow.hideOtherOptions') : t('answerRow.hideOptions'));

  return (
    <View style={{ gap: 2, paddingLeft: 16 }}>
      <Text selectable style={{ color: colors.foreground }}>
        {(question.header === '' ? null : <Text style={{ color: colors.accent }}>{`[${question.header}] `}</Text>)}
        {question.question}
      </Text>
      {question.chosen.map((option, index) => (
        <View key={`chosen-${index}`} style={{ paddingLeft: 16 }}>
          <Text selectable style={{ color: colors.statusSuccess, fontWeight: '600' }}>{`→ ${option.label}`}</Text>
          {(option.description === '' ?
            null :
            <Text selectable style={{ color: colors.foregroundMuted, paddingLeft: 16 }}>{option.description}</Text>
          )}
        </View>
      ))}
      {(question.freeText === '' ?
        null :
        (
          <Text selectable style={{ color: colors.statusSuccess, fontWeight: '600', paddingLeft: 16 }}>
            {`→ ${question.freeText}`}
          </Text>
        )
      )}
      {(isRowAnswered && !hasAnswer ?
        (
          <Text style={{ color: colors.foregroundMuted, paddingLeft: 16 }}>
            {(question.isAnswered ? t('answerRow.noOptionSelected') : t('answerRow.noAnswer'))}
          </Text>
        ) :
        null
      )}
      {(question.notes === '' ?
        null :
        <Text selectable style={detailStyle}>{t('answerRow.notes', { notes: question.notes })}</Text>
      )}
      {(question.preview === '' ?
        null :
        <Text selectable style={detailStyle}>{t('answerRow.preview', { preview: question.preview })}</Text>
      )}
      {(otherCount > 0 ?
        (
          <Pressable
            accessibilityRole="button"
            onPress={() => setIsExpanded((wasExpanded) => !wasExpanded)}
            style={{ paddingLeft: 16 }}
          >
            <Text style={{ color: colors.accent }}>
              {(isExpanded ? `▾ ${hideOptionsText}` : `▸ ${showOptionsText}`)}
            </Text>
          </Pressable>
        ) :
        null
      )}
      {(isExpanded ?
        question.others.map((option, index) => (
          <Text key={`other-${index}`} selectable style={{ color: colors.foregroundMuted, paddingLeft: 32 }}>
            {`· ${option.label}${(option.description === '' ? '' : ` — ${option.description}`)}`}
          </Text>
        )) :
        null
      )}
    </View>
  );
}

/**
 * Draws a finished question call: what was asked and what the person picked, question by
 * question. A call that was not answered says why and keeps its result text behind a press,
 * so nothing is lost when the result could not be read.
 */
export function AnswerRowView({
  item,
  theme,
  isLoadingAnswers,
}: PluginTimelineItemProps<AnswerRow> & { isLoadingAnswers?: boolean }): ReactElement {
  const { t } = useTranslation(messages);
  const [isResultShown, setIsResultShown] = useState(false);
  const row = item.data;
  const toolName = (item.kind === 'antigravity-answer' ? 'ask_question' : QUESTION_TOOL);
  const headline = (
    isLoadingAnswers ?
    t('answerRow.loading') :
    (item.kind === 'antigravity-answer' && row.outcome === 'unreadable' ?
      t('answerRow.logUnavailable') :
      headlineOf(row, t))
  );
  const { colors } = theme;
  const isAnswered = (row.outcome === 'answered');
  const headlineColor = (
    isLoadingAnswers || isAnswered || row.outcome === 'responded' ?
    colors.foregroundMuted :
    colors.statusDanger
  );
  const canShowResult = (!isAnswered && row.resultText !== '');

  return (
    <View style={{ gap: 4, paddingVertical: 4 }}>
      <Text style={{ color: colors.foreground }} numberOfLines={1}>
        <Text style={{ fontWeight: '600' }}>{`? ${toolName}`}</Text>
        <Text style={{ color: headlineColor }}>{`  ${headline}`}</Text>
      </Text>
      {(row.response === '' ?
        null :
        (
          <Text selectable style={{ color: colors.statusSuccess, paddingLeft: 16 }}>
            {`→ ${row.response}`}
          </Text>
        )
      )}
      {row.questions.map((question, index) => (
        <QuestionBlock key={index} question={question} isRowAnswered={isAnswered} colors={colors} />
      ))}
      {(canShowResult ?
        (
          <Pressable
            accessibilityRole="button"
            onPress={() => setIsResultShown((wasShown) => !wasShown)}
            style={{ paddingLeft: 16 }}
          >
            <Text style={{ color: colors.accent }}>
              {(isResultShown ? `▾ ${t('answerRow.hideResult')}` : `▸ ${t('answerRow.showResult')}`)}
            </Text>
          </Pressable>
        ) :
        null
      )}
      {(canShowResult && isResultShown ?
        <Text selectable style={{ color: colors.foregroundMuted, paddingLeft: 32 }}>{row.resultText}</Text> :
        null
      )}
    </View>
  );
}
