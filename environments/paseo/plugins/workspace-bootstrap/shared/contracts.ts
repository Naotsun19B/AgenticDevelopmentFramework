import { defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

/**
 * Keeps the bootstrap running while an app is connected. The daemon hands a
 * plugin its Paseo client only inside a handler, so each connected app holds
 * this subscription open to lend the server one. No event is ever sent.
 */
export const workspaceBootstrapWatch = defineSubscription({
  name: 'workspace-bootstrap.watch',
  input: z.object({}),
  event: z.object({}),
});
