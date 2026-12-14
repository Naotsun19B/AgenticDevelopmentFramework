import type { PluginServerContext } from '@getpaseo/plugin/server';

import { detectRepository, githubActions, overview } from './server/vendored-modules/github-actions/actions';
import { DISPATCH, HISTORY, JOBS, LOG, OVERVIEW, type Summary, type Target } from './shared/contracts';

/** Bind GitHub operations to workspaces discovered by the daemon. */
export default function contribute(server: PluginServerContext): () => void {
  const watched = new Map<string, Summary>();
  const cache = new Map<string, { expires: number; value: Promise<Omit<Summary, 'workspaceId'>> }>();

  const read = async (repository: string): Promise<Omit<Summary, 'workspaceId'>> => {
    try {
      return { repository, ...await overview(githubActions(repository)) };
    } catch (error) {
      return { repository, workflows: [], jobs: [], error: String(error) };
    }
  };

  server.handle(OVERVIEW, async (_input, { paseo }) => {
    const results: Summary[] = [];
    let cursor: string | undefined;
    do {
      const listing = await paseo.workspaces.list({ page: { limit: 200, cursor } });
      await Promise.all(listing.entries.map(async (workspace) => {
        const directory = workspace.workspaceDirectory ?? workspace.projectRootPath;
        if (workspace.archivingAt || !directory) {
          return;
        }

        const repository = await detectRepository(directory);
        if (!repository) {
          return;
        }

        let entry = cache.get(repository);
        if (!entry || entry.expires <= Date.now()) {
          entry = { expires: Date.now() + 90000, value: read(repository) };
          cache.set(repository, entry);
        }

        const snapshot = await entry.value;
        if (snapshot.current && snapshot.current.status !== 'completed') {
          entry.expires = Math.min(entry.expires, Date.now() + 10000);
        }

        results.push({ workspaceId: workspace.id, ...snapshot });
      }));
      cursor = (listing.pageInfo.hasMore ? listing.pageInfo.nextCursor ?? undefined : undefined);
    } while (cursor);

    watched.clear();
    for (const result of results) {
      watched.set(result.workspaceId, result);
    }

    for (const repository of cache.keys()) {
      if (!results.some((result) => result.repository === repository)) {
        cache.delete(repository);
      }
    }

    return results;
  });

  const actionsFor = (target: Readonly<Target>) => {
    const workspace = watched.get(target.workspaceId);
    if (workspace?.repository !== target.repository ||
      !workspace.workflows.some((entry) => entry.id === target.workflowId)) {
      throw new Error('Workflow no longer available. Reopen the menu.');
    }

    return githubActions(workspace.repository);
  };

  server.handle(HISTORY, (target) => actionsFor(target).runs(target.workflowId));
  server.handle(JOBS, (target) => actionsFor(target).jobs(target.runId));
  server.handle(LOG, (target) => actionsFor(target).log(target.runId));
  server.handle(DISPATCH, async (target) => {
    await actionsFor(target).dispatch(target.workflowId, target.reference, target.inputs);
    cache.delete(target.repository);

    return true;
  });

  return () => {
    watched.clear();
    cache.clear();
  };
}
