import { defineRpc, defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

const SCOPE = z.object({
  workspace: z.string().min(1).max(256),
  panel: z.string().min(1).max(256),
  target: z.string().max(80),
});

const PATH = z.string().min(1).max(360).regex(/^[a-z]:[\\/][^:*?"<>|\x00-\x1f\u202a-\u202e\u2066-\u2069]+$/iu);
const LABEL = z.string().regex(/^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,79}$/u);
/** Validate the draft before starting the local approval. */
export const ACTION = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('browse'), field: z.enum(['exe', 'existing', 'new']) }),
  z.object({ kind: z.literal('test'), executable: PATH, database: PATH, create: z.boolean() }),
  z.object({
    kind: z.literal('save'),
    ticket: z.string().uuid(),
    label: LABEL,
    previous: z.union([LABEL, z.literal('')]),
    readers: z.literal(true),
    engine: z.boolean(),
    updates: z.boolean(),
  }),
]);
const RESULT = z.union([
  z.enum(['saved', 'cancel', 'failed', 'busySetup', 'windowsOnly', 'mismatch', 'old', 'missingTool', 'expired']),
  z.object({ path: PATH }),
  z.object({ ticket: z.string().uuid(), rows: z.array(z.object({ label: LABEL, engine: z.string() })) }),
]);

/** Proposals require local approval before any access to the supplied files. */
export type SetupAction = z.infer<typeof ACTION>;
/** Private response for the requesting panel. */
export type SetupResult = z.infer<typeof RESULT>;

/** Omit the proposal for the existing Windows settings manager. */
export const SETUP = defineSubscription({
  name: 'graph.setup',
  input: SCOPE.pick({ workspace: true }).extend({ proposal: ACTION.optional() }).strict(),
  event: RESULT,
});

/** A subscription owns one process. Only the subscriber receives its random key and output. */
export const WATCH = defineSubscription({
  name: 'graph.watch',
  input: SCOPE.extend({ directory: z.string().min(1).optional() }),
  event: z.string().max(65536),
});

/** Return only acceptance through RPC. Large results go to the owning subscription. */
export const SEND = defineRpc({
  name: 'graph.send',
  input: SCOPE.extend({ key: z.string().length(64), line: z.string().max(32768) }),
  output: z.boolean(),
});

/** Obtain the provider defaults without starting an agent. */
export const DEFAULTS = defineRpc({
  name: 'graph.defaults',
  input: z.object({ provider: z.string() }),
  output: z.object({ modeId: z.string().nullable(), thinkingOptionId: z.string().nullable() }),
});
