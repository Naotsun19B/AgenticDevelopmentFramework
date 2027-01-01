import type { PluginServerContext } from '@getpaseo/plugin/server';
import { homedir } from 'node:os';
import path from 'node:path';

import { appendRecord, readMetrics } from './server/recorder';
import { RECORD } from './shared/contracts';

/** Store each batch on its own daemon. RPC completion acknowledges the disk write. */
export default function contribute(server: PluginServerContext): () => void {
  const directory = path.join(process.env.ADF_HOME || path.join(homedir(), '.adf'), 'state', 'android-performance');
  const log = path.join(process.env.PASEO_HOME || path.join(homedir(), '.paseo'), 'daemon.log');
  let writes = Promise.resolve();
  server.handle(RECORD, async (input) => {
    const receivedMs = Date.now();
    const daemon = await readMetrics(log, receivedMs).catch(() => null);
    const write = writes.then(() => appendRecord(directory, { ...input, receivedMs, daemon }));
    writes = write.catch(() => {});
    await write;
    return { receivedMs, running: daemon?.running ?? null, loopMs: daemon?.loopMs ?? null };
  });
  return () => {};
}
