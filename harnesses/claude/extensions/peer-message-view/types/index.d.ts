// The state contract of peer-message-view: the values its drawings read.

/** Whether the person opened one message's full text. */
export type MessageExpansion = boolean;

declare module 'claude-code' {
  interface PluginState {
    'peer-message-view': {
      /** Per SendMessage call (keyed by tool_use_id): whether the full message is shown. */
      isExpanded: StateFamily<MessageExpansion>;
    };
  }
}
