import { readFile, readdir } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Match only live supervisors explicitly tagged for the selected Paseo agent. */
export async function supervisorsOf(
  agentId: string,
  cwd: string,
  directory = path.join(tmpdir(), 'mcp-supervisor'),
): Promise<Map<string, { port: number; token: string } | null>> {
  const matches = new Map<string, { port: number; token: string } | null>();
  const files = await readdir(directory).catch(() => []);
  for (const file of files) {
    if (!/^\d+\.json$/.test(file)) {
      continue;
    }

    try {
      const entry = JSON.parse(await readFile(path.join(directory, file), 'utf8'));
      if (
        entry.protocol_version !== 1 ||
        entry.paseo_agent_id !== agentId ||
        path.relative(cwd, entry.working_directory) !== '' ||
        entry.supervisor_pid !== Number.parseInt(file, 10) ||
        typeof entry.control_token !== 'string' ||
        !Number.isInteger(entry.control_port)
      ) {
        continue;
      }

      process.kill(entry.supervisor_pid, 0);
      const control = { port: entry.control_port, token: entry.control_token };
      matches.set(entry.server_name, (matches.has(entry.server_name) ? null : control));
    } catch {
      // Another chat can remove an entry while we read the registry.
    }
  }

  return matches;
}

/** Keep the control token on the daemon. Never retry an uncertain restart. */
export async function restartServer(port: number, token: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(port, '127.0.0.1');
    let text = '';
    socket.setEncoding('utf8');
    socket.setTimeout(120000, () => socket.destroy(new Error('Restart timed out. Check the server before retrying.')));
    socket.once('connect', () => socket.write(JSON.stringify({ token, operation: 'restart' }) + '\n'));
    socket.once('error', reject);
    socket.once('close', () => reject(new Error('Supervisor disconnected.')));
    socket.on('data', (chunk) => {
      text += chunk;
      if (!text.includes('\n')) {
        return;
      }

      socket.destroy();
      try {
        const report = JSON.parse(text);
        if (report.ok !== true) {
          reject(new Error('Supervisor restart failed.'));
          return;
        }

        resolve((report.needs_reconnect ? 'Restarted. Reload the session for new tools.' : 'Restarted.'));
      } catch {
        reject(new Error('Invalid supervisor response.'));
      }
    });
  });
}
