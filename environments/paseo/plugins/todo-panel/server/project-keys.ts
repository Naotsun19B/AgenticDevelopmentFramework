import { createHostClient } from '@getpaseo/client/node';

import { daemonConnection } from './vendored-modules/daemon-connections/connection';

/** Client snapshots omit the equivalence key used for the sidebar's project icon. */
export async function projectKeys(): Promise<{ id: string; key: string }[]> {
  const { address, auth } = daemonConnection();
  const client = createHostClient(address, {
    clientId: 'adf-todo-' + process.pid,
    clientType: 'cli',
    ...auth,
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
