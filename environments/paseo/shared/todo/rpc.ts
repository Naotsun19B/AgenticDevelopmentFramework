import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

import type { Board } from './model';

const COLOR = z.string().regex(/^#[0-9a-f]{6}$/i).optional();

const TASK_FIELDS = {
  text: z.string(),
  categories: z.array(z.string()),
  projects: z.array(z.union([z.string(), z.object({ id: z.string(), name: z.string(), color: COLOR })])),
  due: z.number().nullable(),
  reminder: z.number().nullable(),
  links: z.array(z.string()),
  uploads: z.array(z.object({ name: z.string(), data: z.string() })),
};

/** Directory choices live on the daemon, even on remote clients. */
export const FOLDERS = defineRpc({
  name: 'todo.folders',
  input: z.object({ path: z.string() }),
  output: z.array(z.string()),
});

/** Both plugins expose the same validated commands against the host's store. */
export const TODO_RPC = defineRpc({
  name: 'todo.board',
  input: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('read') }),
    z.object({ kind: z.literal('folder'), folder: z.string() }),
    z.object({ kind: z.literal('category'), id: z.string().optional(), name: z.string(), color: COLOR }),
    z.object({ kind: z.literal('removeCategory'), id: z.string() }),
    z.object({ kind: z.literal('delete'), id: z.string() }),
    z.object({ kind: z.literal('done'), id: z.string(), isDone: z.boolean() }),
    z.object({ kind: z.literal('add'), ...TASK_FIELDS }),
    z.object({ kind: z.literal('edit'), id: z.string(), retainedCopies: z.array(z.string()), ...TASK_FIELDS }),
  ]),
  output: z.custom<Board>(),
});
