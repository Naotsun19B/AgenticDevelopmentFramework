// The permission mode a new chat starts in, per provider. Paseo's own default
// differs by provider (Antigravity's is Full access, which approves every tool
// request), so every plugin that starts a chat picks the mode from here: the
// new-chat-defaults plugin for a draft the person writes, and the plugins that
// open a chat for a workflow skill on another provider.

/** The mode a new chat of each provider starts in, using the provider's own mode IDs. */
const NEW_CHAT_MODE_IDS: ReadonlyMap<string, string> = new Map([
  ['claude', 'auto'],
  ['codex', 'auto-review'],
  ['antigravity', 'auto'],
]);

/** The mode a new chat of `provider` starts in, or undefined to leave the provider's own default. */
export function newChatModeIdOf(provider: string | null): string | undefined {
  return (provider === null ? undefined : NEW_CHAT_MODE_IDS.get(provider));
}
