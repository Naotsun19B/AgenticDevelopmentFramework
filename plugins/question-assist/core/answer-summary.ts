// Reading what the person answered to a call that asks them, from the result text the agent
// received. The agent's side writes the result as one sentence:
//
//   Your questions have been answered: "<question>"="<answer>", "<question>"="<answer>". You can now ...
//
// with `The user answered: ` and a different closing sentence when an answer is typed text or
// carries notes. After each answer may come ` selected preview:\n<preview>` and ` notes: <notes>`;
// a question with notes but no answer reads `"<question>"=(no option selected)`, and a question
// with neither is left out. Several picked options arrive as their labels joined by `, `.
//
// Each question is found by its own text, in order, so a question or an answer holding `"` or
// `=` does not break the reading. Pure functions only, so the drawing stays thin and testable.

import type {
  QaAnswerOutcome,
  QaAnswerSummary,
  QaAnsweredQuestion,
  QaCallEnd,
  QaOption,
  QaQuestion,
} from './types';

import { toQuestions } from './question-lint';

/** The opening and closing sentences of a result that carries answers. */
const ANSWERED_FORMS = [
  { opening: 'Your questions have been answered: ', closing: '. You can now continue with these answers in mind.' },
  { opening: 'The user answered: ', closing: '. Read the answers carefully' },
] as const;

/** The whole result when the person closed the questions without answering. */
const UNANSWERED_TEXT = 'The user did not answer the questions.';

/** The opening of a result in which the person wrote a reply instead of picking options. */
const RESPONDED_OPENING = 'The user responded: ';

/** What stands for the answer of a question that only carries notes. */
const NO_OPTION_MARK = '(no option selected)';

/** What comes before the preview the person had selected. */
const PREVIEW_MARK = ' selected preview:\n';

/** What comes before the person's notes on an answer. */
const NOTES_MARK = ' notes: ';

/** What joins the answers of two questions, and the labels of several picked options. */
const LIST_SEPARATOR = ', ';

/** One question's part of the result, before it is matched against the options. */
interface AnswerSegment {
  // The answer as written, or undefined when the question only carries notes.
  answer: string | undefined;

  // The preview the person had selected, '' when none.
  preview: string;

  // The person's notes, '' when none.
  notes: string;
}

/** Where one question's part of the result starts. */
interface QuestionMarker {
  // The index of the question in dialog order.
  questionIndex: number;

  // Where the `"<question>"=` marker starts.
  markerStart: number;

  // Where the answer after the marker starts.
  valueStart: number;
}

/**
 * The text of a stored result: a string, `{ output }` or `{ text }` holding one, `{ message }`
 * as an error carries it, or content blocks under `content` or `result`. '' when there is none.
 */
export function resultTextOf(stored: unknown): string {
  if (typeof stored === 'string') {
    return stored;
  }

  if (Array.isArray(stored)) {
    return textOfBlocks(stored);
  }

  if (stored === null || typeof stored !== 'object') {
    return '';
  }

  const record = stored as Record<string, unknown>;
  for (const key of ['output', 'text', 'message']) {
    const value = record[key];
    if (typeof value === 'string') {
      return value;
    }
  }

  const blocks = record.content ?? record.result ?? record.output;

  return (Array.isArray(blocks) ? textOfBlocks(blocks) : '');
}

/**
 * Reads a finished call: the questions from its input, and from its result what the person
 * picked for each. A refused or cancelled call, and a result in no known form, pick nothing.
 */
export function summarizeAnswers(rawQuestions: unknown, resultText: string, callEnd: QaCallEnd): QaAnswerSummary {
  const questions = toQuestions(rawQuestions);
  const text = resultText.trim();
  const unansweredSummary = (outcome: QaAnswerOutcome, response: string = ''): QaAnswerSummary => ({
    outcome,
    questions: questions.map((question) => unansweredQuestion(question)),
    response,
    resultText: text,
  });

  if (callEnd === 'canceled') {
    return unansweredSummary('cancelled');
  }

  if (callEnd === 'failed') {
    return unansweredSummary('refused');
  }

  if (text === UNANSWERED_TEXT) {
    return unansweredSummary('unanswered');
  }

  if (text.startsWith(RESPONDED_OPENING)) {
    return unansweredSummary('responded', text.slice(RESPONDED_OPENING.length).trim());
  }

  const body = answersBodyOf(text);
  const segments = (body === undefined ? new Map<number, AnswerSegment>() : readSegments(body, questions));
  if (segments.size === 0) {
    return unansweredSummary('unreadable');
  }

  return {
    outcome: 'answered',
    questions: questions.map((question, questionIndex) => {
      const segment = segments.get(questionIndex);

      return (segment === undefined ? unansweredQuestion(question) : answeredQuestion(question, segment));
    }),
    response: '',
    resultText: text,
  };
}

