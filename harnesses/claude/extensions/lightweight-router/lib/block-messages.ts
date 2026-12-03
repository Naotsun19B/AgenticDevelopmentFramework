// What the agent is told when the turn-ending guard refuses a stop. The verdict
// comes from the pack's core; the wording is this harness's, because it names
// the harness's own question tool and instruction file.

import type { GuardBlock } from './vendored-modules/lightweight-router/turn-ending';

const ASK_MESSAGE =
  'Your closing sentence asks the user to decide something, in prose:\n' +
  '  "{sentence}"\n' +
  'CLAUDE.md requires AskUserQuestion for this. Re-ask with the tool: put the ' +
  'recommended option first and mark it "(推奨)", and fold any other pending ' +
  'decisions into the same call (up to 4). If it was not really a question, ' +
  'rewrite the ending as a statement.';

const DECLARE_MESSAGE =
  'Your closing sentence declares what you will do next, and nothing is ' +
  'running that would wake the session to do it:\n' +
  '  "{sentence}"\n' +
  'No background task is in flight and no Monitor or scheduled wake-up is ' +
  'outstanding, so ending here stops the round silently. CLAUDE.md requires the ' +
  'work to happen before the sentence: run it now, then report it in the past ' +
  'tense. If the sentence was describing something rather than announcing your ' +
  'own next action, rewrite the ending so it does not read as a declaration.';

/** The message that sends the agent back, quoting the sentence the guard judged. */
export function blockMessage(block: GuardBlock, sentence: string): string {
  return (block === 'ask' ? ASK_MESSAGE : DECLARE_MESSAGE).replace('{sentence}', sentence);
}

// One stop is sent back once: the next stop arrives marked as already sent back,
// and every guard lets it through. So a stop that two guards refuse has to carry
// both reasons in the one answer, or the second reason is never said.
//
// Measured on Claude Code: a command hook's reason also reaches the agent on its
// own, so the agent may read it twice here. A hooks module's reason reaches the
// agent only through this answer, and dropping it would lose it.

/**
 * The one answer to a stop that the hooks beneath, this guard, or both refuse.
 * Returns undefined when neither refuses.
 */
export function combinedBlock(beneath: string | undefined, own: string | undefined): string | undefined {
  if (beneath === undefined || own === undefined) {
    return beneath ?? own;
  }

  return `${beneath}\n\n${own}`;
}
