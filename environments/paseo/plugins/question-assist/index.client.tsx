import type {
  PluginButtonContentProps,
  PluginButtonRegistration,
  PluginClientContext,
  PluginText,
} from '@getpaseo/plugin/client';
import type { ComponentType, ReactElement } from 'react';
import { View } from 'react-native';

import {
  ANSWER_ROW_KIND,
  ANSWER_ROW_VERSION,
  AnswerRowView,
  AntigravityAnswerView,
  antigravityRowSchema,
  QUESTION_TOOL,
  answerRowSchema,
  buildAnswerRow,
  buildNativeAnswerRow,
} from './client/answer-row';
import { antigravityQuestions } from './shared/antigravity';
import { installImagePaste } from './client/image-paste';
import { messages } from './client/translations';
import { createAgentPills } from './client/vendored-modules/agent-pills/agent-pills';
import { QuestionBackgroundView } from './client/vendored-modules/question-background/question-background-view';
import { pendingQuestionsWatch, saveQuestionImage, type PendingQuestion } from './shared/contracts';

/** The pill's label and tooltip, shown in the app's language. */
const PILL_TITLE = messages.message('pill.title');

/** The pill's Lucide icon. */
const PILL_ICON = 'MessageCircleQuestion';

/**
 * The popover's size on a wide window; on a phone the host shows it as a sheet.
 * The host caps a plugin popover at 420 wide and 440 high, so a wider view is
 * cut off instead of wrapping; this leaves room for the host's own padding.
 */
const POPOVER_SIZE = { width: 380, maxHeight: 400 } as const;

/** One pill on screen. */
interface ShownPill {
  // The handle that updates or removes it.
  registration: PluginButtonRegistration<PluginText>;

  // The permission request it currently shows.
  requestId: string;
}

/** The popover content for one waiting question. */
function backgroundPopover(pending: PendingQuestion): ComponentType<PluginButtonContentProps> {
  return function PendingQuestionBackground({ theme, layout }: PluginButtonContentProps): ReactElement {
    return (
      <View style={(layout.compact ? { flex: 1 } : POPOVER_SIZE)}>
        <QuestionBackgroundView
          directory={pending.directory}
          recordId={pending.toolUseId}
          questionTexts={pending.questionTexts}
          colors={theme.colors}
          isCompact={layout.compact}
          shouldScroll
        />
      </View>
    );
  };
}

/**
 * Keeps one pill above the composer of each agent that waits on a question, and
 * none elsewhere. The daemon sends the whole list on every change, so each event
 * adds the missing pills, points moved ones at their new question, and removes
 * the rest.
 *
 * Also replaces each supported finished question in the timeline with a row
 * showing, question by question, what the person picked; Paseo otherwise shows the
 * raw input and result. A call still waiting keeps Paseo's own row and its form.
 * Only the drawing changes: the agent's transcript is untouched.
 *
 * The model of the AI explanation and the follow-up questions is picked in
 * Plugin Settings > Question Assist.
 */
export default function contribute(client: PluginClientContext): () => void {
  const removeRenderer = client.addTimelineRenderer({
    kind: ANSWER_ROW_KIND,
    version: ANSWER_ROW_VERSION,
    schema: answerRowSchema,
    Component: AnswerRowView,
  });

  const removeTransformer = client.addTimelineTransformer({
    id: 'question-answer',
    query: { itemType: 'tool_call' },
    transform({ item, phase }) {
      if (phase !== 'complete' || item.status === 'running') {
        return undefined;
      }

      const detail = item.detail;
      if (item.name === 'ask_question' && item.status === 'completed' && detail.type === 'unknown') {
        const questions = antigravityQuestions(detail.input);
        if (questions.length === 0 || !item.callId) {
          return undefined;
        }

        return {
          items: [{
            type: 'plugin',
            kind: 'antigravity-answer',
            version: 1,
            data: { callId: item.callId, questions },
          }],
        };
      }

      const row = (
        item.name === 'request_user_input' ?
        buildNativeAnswerRow(item.metadata, item.status) :
        (item.name === QUESTION_TOOL && detail.type === 'unknown' ?
          buildAnswerRow(detail.input, detail.output, item.error, item.status) : undefined)
      );
      if (row === undefined) {
        return undefined;
      }

      return {
        items: [{ type: 'plugin', kind: ANSWER_ROW_KIND, version: ANSWER_ROW_VERSION, data: row }],
      };
    },
  });

  const removeAntigravityRenderer = client.addTimelineRenderer({
    kind: 'antigravity-answer',
    version: 1,
    schema: antigravityRowSchema,
    Component: AntigravityAnswerView,
  });

  // The pill of each waiting agent, by agent ID.
  const pills = new Map<string, ShownPill>();
  const group = createAgentPills(client, 'question-assist', messages.message('pill.title'));

  let waiting: readonly PendingQuestion[] = [];
  const removePaste = installImagePaste(
    () => waiting,
    (requestId, image) => client.rpc(saveQuestionImage, { requestId, image }),
    (key) => client.i18n.t(messages, key),
  );
  const subscription = client.subscribe(pendingQuestionsWatch, {}, (event) => {
    waiting = event.pending;
    const waitingAgents = new Set<string>();
    for (const pending of event.pending) {
      waitingAgents.add(pending.agentId);
      const behavior = { kind: 'popover', Content: backgroundPopover(pending) } as const;
      const shown = pills.get(pending.agentId);
      if (shown === undefined) {
        const registration = group.add({
          id: `question-background-${pending.agentId}`,
          workspaceId: pending.workspaceId,
          agentId: pending.agentId,
          button: { title: PILL_TITLE, label: client.i18n.t(messages, 'pill.title'), icon: PILL_ICON, behavior },
        });
        pills.set(pending.agentId, { registration, requestId: pending.requestId });
      } else if (shown.requestId !== pending.requestId) {
        shown.registration.update({ behavior });
        shown.requestId = pending.requestId;
      }
    }

    for (const [agentId, shown] of pills) {
      if (!waitingAgents.has(agentId)) {
        shown.registration.remove();
        pills.delete(agentId);
      }
    }
  });

  return () => {
    void removeTransformer();
    void removeRenderer();
    void removeAntigravityRenderer();
    subscription();
    waiting = [];
    removePaste();
    for (const shown of pills.values()) {
      shown.registration.remove();
    }
    pills.clear();
    group.dispose();
  };
}
