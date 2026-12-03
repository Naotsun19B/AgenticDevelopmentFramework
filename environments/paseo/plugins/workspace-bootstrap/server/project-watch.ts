// Gives each newly added project a workspace on its own folder. Paseo shows a
// project in the sidebar only through its workspaces, and adding a project
// creates none, so a project stays hidden until a chat is started in it.
//
// A project counts as new when its ID is missing from the known-projects file.
// Every project seen is recorded there, so a project whose workspaces were all
// archived on purpose is not given a new one. The first run records the
// projects that exist and creates nothing.
//
// The daemon hands a plugin its Paseo client only inside a handler, so the
// watch runs while at least one app holds the subscription open. A project
// added while no app is connected is caught when the next one connects.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import type { PluginServerContext, PluginSubscriptionContext } from '@getpaseo/plugin/server';

import { workspaceBootstrapWatch } from '../shared/contracts';
import { openOnCreatePatch } from './vendored-modules/open-on-create/marks';

/** The folder this plugin keeps its state in, in the framework's user data area. */
const STATE_DIRECTORY = path.join(
  process.env.ADF_HOME || path.join(homedir(), '.adf'),
  'state',
  'paseo',
  'workspace-bootstrap',
);

/** The IDs of every project already seen. */
const KNOWN_PROJECTS_FILE = path.join(STATE_DIRECTORY, 'known-projects.json');

/** How often the project list is read while an app is connected. */
const POLL_INTERVAL_MS = 5000;

/**
 * How long a new project is left alone before its workspaces are counted. A
 * chat started in a new folder adds the project and its workspace in quick
 * succession; waiting keeps that workspace from getting a twin.
 */
const SETTLE_DELAY_MS = 5000;

/** How many of a project's workspaces are read to tell whether it has one. */
const WORKSPACE_PAGE_LIMIT = 20;

/** The Paseo client handed to subscription handlers. */
type PaseoClient = PluginSubscriptionContext['paseo'];

/** One project as the daemon lists it. */
type ListedProject = Awaited<ReturnType<PaseoClient['projects']['list']>>['projects'][number];

/** What the known-projects file holds. */
interface KnownProjectsFile {
  // The IDs of every project seen, in no particular order.
  projectIds: string[];
}

/** The IDs in the known-projects file, or undefined when there is no usable file yet. */
async function readKnownProjects(): Promise<Set<string> | undefined> {
  let text: string;
  try {
    text = await readFile(KNOWN_PROJECTS_FILE, 'utf8');
  } catch {
    return undefined;
  }

  try {
    const parsed = JSON.parse(text) as Partial<KnownProjectsFile>;
    if (!Array.isArray(parsed.projectIds)) {
      return undefined;
    }

    return new Set(parsed.projectIds.filter((projectId): projectId is string => typeof projectId === 'string'));
  } catch {
    console.error(`[workspace-bootstrap] ${KNOWN_PROJECTS_FILE} is not valid JSON; starting over`);
    return undefined;
  }
}

/** Replaces the known-projects file, writing a sibling first so a crash leaves the old one. */
async function writeKnownProjects(projectIds: ReadonlySet<string>): Promise<void> {
  await mkdir(STATE_DIRECTORY, { recursive: true });
  const content: KnownProjectsFile = { projectIds: [...projectIds].sort() };
  const pendingFile = `${KNOWN_PROJECTS_FILE}.pending`;
  await writeFile(pendingFile, `${JSON.stringify(content, null, 2)}\n`, 'utf8');
  await rename(pendingFile, KNOWN_PROJECTS_FILE);
}

/** Whether the project has a workspace the sidebar shows: one that is not hidden or being archived. */
async function hasVisibleWorkspace(paseo: PaseoClient, projectId: string): Promise<boolean> {
  const listing = await paseo.workspaces.list({
    filter: { projectId },
    page: { limit: WORKSPACE_PAGE_LIMIT },
  });
  return listing.entries.some((workspace) => !workspace.archivingAt);
}

