import { atom, read, update } from 'claude-code';
import type { ElementTable, EngineInterface, Register } from 'claude-code';

import {
  CLEAR_COMMAND_NAME,
  findRecommendation,
  findReplyCandidates,
  formatButtonLabel,
  formatCommandLine,
} from './vendored-modules/command-buttons/command-lines';
import type { CommandCandidate } from './vendored-modules/command-buttons/command-lines';

// Draws a button for what an assistant reply recommends. A press runs the button's commands in
// order in this session, as if the person had typed them. Only the drawing changes; the stored
// reply and what the model reads stay as they were.
//
// The buttons sit under the reply, except in VS Code. Its webview always lays a hook's tree out
// above the reply's text, so there they sit in the band above the prompt instead. The band holds
// the latest recommendation written in the agreed form (the pack's rule), and keeps it until the
// person speaks, presses the recommended block, dismisses or clears, or a newer recommendation in
// that form replaces it. A turn with none leaves it in place: such a turn is often a peer's
// message, a task's notice, or a reply rewritten after a guard sent it back, arriving while the
// person decides.
//
// A press on an alternative takes only that button away. An alternative is often a step to take
// before the recommended block (a commit before `/clear` and the next skill), so the block has to
// still be there once the alternative's turn ends.

// Buttons are withheld while a turn runs: a reply still streaming can hold cut-off arguments, and
// a press then would only queue behind the turn.
const IS_TURN_RUNNING = atom({ plugin: 'command-buttons', key: 'isTurnRunning' } as const, false);

// The text of the latest reply that recommended in the agreed form, which the band draws from.
// Empty once the person has spoken, pressed its recommended block or dismissed it, or cleared the
// conversation.
const OFFERED_REPLY = atom({ plugin: 'command-buttons', key: 'offeredReply' } as const, '');

// The labels of the offered reply's alternatives a press already ran, which the band leaves out.
// Emptied whenever the offered reply changes, since the labels belong to that reply.
const PRESSED_LABELS = atom({ plugin: 'command-buttons', key: 'pressedLabels' } as const, []);

// The band's button that skips the offer. The key keeps it apart from any command's button.
const DISMISS_BUTTON_KEY = 'dismiss-offer';
const DISMISS_BUTTON_LABEL = '×';

// Where a prompt the person wrote comes from: typed, sent from a phone, or sent by the host the
// session runs under (the VS Code extension and Paseo drive the session that way).
const PERSON_ORIGINS: readonly string[] = ['composer', 'bridge', 'sdk'];

// The text of the latest response of the running turn that recommended in the agreed form. A guard
// that sends a stop back makes the rewrite the turn's final text; this keeps what came before it.
let turnRecommendationText = '';

/**
 * Answers the candidate as this session can run it, or null when it cannot. Built-in commands are
 * refused: they act on the session itself, and a reply that merely explains one must not turn into
 * a press that runs it. The one built-in a press may run is `/clear`, dropped where the session has
 * none. A sequence with any other unknown step is refused whole, so a press never runs half of it.
 */
function narrowToRunnableSteps(
  candidate: CommandCandidate,
  runnableNames: ReadonlySet<string>,
  canClear: boolean,
): CommandCandidate | null {
  const commandSteps = candidate.steps.filter((step) => step.name !== CLEAR_COMMAND_NAME);
  const isEveryStepRunnable = commandSteps.every((step) => runnableNames.has(step.name));

  if (commandSteps.length === 0 || !isEveryStepRunnable) {
    return null;
  }

  return { ...candidate, steps: (canClear ? candidate.steps : commandSteps) };
}

/** The buttons the band offers for a reply: those of its agreed recommendation, or none. */
function offeredCandidatesOf(replyText: string): CommandCandidate[] {
  return findRecommendation(replyText)?.candidates ?? [];
}

/** Makes the band offer a reply's recommendation afresh, or nothing for an empty text. */
async function offerReply($: EngineInterface, replyText: string): Promise<void> {
  await update($, OFFERED_REPLY, () => replyText);
  await update($, PRESSED_LABELS, () => []);
}

/** Lists the candidates this session can run, as narrowed for it. */
async function listRunnableCandidates(
  $: EngineInterface,
  candidates: readonly CommandCandidate[],
): Promise<CommandCandidate[]> {
  const sessionCommands = await $.command.list();
  const runnableNames = new Set(
    sessionCommands.filter((command) => command.source !== 'builtin').map((command) => command.name),
  );

  const canClear = sessionCommands.some((command) => command.name === CLEAR_COMMAND_NAME);

  return candidates
    .map((candidate) => narrowToRunnableSteps(candidate, runnableNames, canClear))
    .filter((candidate) => candidate !== null);
}

/**
 * Runs a pressed button's commands in order. A failed step stops the press, since the steps after
 * it were recommended for a session where it had run. A press has no row of its own to show a
 * failure in, so it is told as a toast.
 */
