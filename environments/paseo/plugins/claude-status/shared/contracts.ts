import { defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

/** What the sidebar row and its popover show. */
export interface ClaudeStatusView {
  /** The display state, such as `operational`, `suspected_issue` or `major_outage`. */
  state: string;

  /** The row's words, such as `Claude: Partial Outage · 1h 12m`. */
  label: string;

  /** The details, the same markdown the VS Code extension shows as its tooltip. */
  markdown: string;
}

/**
 * Streams the Claude service status: the current view when the client subscribes,
 * then again whenever it changes, elapsed times included.
 */
export const claudeStatusWatch = defineSubscription({
  name: 'claude-status.watch',
  input: z.object({}),
  event: z.custom<ClaudeStatusView>((value) => typeof value === 'object' && value !== null),
});
