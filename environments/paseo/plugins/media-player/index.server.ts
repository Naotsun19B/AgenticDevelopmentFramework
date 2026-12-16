import type { PluginServerContext } from '@getpaseo/plugin/server';

import { newChatDefaultForStart } from './server/vendored-modules/new-chat-defaults/store';
import { CHAT_DEFAULTS } from './shared/chat-defaults';

/** Resolve user preferences on the daemon that owns the video workspace. */
export default function contribute(server: PluginServerContext): () => void {
  server.handle(CHAT_DEFAULTS, ({ provider }) => newChatDefaultForStart(provider));
  return () => {};
}
