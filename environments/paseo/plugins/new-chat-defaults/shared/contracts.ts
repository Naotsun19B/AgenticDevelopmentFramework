import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

/**
 * Reads the mode and effort a new chat of a provider starts with, as chosen in Plugin Settings >
 * New Chat. A null one is left as Paseo picked it.
 */
export const newChatDefaultRead = defineRpc({
  name: 'new-chat-defaults.read',
  input: z.object({ provider: z.string().min(1) }),
  output: z.object({
    modeId: z.string().nullable(),
    thinkingOptionId: z.string().nullable(),
  }),
});
