import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, resolve, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';

const EXECUTE = promisify(execFile);
const ABSOLUTE = z.string().refine(isAbsolute);
const LABEL = z.string().regex(/^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,79}$/u);
/** Schema for locally approved settings. */
export const TARGET = z.object({
  daemon: z.string(),
  workspace: z.string(),
  root: ABSOLUTE,
  bin: ABSOLUTE,
  database: ABSOLUTE,
  label: LABEL,
  engine: z.object({ label: LABEL, root: ABSOLUTE }).optional(),
  allowAuthenticatedReaders: z.literal(true),
  allowIndex: z.boolean().default(false),
});

/** An administrator-approved binding, never deserialized from RPC input. */
export type Binding = z.infer<typeof TARGET>;

/** Compare resolved filesystem locations, including junctions. */
export function canonical(path: string): string {
  const resolved = realpathSync.native(path);
  return (process.platform === 'win32' ? resolved.toLowerCase() : resolved);
}

/** Pin the workspace id and the actual worktree, including junction resolution. */
export function resolveTargets(config: unknown, daemon: string, workspace: string, directory: string, allowChoices = false): Binding[] {
  const targets = z.array(TARGET).parse(config).filter((entry) =>
    entry.daemon === daemon && entry.workspace === workspace);
  if (targets.some((entry) => canonical(entry.root) !== canonical(directory))) {
    throw new Error('mismatch');
  }

  if (new Set(targets.map((entry) => (allowChoices ? selector(entry) : entry.label))).size !== targets.length) {
    throw new Error('mismatch');
  }

  return targets;
}

function selector(entry: Binding): string {
  const path = (existsSync(entry.database) ? canonical(entry.database) : resolve(entry.database));
  return '@' + createHash('sha256').update(JSON.stringify([entry.label, path])).digest('hex');
}

/** Expose opaque choices when a label identifies multiple databases. */
export function choices(entries: readonly Binding[]): { label: string; selector: string; title: string }[] {
  return entries.map((entry) => {
    const { label } = entry;
    if (entries.filter((item) => item.label === label).length === 1) {
      return { label, selector: label, title: label };
    }

    const id = selector(entry);
    return { label, selector: id, title: label + ' · ' + basename(entry.database) + ' · ' + id.slice(1, 9) };
  });
}

/** Read only the two application homes. Workspace files cannot opt in. */
export function registry(): { settings: string; daemon: string; data: string } {
  const settings = join(process.env.ADF_HOME || join(homedir(), '.adf'), 'config', 'unreal-code-graph.json');
  const identity = join(process.env.PASEO_HOME || join(homedir(), '.paseo'), 'server-id');
  const daemon = readFileSync(identity, 'utf8').trim();
  return { settings, daemon, data: existsSync(settings) ? readFileSync(settings, 'utf8') : '[]' };
}

/** Resolve the active workspace only. */
export function bindings(workspace: string, directory: string): Binding[] {
  const { settings, daemon, data } = registry();
  if (!existsSync(settings)) {
    return [];
  }

  return resolveTargets(JSON.parse(data.replace(/^\uFEFF/, '')), daemon, workspace, directory, true);
}

/** Reject standalone-only releases before they can open a browser. */
export function desktop(target: Binding): string {
  const executable = join(target.bin, 'ucg-desktop.exe');
  if (!existsSync(executable) || !existsSync(join(target.bin, 'ucg.exe'))) {
    throw new Error('missingTool');
  }

  for (const file of [executable, join(target.bin, 'ucg.exe')]) {
    const path = relative(canonical(target.root), canonical(file));
    if (!isAbsolute(path) && !path.startsWith('..\\') && !path.startsWith('../')) {
      throw new Error('mismatch');
    }
  }

  const image = readFileSync(executable);
  if ((!image.includes('UCG_EMBED_DATA_ONLY') && !image.includes('ucg.connect')) || !image.includes('--embed')) {
    throw new Error('old');
  }
  return executable;
}

/** Run the registered CLI on the registered DB and parse its JSON output. */
export async function run(target: Binding, args: readonly string[], signal: AbortSignal): Promise<unknown> {
  const { stdout } = await EXECUTE(join(target.bin, 'ucg.exe'), ['--db', target.database, ...args], {
    cwd: target.bin,
    windowsHide: true,
    shell: false,
    encoding: 'utf8',
    timeout: 600000,
    maxBuffer: 32 * 1024 * 1024,
    signal,
  });
  return JSON.parse(stdout);
}

const ROW = z.object({ label: z.string(), root: z.string(), engine: z.string().nullable(), files: z.number(),
  frozen: z.boolean().optional() });

/** Local DB metadata of one label. */
export type IndexLabel = z.infer<typeof ROW>;

/** Enumerate trusted local DB metadata without returning it to the client. */
export async function labelsOf(target: Binding, signal: AbortSignal): Promise<IndexLabel[]> {
  return z.object({ labels: z.array(ROW) }).parse(await run(target, ['list'], signal)).labels;
}

/** Check both readable roots before starting the GUI or modifying an index. */
export async function verify(target: Binding, signal: AbortSignal): Promise<number | null> {
  desktop(target);
  if (!existsSync(target.database)) {
    if (target.engine) {
      throw new Error('missingDatabase');
    }
    return null;
  }

  const labels = await labelsOf(target, signal);
  const project = labels.find((row) => row.label === target.label);
  const engine = labels.find((row) => row.label === target.engine?.label);
  if (
    (target.engine && (!engine || canonical(engine.root) !== canonical(target.engine.root))) ||
    (project && (project.engine !== (target.engine?.label ?? null) || canonical(project.root) !== canonical(target.root)))
  ) {
    throw new Error('mismatch');
  }
  return project?.files ?? null;
}

/** Expose counts, never doctor paths or diagnostics. */
export async function health(target: Binding, signal: AbortSignal): Promise<Record<string, unknown>> {
  const summary = z.object({
    sources_fresh: z.boolean(),
    analyses: z.array(z.object({ status: z.string(), unresolved: z.number().nullish() })),
  });
  const result = summary.extend({ shared: summary.optional() }).parse(await run(target, ['doctor', target.label], signal));
  const units = [...result.analyses, ...(result.shared?.analyses ?? [])];
  return {
    fresh: result.sources_fresh && result.shared?.sources_fresh !== false,
    units: units.length,
    complete: units.filter((unit) => unit.status === 'complete' && unit.unresolved === 0).length,
  };
}

// One writer at a time, including the first creation of a missing DB.
let writing = false;

/** Only a separate host action may refresh the configured root. Never run analysis. */
export async function refresh(target: Binding, signal: AbortSignal): Promise<void> {
  if (writing || !target.allowIndex) {
    throw new Error('denied');
  }

  writing = true;
  try {
    await verify(target, signal);
    const args = ['index', target.label, target.root];
    if (target.engine) {
      args.push('--engine', target.engine.label);
    }
    await run(target, args, signal);
  } finally {
    writing = false;
  }
}