async function runCandidate($: EngineInterface, candidate: CommandCandidate): Promise<void> {
  // The band changes first, so a second press cannot start the same commands again. An
  // alternative leaves the rest of the offer, the recommended block above all, in place.
  if (candidate.kind === 'alternative') {
    const pressedLabel = formatButtonLabel(candidate);

    await update($, PRESSED_LABELS, (pressedLabels) => [...pressedLabels, pressedLabel]);
  } else {
    await offerReply($, '');
  }

  for (const step of candidate.steps) {
    try {
      await $.command.run({ command: step.name, args: step.commandArguments });
    } catch (error) {
      $.ui.toast(`${formatCommandLine(step)} failed: ${String(error)}`);

      return;
    }
  }
}

/** Builds one button per candidate, each running its commands when pressed. */
function buildCandidateButtons(
  $: EngineInterface,
  Button: ElementTable['Button'],
  candidates: readonly CommandCandidate[],
): JSX.Element[] {
  return candidates.map((candidate) => {
    const buttonLabel = formatButtonLabel(candidate);

    return (
      <Button
        key={buttonLabel}
        label={buttonLabel}
        onPress={() => {
          void runCandidate($, candidate);
        }}
      />
    );
  });
}

export const register: Register = (on) => {
  // What the person writes is their answer to the offer, so the band lets it go. A peer's message,
  // a task's notice or a plugin's prompt is not, and leaves the band as it is.
  on('prompt.submit', async ($, event, next) => {
    if (PERSON_ORIGINS.includes(event.origin.kind)) {
      // A band that fails to empty must not hold back the person's message.
      await offerReply($, '').catch(() => undefined);
    }

    return next(event);
  });

  on('turn.start', async ($, event, next) => {
    if (event.agentId === undefined) {
      turnRecommendationText = '';
      await update($, IS_TURN_RUNNING, () => true);
    }

    return next(event);
  });

  on('turn.step', async function* ($, event, next) {
    const stepResult = yield* next(event);

    if (event.agentId === undefined && findRecommendation(stepResult.answer) !== null) {
      turnRecommendationText = stepResult.answer;
    }

    return stepResult;
  });

  on('turn.complete', async ($, event, next) => {
    if (event.agentId === undefined) {
      await update($, IS_TURN_RUNNING, () => false);

      // An interrupted reply can hold cut-off arguments, so only a finished one replaces the offer.
      // Any recommendation in the agreed form replaces it, whichever skill wrote it; the final text
      // is read first, then the turn's earlier responses, which a rewrite may have left behind.
      if (event.reason === 'answer') {
        const offeredText = (findRecommendation(event.answer) !== null ? event.answer : turnRecommendationText);
        if (offeredText !== '') {
          await offerReply($, offeredText);
        }
      }

      turnRecommendationText = '';
    }

    return next(event);
  });

  // A typed /clear starts no turn, and what the band offers belongs to the conversation it ended.
  on('command.run', { command: CLEAR_COMMAND_NAME }, async ($, event, next) => {
    await offerReply($, '');

    return next(event);
  });

  on('ui.render', { component: 'AssistantMessage' }, async ($, event, next) => {
    if (event.surface === 'vscode') {
      return next(event);
    }

    const candidates = findReplyCandidates(event.props.text);
    if (candidates.length === 0 || event.props.isSummary === true) {
      return next(event);
    }

    const isTurnRunning = await read($, IS_TURN_RUNNING);
    if (isTurnRunning) {
      return next(event);
    }

    const runnableCandidates = await listRunnableCandidates($, candidates);
    if (runnableCandidates.length === 0) {
      return next(event);
    }

    const { Box, Button } = $.ui.resolve(event);
    const drawnReply = await next(event);

    return (
      <Box flexDirection="column">
        {drawnReply}
        {buildCandidateButtons($, Button, runnableCandidates)}
      </Box>
    );
  });

  on('ui.render', { component: 'AbovePrompt' }, async ($, event, next) => {
    if (event.surface !== 'vscode' || event.props.hasSurvey) {
      return next(event);
    }

    const isTurnRunning = await read($, IS_TURN_RUNNING);
    if (isTurnRunning) {
      return next(event);
    }

    const offeredReply = await read($, OFFERED_REPLY);
    const pressedLabels = await read($, PRESSED_LABELS);

    // Labels are compared after narrowing, the form a press saw and recorded.
    const runnableCandidates = (await listRunnableCandidates($, offeredCandidatesOf(offeredReply)))
      .filter((candidate) => !pressedLabels.includes(formatButtonLabel(candidate)));
    if (runnableCandidates.length === 0) {
      return next(event);
    }

    const { Box, Button } = $.ui.resolve(event);

    return (
      <Box flexDirection="row">
        <Box flexDirection="column" flexGrow={1}>
          {buildCandidateButtons($, Button, runnableCandidates)}
        </Box>
        <Button
          key={DISMISS_BUTTON_KEY}
          label={DISMISS_BUTTON_LABEL}
          role="dismiss"
          onPress={() => {
            void offerReply($, '');
          }}
        />
      </Box>
    );
  });
};
