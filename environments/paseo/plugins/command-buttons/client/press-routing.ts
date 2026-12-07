// What a press on an offer does about the workflow skill among its lines, decided
// from the lines, the routing and the agent. Kept apart from `workflow-switch.ts`,
// which carries the decision out, so it can be tested without Paseo.

import {
  type StepTarget,
  type WorkflowInvocation,
  type WorkflowRouting,
  firstWorkflowInvocation,
  routingActionFor,
} from '../shared/vendored-modules/workflow-routing/routing';

/** The line that clears Claude's conversation, which a new chat makes unnecessary. */
const CLEAR_LINE = '/clear';

/** What a press does about the workflow skill among its lines before they are sent. */
export type PressRouting =
  | { kind: 'send' }
  | { kind: 'switch-model'; target: StepTarget }
  | { kind: 'new-chat'; target: StepTarget; invocation: WorkflowInvocation }
  | { kind: 'send-unrouted'; target: StepTarget; reason: string };

/**
 * What pressing an offer with `lines` takes, for an agent of `provider` running
 * `model` (null when not known). The model is the one the first workflow skill
 * among the lines is set to. A skill set to another provider is handed to a new
 * chat only when the lines are that skill alone, after an optional `/clear`;
 * otherwise `send-unrouted` sends the lines as they are, for the reason it gives.
 */
export function pressRoutingOf(
  lines: readonly string[],
  routing: Readonly<WorkflowRouting>,
  provider: string,
  model: string | null,
): PressRouting {
  const located = firstWorkflowInvocation(lines);
  if (located === null) {
    return { kind: 'send' };
  }

  const routingAction = routingActionFor(routing, located.invocation.skill, provider, model);
  switch (routingAction.kind) {
    case 'none':
      return { kind: 'send' };
    case 'switch-model':
      return { kind: 'switch-model', target: routingAction.target };
    case 'new-chat': {
      const hasOtherLines = lines.some((line, index) => index !== located.index && line.trim() !== CLEAR_LINE);
      return (
        hasOtherLines ?
        {
          kind: 'send-unrouted',
          target: routingAction.target,
          reason: 'the offer sends other commands that were recommended for this chat',
        } :
        { kind: 'new-chat', target: routingAction.target, invocation: located.invocation }
      );
    }
  }
}
