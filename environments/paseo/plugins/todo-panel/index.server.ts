import type { PluginServerContext } from '@getpaseo/plugin/server';

import { projectKeys } from './server/project-keys';
import { newChatDefaultForStart } from './server/vendored-modules/new-chat-defaults/store';
import { createStore } from './server/vendored-modules/todo/store';
import { CHAT_DEFAULTS } from './shared/chat-defaults';
import { PROJECT_KEYS } from './shared/project-keys';
import { TODO_RPC } from './shared/vendored-modules/todo/rpc';

/** Reminders run even when all panel tabs are closed. */
export default function contribute(server: PluginServerContext): () => void {
  const store = createStore();
  server.handle(CHAT_DEFAULTS, ({ provider }) => newChatDefaultForStart(provider));
  server.handle(PROJECT_KEYS, () => projectKeys());
  server.handle(TODO_RPC, (command) => store.dispatch(command));

  function check(): void {
    void store.remind(async (item) => {
      const result = await server.notifications.send({
        title: 'TODO reminder',
        body: item.text.slice(0, 240),
        key: item.id,
        open: { type: 'screen', screenId: 'todo-panel' },
      });
      return result.status !== 'rate_limited';
    }).catch((error: unknown) => console.error('[todo-panel]', error));
  }

  check();
  const timer = setInterval(check, 30000);
  return () => clearInterval(timer);
}
