// Watches the UE builds of the daemon's workspaces and serves them to clients.
//
// Worktrees share menus. Each command has only one badge owner.
// Their build files are polled every few seconds; every subscribed client gets
// the whole list again when a build moves. A build that was seen running sends
// one notification when it ends, if its record asks for it (`notify: true`:
// started with build.py's --notify, as this plugin's own builds are). An
// agent's build is not announced unless the agent was asked to. The header
// menu's RPCs start tasks in a terminal and stop builds, for watched projects only.
//
// The plugin's server has no Paseo client of its own: one arrives with every
// subscription and every agent hook, and the latest is kept to list workspaces.
// Until the first arrives (an app connects or an agent starts a turn) there is
// nothing to watch.

import { discoverProjects, folderKey, type WatchedProject } from './projects';
import { distribute, readRuns, requestStop, stateOf } from './runs';

import type { PluginHandlerContext, PluginServerContext } from '@getpaseo/plugin/server';

import {
  LIVE_PHASES,
  unrealBuildLogTail,
  unrealBuildStop,
  unrealBuildWatch,
  unrealTaskRun,
  unrealTestPattern,
  type UnrealBuildSnapshot,
  type UnrealBuildState,
  type UnrealProject,
} from '../shared/contracts';
import { stopBuild } from './build-control';
import { readLogTail, readProjectBuild, type ProjectBuild } from './build-files';
import { runTask, testPatternOf } from './task-runner';
import { formatDuration } from './vendored-modules/unreal-toolbox/build-status';

/** How often the build files are read. */
const POLL_INTERVAL_MS = 2000;

/** How often the workspace list is read again, besides on workspace hooks. */
const WORKSPACE_REFRESH_MS = 30 * 1000;

/** How many workspaces one page of the listing asks for. */
const WORKSPACE_PAGE_LIMIT = 200;

/** The longest notification body sent. */
const NOTIFICATION_BODY_LIMIT = 300;

/** The Paseo client handlers and hooks receive. */
type PaseoClient = PluginHandlerContext['paseo'];

/** The notification for a build that was seen running and has now ended; undefined for no notification. */
function finishNotice(build: ProjectBuild): { title: string; body: string } | undefined {
  const selection = [build.target, build.platform, build.configuration].filter((part) => part !== '').join(' ');
  const duration = formatDuration(build.elapsedMs);
  switch (build.phase) {
    case 'succeeded':
      return { title: `UE build succeeded: ${build.projectName}`, body: `${selection} · ${duration}` };
    case 'failed': {
      const cause = (
        build.isHookFailure ?
        'The post-build hook failed' :
        `${build.errorCount ?? '?'} error(s)`
      );
      const firstError = (build.errors.length > 0 ? `\n${build.errors[0]}` : '');
      return {
        title: `UE build failed: ${build.projectName}`,
        body: `${cause} · ${duration}${firstError}`.slice(0, NOTIFICATION_BODY_LIMIT),
      };
    }
    case 'cancelled':
      return { title: `UE build cancelled: ${build.projectName}`, body: `${selection} · ${duration}` };
    case 'interrupted':
      return { title: `UE build interrupted: ${build.projectName}`, body: 'The build.py process exited' };
    default:
      return undefined;
  }
}

