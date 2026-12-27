import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { z } from 'zod';

import { DIALOG } from './dialog';
import { canonical, desktop, labelsOf, refresh, registry, resolveTargets, TARGET, verify } from './targets';

const REQUEST = z.object({
  action: z.enum(['test', 'save', 'remove']),
  previous: z.string(),
  bin: z.string(),
  database: z.string(),
  label: z.string(),
  create: z.boolean(),
  readers: z.boolean(),
  updates: z.boolean(),
  engineRoot: z.string(),
  engineLabel: z.string(),
});

/** Only the local dialog can submit paths or consent. Never expose this function as an RPC. */
export function editor(workspace: string, root: string, signal: AbortSignal) {
  const { settings, daemon, data } = registry();
  const entries = z.array(TARGET.passthrough()).parse(JSON.parse(data.replace(/^\uFEFF/, '')));
  const local = resolveTargets(entries, daemon, workspace, root);

  function check(): void {
    signal.throwIfAborted();
    const latest = registry();
    if (latest.daemon !== daemon || latest.data !== data || latest.settings !== settings) {
      throw new Error('changed');
    }
  }

  async function submit(input: unknown): Promise<unknown> {
    const request = REQUEST.parse(input);
    check();
    const retained = entries.filter((item) =>
      item.daemon !== daemon || item.workspace !== workspace || item.label !== request.previous);
    if (request.previous && retained.length === entries.length) {
      throw new Error('missing');
    }

    if (request.action !== 'remove') {
      const target = TARGET.parse({
        daemon, workspace, root,
        bin: request.bin,
        database: request.database,
        label: (request.action === 'test' ? 'probe' : request.label),
        allowAuthenticatedReaders: (request.action === 'test' || request.readers),
        allowIndex: request.updates,
        engine: (request.action === 'save' && request.engineLabel ?
          { label: request.engineLabel, root: request.engineRoot } : undefined),
      });
      desktop(target);
      if (existsSync(target.database) === request.create) {
        throw new Error('database');
      }

      if (request.action === 'test') {
        if (request.create) {
          return [];
        }

        const rows = await labelsOf(target, signal);
        return rows.flatMap((item) => {
          const engine = rows.find((other) => other.label === item.engine);
          if (
            !existsSync(item.root) ||
            canonical(item.root) !== canonical(root) ||
            (item.engine && !engine)
          ) {
            return [];
          }
          return [{ label: item.label, engineLabel: engine?.label ?? '', engineRoot: engine?.root ?? '' }];
        });
      }

      retained.push(target);
      resolveTargets(retained, daemon, workspace, root);
      if (request.create) {
        // Initial creation is independent of granting ongoing write access.
        await refresh({ ...target, allowIndex: true }, signal);
      }
      if (await verify(target, signal) === null) {
        throw new Error('missingDatabase');
      }
    } else if (!request.previous) {
      throw new Error('missing');
    }

    check();
    mkdirSync(dirname(settings), { recursive: true });
    const temporary = settings + '.' + randomUUID();
    writeFileSync(temporary, JSON.stringify(retained, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    try {
      renameSync(temporary, settings);
    } catch (reason) {
      unlinkSync(temporary);
      throw reason;
    }
    return true;
  }

  return { initial: { daemon, workspace, root, local }, submit };
}

/** Run a fixed script with a private JSON pipe. No command text comes from Paseo. */
export async function configure(workspace: string, root: string, signal: AbortSignal): Promise<'saved' | 'cancel'> {
  const form = editor(workspace, root, signal);
  const executable = join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const command = Buffer.from(DIALOG, 'utf16le').toString('base64');
  const child = spawn(executable, ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', command], {
    windowsHide: true,
    cwd: dirname(executable),
    stdio: ['pipe', 'pipe', 'ignore'],
    signal,
  });
  const stream = createInterface({ input: child.stdout });
  const exited = new Promise<boolean>((resolve) => {
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
  });
  child.stdin.on('error', () => child.kill());
  const reply = (value: unknown): boolean => child.stdin.write(JSON.stringify(value) + '\n');
  try {
    reply(form.initial);
    for await (const line of stream) {
      try {
        const result = await form.submit(JSON.parse(line));
        if (result === true) {
          return 'saved';
        }
        reply({ rows: result });
      } catch {
        reply({ error: true });
      }
    }
    if (!await exited) {
      throw new Error('dialog');
    }
    return 'cancel';
  } finally {
    stream.close();
    child.kill();
  }
}
