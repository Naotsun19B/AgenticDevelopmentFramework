// The slice of the harness's plugin state this extension owns.
//
// The harness accepts a contract only when it stands alone: it may not import.
// The shape of one question is described by the pack (`QaEntry`, vendored beside
// the hook module), so the contract only says that a question is an object, and
// the hook module reads the value as the pack's type.

/** One question of the session, as the pack describes it. */
export type StoredQuestion = object;

declare module 'claude-code' {
  interface PluginState {
    'question-assist': {
      /** The questions of this session, oldest first, at most the history limit. */
      entries: StoredQuestion[];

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