/** Starts the watch and serves it; returns the cleanup that stops the polling. */
export function registerBuildWatch(server: PluginServerContext): () => void {
  // The latest Paseo client a handler or hook received.
  let paseo: PaseoClient | undefined;

  // The watched projects by folder key.
  let workspaces = new Map<string, string>();
  let monitored = new Map<string, WatchedProject>();
  let projects = new Map<string, WatchedProject>();

  // When the workspace list was last read; 0 forces a read on the next poll.
  let workspacesReadAtMs = 0;

  // The latest list, and its key without the ever-growing elapsed times.
  let snapshot: UnrealBuildSnapshot = { builds: [], projects: [] };
  let snapshotKey = '';

  // The latest readable build of each project, kept while its record is caught half-written.
  const lastBuilds = new Map<string, ProjectBuild>();

  // The start time of the build each project was last seen running, to notify once when it ends.
  const runningBuilds = new Map<string, string>();

  // The push function of each subscribed client.
  const subscribers = new Set<(event: UnrealBuildSnapshot) => Promise<void>>();

  // Set while a poll runs, so a slow disk never stacks polls.
  let isPolling = false;
  let isDiscovering = false;

  const refreshWorkspaces = async (client: PaseoClient): Promise<void> => {
    const found = new Map<string, string>();
    let cursor: string | undefined;
    do {
      const listing = await client.workspaces.list({ page: { limit: WORKSPACE_PAGE_LIMIT, cursor } });
      for (const workspace of listing.entries) {
        const directory = workspace.workspaceDirectory ?? workspace.projectRootPath;
        if (workspace.archivingAt || !directory) {
          continue;
        }

        found.set(workspace.id, directory);
      }
      cursor = (listing.pageInfo.hasMore ? (listing.pageInfo.nextCursor ?? undefined) : undefined);
    } while (cursor !== undefined);

    const discovered = await discoverProjects(found);
    projects = discovered;
    workspaces = found;
  };

  const notifyWhenFinished = (
    key: string,
    project: WatchedProject,
    build: ProjectBuild,
    shouldNotify: boolean,
  ): void => {
    if (LIVE_PHASES.includes(build.phase)) {
      runningBuilds.set(key, build.startedAt);
      return;
    }

    // Forgotten whether or not it is announced, so a build that ends unannounced is never announced later.
    const seenRunning = runningBuilds.get(key);
    runningBuilds.delete(key);
    const isAnnounced = (seenRunning === build.startedAt && shouldNotify);
    const notice = (isAnnounced ? finishNotice(build) : undefined);
    if (notice === undefined || !project.owner) {
      return;
    }

    server.notifications.send({
      ...notice,
      key: `${key}|${build.startedAt}`,
      open: { type: 'workspace', workspaceId: project.owner },
    }).then((sendResult) => {
      // Logged so a notification that never showed up can be told from one that was dropped.
      console.log(`[unreal-tasks] notification "${notice.title}": ${sendResult.status}`);
    }).catch((error: unknown) => {
      console.error('[unreal-tasks] could not send the notification:', error);
    });
  };

  const broadcast = (): void => {
    for (const push of subscribers) {
      void push(snapshot);
    }
  };

  const poll = async (): Promise<void> => {
    if (isPolling) {
      return;
    }

    isPolling = true;
    try {
      const nowMs = Date.now();
      if (!isDiscovering && paseo !== undefined && nowMs - workspacesReadAtMs > WORKSPACE_REFRESH_MS) {
        workspacesReadAtMs = nowMs;
        // Keep reading progress during slow or remote directory walks.
        isDiscovering = true;
        void refreshWorkspaces(paseo).catch((error: unknown) => {
          console.error('[unreal-tasks] could not list the workspaces:', error);
        }).finally(() => {
          isDiscovering = false;
        });
      }

      const currentProjects = projects;
      const currentWorkspaces = workspaces;
      const builds: UnrealBuildState[] = [];
      const runs = await readRuns(nowMs);
      const remaining = new Set(runs);
      monitored = new Map(currentProjects);
      for (const run of runs) {
        const key = folderKey(run.projectRoot);
        if (run.kind === 'native' && !monitored.has(key) && currentWorkspaces.has(run.origin)) {
          monitored.set(key, {
            projectRoot: run.projectRoot,
            projectName: run.projectRoot.split('/').pop()!,
            workspaceIds: [run.origin],
            isProject: false,
            tree: run.projectRoot.split('/').slice(-2).join('/'),
            treeRoot: run.projectRoot,
            owner: run.origin,
          });
        }
      }

      for (const key of lastBuilds.keys()) {
        if (!monitored.has(key)) {
          lastBuilds.delete(key);
          runningBuilds.delete(key);
        }
      }

      for (const [key, project] of monitored) {
        const native = runs.filter((run) => run.kind === 'native' && folderKey(run.projectRoot) === key);
        const read = await readProjectBuild(project.projectRoot, nowMs);
        if (read.kind === 'build') {
          lastBuilds.set(key, read.build);
          const origin = native.find((run) => run.startedAt === read.build.startedAt)?.origin;
          const owner = (origin && currentWorkspaces.has(origin) ? origin : project.owner);
          notifyWhenFinished(key, { ...project, owner }, read.build, read.shouldNotifyFinish);
        } else if (read.kind === 'none') {
          lastBuilds.delete(key);
          runningBuilds.delete(key);
        }

        const build = lastBuilds.get(key);
        if (build !== undefined) {
          const run = native.find((entry) => entry.startedAt === build.startedAt);
          if (run) {
            remaining.delete(run);
          }
          const hasNewerBuild = runs.some((entry) => (
            entry.kind === 'build' && folderKey(entry.projectRoot) === key &&
            Date.parse(entry.startedAt) > Date.parse(build.startedAt)
          ));
          if (!hasNewerBuild || LIVE_PHASES.includes(build.phase)) {
            builds.push(...distribute(build, project, currentWorkspaces, currentProjects, run));
          }
        }
      }

      for (const run of remaining) {
        const project = currentProjects.get(folderKey(run.projectRoot));
        builds.push(...distribute(stateOf(run, nowMs), project, currentWorkspaces, currentProjects, run));
      }

      const shownProjects: UnrealProject[] = [];
      for (const project of currentProjects.values()) {
        if (project.isProject) {
          shownProjects.push(...project.workspaceIds.map((workspaceId) => ({
            workspaceId,
            projectRoot: project.projectRoot.replace(/\\/g, '/'),
            projectName: project.projectName,
            tree: project.tree,
            isCurrent: project.registeredIds?.includes(workspaceId),
            treeRoot: project.treeRoot,
          })));
        }
      }

      snapshot = { builds, projects: shownProjects };
      const nextKey = JSON.stringify({
        builds: builds.map((build) => ({ ...build, elapsedMs: 0 })),
        projects: shownProjects,
      });
      if (nextKey !== snapshotKey) {
        snapshotKey = nextKey;
        broadcast();
      }
    } catch (error: unknown) {
      console.error('[unreal-tasks] poll failed:', error);
    } finally {
      isPolling = false;
    }
  };

  const takeClient = (client: PaseoClient): void => {
    const isFirst = (paseo === undefined);
    paseo = client;
    if (isFirst) {
      void poll();
    }
  };

  // Every agent hook carries a client; a new or archived workspace also changes what to watch.
  server.addHook('agent.turn.before', async (_payload, { paseo: client }) => {
    takeClient(client);
  });
  server.addHook('agent.create.after', async (_payload, { paseo: client }) => {
    takeClient(client);
  });
  server.addHook('workspace.create.after', async (_payload, { paseo: client }) => {
    workspacesReadAtMs = 0;
    takeClient(client);
  });
  server.addHook('workspace.archive.after', async (_payload, { paseo: client }) => {
    workspacesReadAtMs = 0;
    takeClient(client);
  });

  // Not async: Paseo closes a subscription once its handler's promise settles.
  server.handle(unrealBuildWatch, (_input, { push, signal, paseo: client }) => {
    subscribers.add(push);
    signal.addEventListener('abort', () => subscribers.delete(push), { once: true });
    void push(snapshot);
    takeClient(client);
  });

  // Only a watched folder is read or acted on, whatever path a client sends.
  const watchedProject = (projectRoot: string, shouldBeProject: boolean): WatchedProject => {
    const project = (shouldBeProject ? projects : monitored).get(folderKey(projectRoot));
    if (project === undefined || (shouldBeProject && !project.isProject)) {
      throw new Error(`not a watched UE project: ${projectRoot}`);
    }

    return project;
  };

  server.handle(unrealBuildLogTail, async ({ projectRoot, startedAt }) => {
    const root = watchedProject(projectRoot, false).projectRoot;
    return { lines: await readLogTail(root, startedAt) };
  });

  server.handle(unrealTaskRun, async ({ workspaceId, projectRoot, action, testPattern }, { paseo: client }) => {
    const project = watchedProject(projectRoot, true);
    if (!project.workspaceIds.includes(workspaceId)) {
      throw new Error(`the workspace does not hold the project: ${projectRoot}`);
    }

    // Every task builds, or starts an editor on the binaries a build is writing.
    if (snapshot.builds.some((task) => (
      folderKey(task.projectRoot) === folderKey(projectRoot) && LIVE_PHASES.includes(task.phase)
    ))) {
      throw new Error('A UE task is still running in this project');
    }

    const read = await readProjectBuild(project.projectRoot, Date.now());
    if (read.kind === 'build' && LIVE_PHASES.includes(read.build.phase)) {
      throw new Error('A build is running. Wait for it to finish or cancel it first');
    }

    const terminalId = await runTask(
      client,
      workspaceId,
      folderKey(project.projectRoot),
      project.projectRoot,
      action,
      testPattern ?? '',
    );
    return { terminalId };
  });

  server.handle(unrealBuildStop, async ({ projectRoot, startedAt, isForced, runId }) => {
    if (runId) {
      const match = snapshot.builds.find((task) => (
        task.runId === runId && task.startedAt === startedAt && task.projectRoot === projectRoot
      ));
      if (!match || !LIVE_PHASES.includes(match.phase)) {
        return { outcome: 'not-running' as const };
      }

      if (match.kind !== 'native') {
        await requestStop(runId);
        return { outcome: 'requested' as const };
      }
    }
    const project = watchedProject(projectRoot, false);
    const outcome = await stopBuild(project.projectRoot, startedAt, isForced);
    void poll();
    return { outcome };
  });

  server.handle(unrealTestPattern, async ({ projectRoot }) => {
    const project = watchedProject(projectRoot, true);
    return { pattern: await testPatternOf(folderKey(project.projectRoot), project.projectRoot) };
  });

  const timer = setInterval(() => void poll(), POLL_INTERVAL_MS);

  return () => clearInterval(timer);
}
