// The slice of the harness's plugin state this extension owns. The values it holds are
// described by the pack (vendored beside the hook module).

import type { QaEntry } from '../hooks/vendored-modules/question-assist/types';

declare module 'claude-code' {
  interface PluginState {
    'question-assist': {
      /** The questions of this session, oldest first, at most the history limit. */
      entries: QaEntry[];

      /** Which entry the pane shows, counted back from the newest (0 = newest). */
      cursor: number;

      /** Whether the pane lists the history instead of one entry. */
      showHistory: boolean;

      /** The person's recent prompts, oldest first. */
      prompts: string[];

      /** The text in the pane's follow-up field, so a redraw keeps it and a send clears it. */
      draft: string;
    };
  }
}
