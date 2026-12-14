import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

/** Only unique equivalence keys override the per-host project identity. */
export const PROJECT_KEYS = defineRpc({
  name: 'todo.project-keys',
  input: z.object({}),
  output: z.array(z.object({ id: z.string(), key: z.string() })),
});
