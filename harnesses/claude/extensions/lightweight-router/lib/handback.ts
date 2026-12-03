// Subagent hand-backs. A synchronous Agent call no longer returns the report:
// its result is a harness stub naming the agent, and the report itself comes
// later as a prompt (origin `peer`) wrapped in an English frame, every line
// indented. The router waits for that prompt instead of judging the stub.
//
// The subagent-language-lock plugin parses the same frame; plugins cannot
// share modules, so the two copies are kept in step by hand.

import type { ToolView } from './routing-policy';

/** The stub an Agent call returns when its report comes back separately; captures the agent id. */
const HANDBACK_STUB = /^\s*This agent's report was delivered to you as a message from "([^"]+)"/;

/** The opening of a hand-back message's frame. */
const HANDBACK_FRAME = '[Subagent hand-back]';

/** The line of the frame right before the report. */
const HANDBACK_REPORT_MARKER = 'The report follows:';

/** How far the harness indents every line of the report. */
const HANDBACK_INDENT = '  ';

/** Hand-backs waited on at once; older ones are dropped beyond this. */
export const MAX_PENDING_HANDBACKS = 8;

/** An Agent call whose report has not arrived yet. */
export interface PendingHandback {
  /** The id the stub names; the hand-back message carries it too. */
  agentId: string;

  /** The Agent call as the router saw it, for the role and the action label. */
  view: ToolView;
}

/** Which pending call a hand-back answers, and the calls still waited on. */
export interface HandbackMatch {
  /** The answered call, or undefined when nothing was pending. */
  match: PendingHandback | undefined;

  /** The pending calls left. */
  rest: PendingHandback[];
}

/** Returns the agent id an Agent result's stub names, or undefined when the result is the report itself. */
export function handbackAgentId(text: string): string | undefined {
  return HANDBACK_STUB.exec(text)?.[1];
}

/** Returns whether a prompt is a subagent's hand-back message. */
export function isHandbackMessage(text: string): boolean {
  return (text.includes(HANDBACK_FRAME) && text.includes(HANDBACK_REPORT_MARKER));
}

/**
 * Returns the report inside a hand-back frame: the indented lines after the
 * marker, unindented. The frame is the harness's text, not the subagent's.
 * A message without the frame comes back whole.
 */
export function reportBodyOf(text: string): string {
  const markerIndex = text.indexOf(HANDBACK_REPORT_MARKER);
  if (markerIndex < 0) {
    return text;
  }

  // The first piece is the rest of the marker's own line.
  const followingLines = text.slice(markerIndex + HANDBACK_REPORT_MARKER.length).split('\n').slice(1);
  const reportLines: string[] = [];
  for (const line of followingLines) {
    if (line.trim() !== '' && !line.startsWith(HANDBACK_INDENT)) {
      break;
    }

    reportLines.push(line.slice(HANDBACK_INDENT.length));
  }

  return reportLines.join('\n');
}

/** Adds a call to wait on, dropping the oldest beyond the limit. */
export function withPendingHandback(
  pending: readonly PendingHandback[],
  added: PendingHandback,
): PendingHandback[] {
  return [...pending, added].slice(-MAX_PENDING_HANDBACKS);
}

/**
 * Finds the pending call a hand-back message answers: the one whose id the
 * message mentions, or else the oldest, since reports come back in order.
 */
export function takePendingHandback(pending: readonly PendingHandback[], text: string): HandbackMatch {
  const namedIndex = pending.findIndex((entry) => text.includes(entry.agentId));
  const matchIndex = (namedIndex >= 0 ? namedIndex : 0);
  const match = pending[matchIndex];

  return {
    match,
    rest: pending.filter((_entry, index) => index !== matchIndex),
  };
}
