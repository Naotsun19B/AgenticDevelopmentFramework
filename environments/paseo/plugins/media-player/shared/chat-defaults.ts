import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

/** Use the configured mode and effort when the workspace has no previous chat. */
export const CHAT_DEFAULTS = defineRpc({
  name: 'media-player.new-chat-default',
  input: z.object({ provider: z.string().min(1) }),
  output: z.object({ modeId: z.string().nullable(), thinkingOptionId: z.string().nullable() }),
});
