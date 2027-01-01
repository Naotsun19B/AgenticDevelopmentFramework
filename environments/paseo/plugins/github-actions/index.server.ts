import type { PluginServerContext } from '@getpaseo/plugin/server';

import { discovery, limitConcurrency, repositoryCache } from './server/overview-cache';
import { detectRepository, githubActions, overview } from './server/vendored-modules/github-actions/actions';
import { DISPATCH, HISTORY, JOBS, LOG, OVERVIEW, type Summary, type Target } from './shared/contracts';

/** Bind GitHub operations to workspaces discovered by the daemon. */
export default function contribute(server: PluginServerContext): () => void {
  const watched = new Map<string, Summary>();
  let isDisposed = false;
  const discover = discovery<Map<string, string>>();
  const probe = limitConcurrency(4);

  const read = async (repository: string): Promise<Omit<Summary, 'workspaceId'>> => {
    try {
      return { repository, ...await overview(githubActions(repository)) };
    } catch (error) {
      return { repository, workflows: [], jobs: [], error: String(error) };
    }
  };

  const cache = repositoryCache(read, (snapshot) => (
    snapshot.error || (snapshot.current && snapshot.current.status !== 'completed') ? 10000 : 90000
  ));

  server.handle(OVERVIEW, async (_input, { paseo }) => {
    const workspaces = await discover(async () => {
      const directories = new Map<string, Promise<string | undefined>>();
      const mapping = new Map<string, string>();
      let cursor: string | undefined;
      do {
        const listing = await paseo.workspaces.list({ page: { limit: 200, cursor } });
        await Promise.all(listing.entries.map(async (workspace) => {
          const directory = workspace.workspaceDirectory ?? workspace.projectRootPath;
          if (workspace.archivingAt || !directory) {
            return;
          }

          const detected = directories.get(directory) ?? probe(() => detectRepository(directory));
          directories.set(directory, detected);
          const repository = await detected;
          if (repository) {
            mapping.set(workspace.id, repository);
          }
        }));
        cursor = (listing.pageInfo.hasMore ? listing.pageInfo.nextCursor ?? undefined : undefined);
      } while (cursor);
      return mapping;
    });

    if (isDisposed) {
      return [];
    }

    cache.retain(new Set(workspaces.values()));
    watched.clear();
    for (const [workspaceId, repository] of workspaces) {
      const snapshot = cache.lookup(repository);
      if (snapshot) {
        watched.set(workspaceId, { workspaceId, ...snapshot });
      }
    }

    return [...watched.values()];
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
    if (!isDisposed) {
      cache.invalidate(target.repository);
      cache.lookup(target.repository);
    }

    return true;
  });

  return () => {
    isDisposed = true;
    watched.clear();
    cache.retain(new Set());
  };
}
