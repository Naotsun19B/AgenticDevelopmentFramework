import type { PluginServerContext } from '@getpaseo/plugin/server';

import { newChatDefaultForStart } from './server/vendored-modules/new-chat-defaults/store';
import { newChatDefaultRead } from './shared/contracts';

/** Serves the person's new-chat choices, read from their file each time a draft asks. */
export default function contribute(server: PluginServerContext): () => void {
  server.handle(newChatDefaultRead, ({ provider }) => newChatDefaultForStart(provider));
  return () => {};
}