/** Read the structured question and answer metadata published by Paseo's Codex provider. */
export function summarizeNativeAnswers(rawQuestions: unknown, rawAnswers: unknown, callEnd: QaCallEnd): QaAnswerSummary {
  const answers = (rawAnswers as Record<string, unknown> | null | undefined);
  const questions = toQuestions(rawQuestions);
  const responses = questions.map((question, index) => {
    const field = (Array.isArray(rawQuestions) ? rawQuestions[index] as { id?: unknown } : undefined);
    const key = (typeof field?.id === 'string' ? field.id : question.header);
    const answer = answers?.[key];
    const text = (Array.isArray(answer) ? answer.filter((part) => typeof part === 'string').join(LIST_SEPARATOR) : '');
    return (text === '' ? unansweredQuestion(question) : answeredQuestion(question, {
      answer: text, preview: '', notes: '',
    }));
  });
  const wasAnswered = responses.some((response) => response.isAnswered);
  const outcome = (callEnd === 'canceled' ? 'cancelled' : (callEnd === 'failed' ? 'refused' : (
    wasAnswered ? 'answered' : 'unanswered'
  )));
  return { outcome, questions: responses, response: '', resultText: '' };
}

/** The text of the text blocks among content blocks, joined by line breaks. */
function textOfBlocks(blocks: readonly unknown[]): string {
  return blocks
    .map((block) => (
      block !== null && typeof block === 'object' && typeof (block as { text?: unknown }).text === 'string' ?
      (block as { text: string }).text :
      ''
    ))
    .filter((blockText) => blockText !== '')
    .join('\n');
}

/** The part of the result between the opening and the closing sentence, or undefined when the form is unknown. */
function answersBodyOf(text: string): string | undefined {
  for (const form of ANSWERED_FORMS) {
    if (!text.startsWith(form.opening)) {
      continue;
    }

    const body = text.slice(form.opening.length);
    const closingIndex = body.lastIndexOf(form.closing);
    if (closingIndex >= 0) {
      return body.slice(0, closingIndex);
    }

    return (body.endsWith('.') ? body.slice(0, -1) : body);
  }

  return undefined;
}

/** Each answered question's part of the result, by question index. */
function readSegments(body: string, questions: readonly QaQuestion[]): Map<number, AnswerSegment> {
  const markers: QuestionMarker[] = [];
  let cursor = 0;
  questions.forEach((question, questionIndex) => {
    const marker = `"${question.question}"=`;
    let markerStart = body.indexOf(marker, cursor);
    while (markerStart > 0 && !body.startsWith(LIST_SEPARATOR, markerStart - LIST_SEPARATOR.length)) {
      markerStart = body.indexOf(marker, markerStart + 1);
    }

    if (markerStart >= 0) {
      markers.push({ questionIndex, markerStart, valueStart: markerStart + marker.length });
      cursor = markerStart + marker.length;
    }
  });

  const segments = new Map<number, AnswerSegment>();
  markers.forEach((marker, markerIndex) => {
    const nextMarker = markers[markerIndex + 1];
    const valueEnd = (nextMarker === undefined ? body.length : nextMarker.markerStart - LIST_SEPARATOR.length);
    segments.set(marker.questionIndex, readSegment(body.slice(marker.valueStart, valueEnd)));
  });

  return segments;
}

