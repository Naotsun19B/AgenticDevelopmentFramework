import type { PluginServerContext } from '@getpaseo/plugin/server';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

import { pythonCommand, userDataDirectory } from './server/vendored-modules/python-command/python-command';
import { listProcesses, PROCESS_LIST, readStatus, STATUS, updateSettings } from './shared/contracts';

const DIRECTORY = path.join(userDataDirectory(), 'state', 'resource-control');
const CONTROLLER = path.join(userDataDirectory(), 'bin', 'resource_control.py');

function cpuTimes(): number[] {
  const processors = os.cpus();
  return [
    processors.reduce((sum, processor) => sum + processor.times.idle, 0),
    processors.reduce((sum, processor) => sum + Object.values(processor.times).reduce((left, right) => left + right), 0),
  ];
}

/** Reuse one interpreter across sidebar refreshes. No sampling runs between requests. */
function startReader() {
  const child = spawn(pythonCommand(), ['-I', CONTROLLER, DIRECTORY, '--serve'], {
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const lines = createInterface({ input: child.stdout });
  let failure: Error | undefined;
  const stop = (): void => {
    lines.close();
    child.kill();
  };
  const fail = (error: Error): void => {
    failure = error;
    stop();
  };
  child.on('error', fail);
  child.stdin.on('error', fail);
  child.stdout.on('error', fail);
  child.on('exit', () => lines.close());
  const replies = lines[Symbol.asyncIterator]();
  return {
    stop,
    async read() {
      const timeout = setTimeout(stop, 5000);
      try {
        child.stdin.write('\n');
        const reply = await replies.next();
        if (reply.done) {
          throw failure ?? new Error('RESOURCE_CONTROL_NO_RESPONSE');
        }
        return STATUS.parse(JSON.parse(reply.value));
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}

/** Share simultaneous reads across devices and release the reader after the last poll. */
export default function contribute(server: PluginServerContext): () => void {
  let previous = cpuTimes();
  let reader: ReturnType<typeof startReader> | undefined;
  let idle: NodeJS.Timeout | undefined;
  let lastSample = Date.now();
  let total: number | null = null;
  const close = (): void => {
    clearTimeout(idle);
    reader?.stop();
    reader = undefined;
  };
  async function sample() {
    if (process.platform !== 'win32') {
      throw new Error('RESOURCE_CONTROL_WINDOWS_ONLY');
    }

    clearTimeout(idle);
    reader ??= startReader();
    try {
      const snapshot = await reader.read();
      const now = Date.now();
      if (now - lastSample >= 500) {
        const current = cpuTimes();
        const elapsed = current[1] - previous[1];
        const busy = 1 - (current[0] - previous[0]) / elapsed;
        total = (elapsed > 0 && now - lastSample < 10000 ? Math.max(0, Math.min(100, Math.round(100 * busy))) : null);
        previous = current;
        lastSample = now;
      }
      idle = setTimeout(close, 15000);
      return { ...snapshot, total };
    } catch (error) {
      close();
      throw error;
    }
  }

  let pending: ReturnType<typeof sample> | undefined;
  server.handle(readStatus, () => {
    pending ??= sample().finally(() => { pending = undefined; });
    return pending;
  });

  // Keep the host's process list out of the routinely polled sidebar status.
  server.handle(listProcesses, async () => {
    const { stdout } = await promisify(execFile)(pythonCommand(), ['-I', CONTROLLER, '--processes'], {
      windowsHide: true,
      timeout: 5000,
    });
    return PROCESS_LIST.parse(JSON.parse(stdout));
  });

  server.handle(updateSettings, async (settings) => {
    await mkdir(DIRECTORY, { recursive: true });
    const temporary = path.join(DIRECTORY, randomUUID() + '.tmp');
    try {
      await writeFile(temporary, JSON.stringify(settings), 'utf8');
      await rename(temporary, path.join(DIRECTORY, 'settings.json'));
    } finally {
      await rm(temporary, { force: true });
    }
    return settings;
  });
  return close;
}
