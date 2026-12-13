/** JSON-safe question data shared by the transformer and the native summary. */
type NativeQuestion = {
  // The permission log uses the question text as the answer key.
  id: string;

  // The original prompt.
  question: string;

  // Optional heading from the tool.
  header: string;

  // Whether more than one label can be chosen.
  multiSelect: boolean;

  // The options in dialog order.
  options: { label: string }[];
};

/** Convert the ACP tool's string options to the native answer renderer's input. */
export function antigravityQuestions(input: unknown): NativeQuestion[] {
  const questions = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(questions)) {
    return [];
  }

  return questions.flatMap((entry: unknown) => {
    const field = entry as Record<string, unknown> | null;
    if (typeof field?.question !== 'string' || field.question.trim() === '') {
      return [];
    }

    const options = (Array.isArray(field.options) ? field.options : []);
    return [{
      id: field.question,
      question: field.question,
      header: (typeof field.header === 'string' ? field.header : ''),
      multiSelect: field.is_multi_select === true,
      options: options.flatMap((option: unknown) => (
        typeof option === 'string' && option !== '' ?
        [{ label: option }] :
        []
      )),
    }];
  });
}

/** Match the permission ID to the exact tool call, even for repeated question texts. */
export function findAnswers(
  lines: readonly string[],
  agentId: string,
  callId: string,
): Record<string, string[]> | null {
  const prefix = `elicitation:${callId}:`;
  for (const line of lines) {
    if (!line.includes(callId)) {
      continue;
    }

    let record: Record<string, unknown> | null;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }

    if (record?.sessionId !== agentId || record.status !== 'answered' || typeof record.id !== 'string') {
      continue;
    }

    if (record.id !== callId && !(record.id.startsWith(prefix) && /^\d+$/.test(record.id.slice(prefix.length)))) {
      continue;
    }

    if (typeof record.answers === 'object' && record.answers !== null) {
      const entries = Object.entries(record.answers).filter(([, value]) => typeof value === 'string' && value !== '');
      if (entries.length > 0) {
        return Object.fromEntries(entries.map(([question, value]) => [question, [value]]));
      }
    }
  }

  return null;
}
