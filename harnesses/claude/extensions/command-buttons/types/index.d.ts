// The state contract of command-buttons: the values its drawings read.

/** Whether the main loop has a turn in flight, while a reply's text may still be partial. */
export type TurnRunning = boolean;

/**
 * The text of the latest reply that recommended commands in the agreed form; empty once it is used up, or once the
 * person sends a message of their own.
 */
export type OfferedReply = string;

/**
 * The labels of the offered reply's alternatives already pressed; empty whenever the offered reply changes.
 */
export type PressedLabels = readonly string[];

declare module 'claude-code' {
  interface PluginState {
    'command-buttons': {
      /** Withholds the buttons while true, because a streaming reply can hold cut-off arguments. */
      isTurnRunning: TurnRunning;

      /** What the band above the prompt draws its buttons from, on a surface that shows them there. */
      offeredReply: OfferedReply;

      /** The alternatives the band no longer draws, because a press already ran them. */
      pressedLabels: PressedLabels;
    };
  }
}
