import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

/** Read Plugin Settings > New Chat when no previous workspace chat is available. */
export const CHAT_DEFAULTS = defineRpc({
  name: 'todo.new-chat-default',
  input: z.object({ provider: z.string().min(1) }),
  output: z.object({ modeId: z.string().nullable(), thinkingOptionId: z.string().nullable() }),
});
