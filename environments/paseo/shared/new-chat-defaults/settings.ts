// The permission mode and effort a new chat starts with, per provider, shared by the plugins that
// start chats and Plugin Settings, which edits them. Paseo's own default mode differs by provider
// (Antigravity's is Full access, which approves every tool request), so every plugin that starts a
// chat takes the mode from here. The person's choices live in `config/new-chat-defaults.json` in
// the framework's user data area; `store.ts` reads and writes that file on the daemon. This module
// only holds the choices and reads the document's shape, so the app can use it too.

import { baseProviderId } from '../provider-aliases/providers';

/** What a new chat of one provider starts with, in the provider's own IDs. */
export interface NewChatDefault {
  /** The permission mode, or null to leave the one Paseo picks. */
  modeId: string | null;

  /** The effort (thinking option), or null to leave the one Paseo picks. */
  thinkingOptionId: string | null;
}

/** The choices of a person who has chosen nothing. A provider that is not listed is left to Paseo. */
const BUILT_IN_DEFAULTS: ReadonlyMap<string, Readonly<NewChatDefault>> = new Map([
  ['claude', { modeId: 'auto', thinkingOptionId: 'high' }],
  ['codex', { modeId: 'auto-review', thinkingOptionId: 'high' }],
  ['antigravity', { modeId: 'auto', thinkingOptionId: 'high' }],
]);

/** What a new chat of `provider` starts with when the person has chosen nothing. */
export function builtInNewChatDefaultOf(provider: string): NewChatDefault {
  return { ...(BUILT_IN_DEFAULTS.get(baseProviderId(provider)) ?? { modeId: null, thinkingOptionId: null }) };
}

/** `value` as an object to read keys from; empty when it is not one. */
function recordOf(value: unknown): Readonly<Record<string, unknown>> {
  const isRecord = (typeof value === 'object' && value !== null && !Array.isArray(value));
  return (isRecord ? (value as Record<string, unknown>) : {});
}

/** A stored ID: null and a non-empty string are choices; anything else takes `fallback`. */
function storedIdOf(value: unknown, fallback: string | null): string | null {
  return (value === null || (typeof value === 'string' && value !== '') ? value : fallback);
}

/** What a stored document holds for `provider`. A missing or invalid value takes the built-in one. */
export function newChatDefaultOf(document: unknown, provider: string): NewChatDefault {
  const providers = recordOf(recordOf(document).providers);
  // Older panels wrote the alias even though the daemon read the native key.
  const native = baseProviderId(provider);
  const key = [native, `${native}-custom`, ...Object.keys(providers)].find(
    (candidate) => Object.hasOwn(providers, candidate) && baseProviderId(candidate) === native,
  );
  const stored = recordOf(key === undefined ? undefined : providers[key]);
  const builtIn = builtInNewChatDefaultOf(provider);
  return {
    modeId: storedIdOf(stored.modeId, builtIn.modeId),
    thinkingOptionId: storedIdOf(stored.thinkingOptionId, builtIn.thinkingOptionId),
  };
}
