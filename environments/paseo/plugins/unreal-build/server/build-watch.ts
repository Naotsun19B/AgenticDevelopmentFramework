// Watches the UE builds of the daemon's workspaces and serves them to clients.
//
// A workspace's UE projects are its own folder and the folders right under it
// that hold a .uproject (a repository that keeps the project one level down).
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

import { readdir } from 'node:fs/promises';
import path from 'node:path';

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

/** Folders under a workspace never searched for a .uproject: a UE project's own output and tooling. */
const SKIPPED_SUBFOLDERS: ReadonlySet<string> = new Set([
  'Binaries',
  'Build',
  'Config',
  'Content',
  'DerivedDataCache',
  'Intermediate',
  'Plugins',
  'Saved',
  'Source',
  'node_modules',
]);

/** The longest notification body sent. */
const NOTIFICATION_BODY_LIMIT = 300;

/** The Paseo client handlers and hooks receive. */
type PaseoClient = PluginHandlerContext['paseo'];

/** One UE project the watch reads, and the workspaces that contain it. */
interface WatchedProject {
  // The project's root folder as found.
  projectRoot: string;

  // The workspaces whose folder is the project or holds it, in listing order.
  workspaceIds: string[];

  // True when the folder holds a .uproject; a workspace folder without one is only read for a build record.
  isProject: boolean;
}

/** A folder the watch reads, and whether it is a UE project of its own. */
interface FoundFolder {
  // The folder as found.
  folder: string;

  // True when it holds a .uproject.
  isProject: boolean;
}

/** The key two spellings of one folder share: resolved, forward slashes, and case-folded on Windows. */
function folderKey(folder: string): string {
  const resolved = path.resolve(folder).replace(/\\/g, '/');
  return (process.platform === 'win32' ? resolved.toLowerCase() : resolved);
}

/** Whether a folder listing holds a .uproject. */
function hasUproject(names: readonly string[]): boolean {
  return names.some((name) => name.endsWith('.uproject'));
}

/** The folder itself and its direct subfolders that hold a .uproject. */
async function projectFoldersOf(workspaceDirectory: string): Promise<FoundFolder[]> {
  let entries;
  try {
    entries = await readdir(workspaceDirectory, { withFileTypes: true });
  } catch {
    return [];
  }

  const folders: FoundFolder[] = [
    { folder: workspaceDirectory, isProject: hasUproject(entries.map((entry) => entry.name)) },
  ];

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || SKIPPED_SUBFOLDERS.has(entry.name)) {
      continue;
    }

    const subfolder = path.join(workspaceDirectory, entry.name);
    try {
      if (hasUproject(await readdir(subfolder))) {
        folders.push({ folder: subfolder, isProject: true });
      }
    } catch {
      // A folder that cannot be listed holds no project we could read either.
    }
  }

  return folders;
}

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

  const refreshWorkspaces = async (client: PaseoClient): Promise<void> => {
    const found = new Map<string, WatchedProject>();
    let cursor: string | undefined;
    do {
      const listing = await client.workspaces.list({ page: { limit: WORKSPACE_PAGE_LIMIT, cursor } });
      for (const workspace of listing.entries) {
        const directory = workspace.workspaceDirectory ?? workspace.projectRootPath;
        if (workspace.archivingAt || !directory) {
          continue;
        }

        for (const { folder, isProject } of await projectFoldersOf(directory)) {
          const key = folderKey(folder);
          const project = found.get(key) ?? { projectRoot: folder, workspaceIds: [], isProject };
          if (!project.workspaceIds.includes(workspace.id)) {
            project.workspaceIds.push(workspace.id);
          }
          found.set(key, project);
        }
      }
      cursor = (listing.pageInfo.hasMore ? (listing.pageInfo.nextCursor ?? undefined) : undefined);
    } while (cursor !== undefined);

    projects = found;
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
    if (notice === undefined) {
      return;
    }

    server.notifications.send({
      ...notice,
      key: `${key}|${build.startedAt}`,
      open: { type: 'workspace', workspaceId: project.workspaceIds[0] },
    }).then((sendResult) => {
      // Logged so a notification that never showed up can be told from one that was dropped.
      console.log(`[unreal-build] notification "${notice.title}": ${sendResult.status}`);
    }).catch((error: unknown) => {
      console.error('[unreal-build] could not send the notification:', error);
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
      if (paseo !== undefined && nowMs - workspacesReadAtMs > WORKSPACE_REFRESH_MS) {
        workspacesReadAtMs = nowMs;
        await refreshWorkspaces(paseo).catch((error: unknown) => {
          console.error('[unreal-build] could not list the workspaces:', error);
        });
      }

      const builds: UnrealBuildState[] = [];
      for (const [key, project] of projects) {
        const read = await readProjectBuild(project.projectRoot, nowMs);
        if (read.kind === 'build') {
          lastBuilds.set(key, read.build);
          notifyWhenFinished(key, project, read.build, read.shouldNotifyFinish);
        } else if (read.kind === 'none') {
          lastBuilds.delete(key);
          runningBuilds.delete(key);
        }

        const build = lastBuilds.get(key);
        if (build !== undefined) {
          builds.push(...project.workspaceIds.map((workspaceId) => ({ ...build, workspaceId })));
        }
      }

      const shownProjects: UnrealProject[] = [];
      for (const project of projects.values()) {
        if (project.isProject) {
          shownProjects.push(...project.workspaceIds.map((workspaceId) => ({
            workspaceId,
            projectRoot: project.projectRoot.replace(/\\/g, '/'),
            projectName: path.basename(project.projectRoot),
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
      console.error('[unreal-build] poll failed:', error);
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
    const project = projects.get(folderKey(projectRoot));
    if (project === undefined || (shouldBeProject && !project.isProject)) {
      throw new Error(`not a watched UE project: ${projectRoot}`);
    }

    return project;
  };

  server.handle(unrealBuildLogTail, async ({ projectRoot }) => {
    return { lines: await readLogTail(watchedProject(projectRoot, false).projectRoot) };
  });

  server.handle(unrealTaskRun, async ({ workspaceId, projectRoot, action, testPattern }, { paseo: client }) => {
    const project = watchedProject(projectRoot, true);
    if (!project.workspaceIds.includes(workspaceId)) {
      throw new Error(`the workspace does not hold the project: ${projectRoot}`);
    }

    // Every task builds, or starts an editor on the binaries a build is writing.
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

  server.handle(unrealBuildStop, async ({ projectRoot, startedAt, isForced }) => {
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