/**
 * Creates a workspace on the project's own folder, without a worktree or an agent, and marks it
 * so that the Q&A and Folders panels open in its Explorer (their plugins watch for the marks).
 * A host that cannot store metadata gets the workspace without the marks.
 */
async function createRootWorkspace(paseo: PaseoClient, project: ListedProject): Promise<void> {
  const workspace = await paseo.workspaces.create({
    source: { kind: 'directory', path: project.projectRootPath, projectId: project.projectId },
  });
  console.log(
    `[workspace-bootstrap] created workspace ${workspace.id} for ${project.projectDisplayName} ` +
    `(${project.projectRootPath})`,
  );

  try {
    await workspace.setMetadata(openOnCreatePatch(Date.now()));
  } catch (error: unknown) {
    console.error(`[workspace-bootstrap] could not mark workspace ${workspace.id} to open its panels:`, error);
  }
}

/** Waits the given time. */
function sleep(durationMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, durationMs));
}

/**
 * Brings the known-projects file up to date with the daemon's project list and
 * gives each new project without a workspace one on its own folder.
 */
async function reconcile(paseo: PaseoClient): Promise<void> {
  const { projects } = await paseo.projects.list();
  const knownProjects = await readKnownProjects();
  if (knownProjects === undefined) {
    await writeKnownProjects(new Set(projects.map((project) => project.projectId)));
    console.log(`[workspace-bootstrap] first run: recorded ${projects.length} existing projects`);
    return;
  }

  const listedIds = new Set(projects.map((project) => project.projectId));
  let hasChange = false;

  // A removed project is forgotten, so adding it again later counts as new.
  for (const projectId of knownProjects) {
    if (!listedIds.has(projectId)) {
      knownProjects.delete(projectId);
      hasChange = true;
    }
  }

  const newProjects = projects.filter((project) => !knownProjects.has(project.projectId));
  if (newProjects.length > 0) {
    await sleep(SETTLE_DELAY_MS);
  }

  for (const project of newProjects) {
    try {
      if (!await hasVisibleWorkspace(paseo, project.projectId)) {
        await createRootWorkspace(paseo, project);
      }
    } catch (error: unknown) {
      // Recorded all the same: retrying every poll would repeat the same failure.
      console.error(`[workspace-bootstrap] could not give ${project.projectRootPath} a workspace:`, error);
    }

    knownProjects.add(project.projectId);
    hasChange = true;
  }

  if (hasChange) {
    await writeKnownProjects(knownProjects);
  }
}

/** Serves the watch subscription; one poll runs while at least one app holds it. */
export function registerProjectWatch(server: PluginServerContext): void {
  // The Paseo client of each open subscription, newest last.
  const clients: PaseoClient[] = [];

  // The running poll.
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  // Whether a pass is running, and whether another was asked for meanwhile.
  let isRunning = false;
  let isRerunWanted = false;

  const run = async (): Promise<void> => {
    if (isRunning) {
      isRerunWanted = true;
      return;
    }

    isRunning = true;
    try {
      do {
        isRerunWanted = false;
        const paseo = clients.at(-1);
        if (paseo === undefined) {
          return;
        }

        try {
          await reconcile(paseo);
        } catch (error: unknown) {
          console.error('[workspace-bootstrap] could not check the projects:', error);
        }
      } while (isRerunWanted);
    } finally {
      isRunning = false;
    }
  };

  // Not async: Paseo closes a subscription once its handler's promise settles.
  server.handle(workspaceBootstrapWatch, (_input, { signal, paseo }) => {
    clients.push(paseo);
    // A project event is a hint to look now instead of at the next poll.
    const stopListening = paseo.projects.subscribe((update) => {
      if (update.kind === 'upsert') {
        void run();
      }
    });

    signal.addEventListener('abort', () => {
      stopListening();
      const index = clients.indexOf(paseo);
      if (index !== -1) {
        clients.splice(index, 1);
      }

      if (clients.length === 0) {
        clearInterval(pollTimer);
        pollTimer = undefined;
      }
    }, { once: true });

    if (pollTimer === undefined) {
      pollTimer = setInterval(() => void run(), POLL_INTERVAL_MS);
    }

    void run();
  });
}
