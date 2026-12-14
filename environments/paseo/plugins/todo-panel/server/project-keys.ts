import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { createHostClient } from '@getpaseo/client/node';

/** Client snapshots omit the equivalence key used for the sidebar's project icon. */
export async function projectKeys(): Promise<{ id: string; key: string }[]> {
  const home = process.env.PASEO_HOME ?? join(homedir(), '.paseo');
  const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
  const client = createHostClient(config.daemon?.listen || '127.0.0.1:6767', {
    clientId: 'adf-todo-' + process.pid,
    clientType: 'cli',
    localCredential: () => readFileSync(join(home, 'local-credential'), 'utf8').trim(),
    connectTimeoutMs: 5000,
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    const { projects } = await client.listProjects();
    const counts = new Map<string, number>();
    for (const { projectKey } of projects) {
      if (projectKey) {
        counts.set(projectKey, (counts.get(projectKey) ?? 0) + 1);
      }
    }

    return projects.flatMap(({ projectId, projectKey }) => (
      projectKey && counts.get(projectKey) === 1 ? [{ id: projectId, key: projectKey }] : []
    ));
  } finally {
    await client.close();
  }
}
