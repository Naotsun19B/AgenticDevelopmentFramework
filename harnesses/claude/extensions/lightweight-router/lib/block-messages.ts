// What the agent is told when the turn-ending guard, or the check of the
// next-command form, refuses a stop. The verdicts come from the packs' cores;
// the wording is this harness's, because it names the harness's own question
// tool and instruction file.

import type { RecommendationViolation } from './vendored-modules/command-buttons/command-lines';
import type { GuardBlock } from './vendored-modules/lightweight-router/turn-ending';

// Said with every turn-ending message: a rewrite must not lose the buttons the reply offered.
const KEEP_RECOMMENDATION_NOTE =
  'If your reply had a 【次の推奨コマンド】 block, keep it unchanged (the same lines and ' +
  'arguments) at the very end of the rewritten reply. Do not run a command you ' +
  'recommended yourself; the user presses it.';

const ASK_MESSAGE =
  'Your closing sentence asks the user to decide something, in prose:\n' +
  '  "{sentence}"\n' +
  'CLAUDE.md requires AskUserQuestion for this. Re-ask with the tool: put the ' +
  'recommended option first and mark it "(推奨)", and fold any other pending ' +
  'decisions into the same call (up to 4). If it was not really a question, ' +
  'rewrite the ending as a statement. If it asks whether to run a next slash ' +
  'command, do not ask: end with the 【次の推奨コマンド】 block instead.\n' +
  KEEP_RECOMMENDATION_NOTE;

const DECLARE_MESSAGE =
  'Your closing sentence declares what you will do next, and nothing is ' +
  'running that would wake the session to do it:\n' +
  '  "{sentence}"\n' +
  'No background task is in flight and no Monitor or scheduled wake-up is ' +
  'outstanding, so ending here stops the round silently. CLAUDE.md requires the ' +
  'work to happen before the sentence: run it now, then report it in the past ' +
  'tense. If the sentence was describing something rather than announcing your ' +
  'own next action, rewrite the ending so it does not read as a declaration. ' +
  'If the next action is a slash command you recommend to the user, do not run ' +
  'it: end with the 【次の推奨コマンド】 block instead.\n' +
  KEEP_RECOMMENDATION_NOTE;

// A reply that ends with the recommendation block but asks about it first. The
// block already is the choice, so the question goes and the block stays.
const ASK_BEFORE_RECOMMENDATION_MESSAGE =
  'Your reply ends with a 【次の推奨コマンド】 block, but the sentence before it ' +
  'asks the user to decide, in prose:\n' +
  '  "{sentence}"\n' +
  'The block already is the choice: the user presses one of its commands or ' +
  'writes something else. Drop the question, and end the rewritten reply with ' +
  'the block exactly as it was (the same lines and arguments, notes before it). ' +
  'Do not ask with AskUserQuestion instead, and do not run the recommended ' +
  'command yourself.';

// The agreed form, shown to an agent that broke it.
const AGREED_FORM =
  '  【次の推奨コマンド】\n' +
  '  ```\n' +
  '  /clear\n' +
  '  /plugin:skill "<every argument, written out in full>"\n' +
  '  ```\n' +
  '  【ほかの候補】\n' +
  '  ```\n' +
  '  /plugin:other-skill "<every argument>"\n' +
  '  ```';

const BROKEN_RECOMMENDATION_MESSAGE =
  'Your reply recommends a next command, but not in the form the command ' +
  'buttons read, so the user gets no button or one without its arguments: ' +
  '{detail}.\n' +
  'Rewrite the reply so it ends in this form:\n' +
  AGREED_FORM + '\n' +
  'One command per line, every argument written out with its real value, no ' +
  'prose or parentheses inside a block, notes before the block. Leave out ' +
  '【ほかの候補】 when there is no alternative, and both headings when you ' +
  'recommend nothing. Do not run the recommended command yourself.';

const PROSE_RECOMMENDATION_MESSAGE =
  'This turn ran a plugin skill, and your reply names {detail} outside the ' +
  '【次の推奨コマンド】 block, which it does not have. A command recommended ' +
  'in prose gives the user no button.\n' +
  'If you are recommending what to run next, rewrite the reply so it ends in ' +
  'this form:\n' +
  AGREED_FORM + '\n' +
  'with every argument written out with its real value. If you were only ' +
  'mentioning the command, not recommending it, end the reply as it is. Do not ' +
  'run the recommended command yourself.';

/**
 * The message that sends the agent back, quoting the sentence the guard judged.
 * `endsWithRecommendation` says the reply ends with the recommendation block, so
 * the sentence was the one before it.
 */
export function blockMessage(block: GuardBlock, sentence: string, endsWithRecommendation = false): string {
  const template = (
    block === 'ask' ?
    (endsWithRecommendation ? ASK_BEFORE_RECOMMENDATION_MESSAGE : ASK_MESSAGE) :
    DECLARE_MESSAGE
  );

  return template.replace('{sentence}', sentence);
}

/** The message that sends back a reply that breaks the next-command form. */
export function recommendationMessage(violation: Readonly<RecommendationViolation>): string {
  const template = (
    violation.kind === 'broken-block' ?
    BROKEN_RECOMMENDATION_MESSAGE :
    PROSE_RECOMMENDATION_MESSAGE
  );

  return template.replace('{detail}', violation.detail);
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