/** Splits one question's part after `"<question>"=` into the answer, the preview and the notes. */
function readSegment(value: string): AnswerSegment {
  let answer: string | undefined;
  let rest: string;
  if (value.startsWith(NO_OPTION_MARK)) {
    answer = undefined;
    rest = value.slice(NO_OPTION_MARK.length);
  } else if (value.startsWith('"')) {
    const closeIndex = closingQuoteIndex(value);
    answer = value.slice(1, closeIndex);
    rest = value.slice(closeIndex + 1);
  } else {
    answer = value;
    rest = '';
  }

  let preview = '';
  let notes = '';
  if (rest.startsWith(PREVIEW_MARK)) {
    const notesIndex = rest.indexOf(NOTES_MARK, PREVIEW_MARK.length);
    preview = rest.slice(PREVIEW_MARK.length, (notesIndex < 0 ? rest.length : notesIndex));
    notes = (notesIndex < 0 ? '' : rest.slice(notesIndex + NOTES_MARK.length));
  } else if (rest.startsWith(NOTES_MARK)) {
    notes = rest.slice(NOTES_MARK.length);
  }

  return { answer, preview: preview.trim(), notes: notes.trim() };
}

/**
 * Where the quote that closes a quoted answer is: the first one followed by the preview or the
 * notes, else the last character when it is a quote, else the end of the text.
 */
function closingQuoteIndex(value: string): number {
  const followerIndexes = [`"${PREVIEW_MARK}`, `"${NOTES_MARK}`]
    .map((follower) => value.indexOf(follower, 1))
    .filter((index) => index >= 0);
  if (followerIndexes.length > 0) {
    return Math.min(...followerIndexes);
  }

  return (value.length > 1 && value.endsWith('"') ? value.length - 1 : value.length);
}

/** A question the result says nothing about. */
function unansweredQuestion(question: QaQuestion): QaAnsweredQuestion {
  return {
    question,
    isAnswered: false,
    chosenOptions: [],
    otherOptions: [...question.options],
    freeText: '',
    notes: '',
    preview: '',
  };
}

/** A question with its part of the result matched against its options. */
function answeredQuestion(question: QaQuestion, segment: AnswerSegment): QaAnsweredQuestion {
  const { chosenOptions, freeText } = matchOptions(question, segment.answer ?? '');

  return {
    question,
    isAnswered: true,
    chosenOptions,
    otherOptions: question.options.filter((option) => !chosenOptions.includes(option)),
    freeText,
    notes: segment.notes,
    preview: segment.preview,
  };
}

/**
 * Splits an answer into the options it names and the text that names none. A single choice
 * names an option only when the whole answer is its label. Several choices are read from the
 * left: a label that ends at `, ` or at the end is taken, preferring the longest, so a label
 * holding `, ` still matches; anything else up to the next `, ` is typed text.
 */
function matchOptions(question: QaQuestion, answer: string): { chosenOptions: QaOption[]; freeText: string } {
  if (answer === '') {
    return { chosenOptions: [], freeText: '' };
  }

  if (!question.multiSelect) {
    const option = question.options.find((candidate) => candidate.label === answer);

    return (option === undefined ? { chosenOptions: [], freeText: answer } : { chosenOptions: [option], freeText: '' });
  }

  const optionsByLength = [...question.options].sort((first, second) => second.label.length - first.label.length);
  const chosenOptions: QaOption[] = [];
  const freeParts: string[] = [];
  let freeStart = -1;
  let position = 0;
  while (position < answer.length) {
    const option = optionsByLength.find((candidate) => isLabelAt(answer, candidate.label, position));
    if (option === undefined) {
      if (freeStart < 0) {
        freeStart = position;
      }

      const separatorIndex = answer.indexOf(LIST_SEPARATOR, position);
      position = (separatorIndex < 0 ? answer.length : separatorIndex + LIST_SEPARATOR.length);
      continue;
    }

    if (freeStart >= 0) {
      freeParts.push(answer.slice(freeStart, position - LIST_SEPARATOR.length));
      freeStart = -1;
    }

    if (!chosenOptions.includes(option)) {
      chosenOptions.push(option);
    }

    position += option.label.length + LIST_SEPARATOR.length;
  }

  if (freeStart >= 0) {
    freeParts.push(answer.slice(freeStart));
  }

  return { chosenOptions, freeText: freeParts.join(LIST_SEPARATOR) };
}

/** Whether a label stands at the position as a whole item: followed by `, ` or by the end. */
function isLabelAt(answer: string, label: string, position: number): boolean {
  if (label === '' || !answer.startsWith(label, position)) {
    return false;
  }

  const end = position + label.length;

  return (end === answer.length || answer.startsWith(LIST_SEPARATOR, end));
}
