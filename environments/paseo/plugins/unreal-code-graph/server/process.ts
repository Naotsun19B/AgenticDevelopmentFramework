import { spawn } from 'node:child_process';

import { lines, record, requestLine, type Fields } from '../shared/protocol';
import { desktop, type Binding } from './targets';

/** Own one ordered pipe. Invalid or late replies cannot move to a replacement connection. */
export function connect(
  target: Binding,
  deliver: (message: Fields, command?: Fields, replay?: boolean) => Promise<void>,
  failed: () => void,
): { send(line: string): boolean; close(): void } {
  const child = spawn(desktop(target), ['--embed', '--db', target.database, '--label', target.label], {
    env: { ...process.env, UCG_EMBED_DATA_ONLY: '1' },
    windowsHide: true,
    shell: false,
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd: target.bin,
  });
  const queue: { line: string; replay: boolean }[] = [];
  let current: Fields | undefined;
  let restoring = false;
  let isClosed = false;
  let isReady = false;
  let delivering = false;
  let active = 0;
  let last = 0;
  let timer = setTimeout(fail, 15000);

  function close(): void {
    if (isClosed) {
      return;
    }
    isClosed = true;
    clearTimeout(timer);
    queue.length = 0;
    child.stdin.end();
    const grace = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
      }
    }, 1500);
    grace.unref();
    child.once('close', () => clearTimeout(grace));
  }

  function fail(): void {
    if (!isClosed) {
      close();
      failed();
    }
  }

  function pump(): void {
    if (!isClosed && !delivering && !active && queue.length) {
      const { line, replay } = queue.shift()!;
      const request = JSON.parse(line);
      current = request.command;
      restoring = replay;
      active = request.id;
      timer = setTimeout(fail, 50000);
      child.stdin.write(line);
    }
  }

  const decode = lines((message) => {
    if (isClosed) {
      return;
    }

    if (!isReady) {
      if (
        message.type !== 'ready' ||
        message.version !== 1 ||
        message.label !== target.label ||
        (message.dataOnly !== true && (typeof message.html !== 'string' || !message.html.includes('ucg.connect')))
      ) {
        throw new Error('old');
      }
      // Older UCG releases include a complete application. Never send it to this panel.
      delete message.html;
      message.dataOnly = true;
      isReady = true;
    } else {
      if (!active || message.type !== 'result' || message.id !== active) {
        throw new Error('invalid');
      }
      record(message.data);
    }
    clearTimeout(timer);
    active = 0;
    delivering = true;
    void deliver(message, current, restoring).then(() => {
      delivering = false;
      pump();
    }).catch(fail);
  });
  child.stderr.resume();
  child.once('error', fail);
  child.once('close', fail);
  child.stdin.on('error', fail);
  child.stdout.on('error', fail);
  child.stdout.on('data', (chunk: Buffer) => {
    try {
      decode(chunk);
    } catch {
      fail();
    }
  });

  return {
    close,
    send(line) {
      const request = record(JSON.parse(line));
      const validated = requestLine(request, target.label);
      if (isClosed || !isReady || Number(request.id) <= last || queue.length >= 32) {
        return false;
      }
      last = Number(request.id);
      queue.push({ line: validated, replay: request.replay === true });
      pump();
      return true;
    },
  };
}
