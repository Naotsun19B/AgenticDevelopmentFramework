// Keeps each workspace's added folders and lists the folders of its tree. The
// added folders live in the workspace's plugin metadata on the daemon, which
// Paseo stores with the workspace and never reads, so nothing is written into the
// folders themselves. The tree's listing reads the disk directly and only inside
// a root of the asking workspace, with each entry's Git state. The folder browser,
// used to pick a folder to add, lists folder names anywhere but never the files in
// them. The tree's context menu reads a file to download and makes, renames,
// duplicates and deletes entries, again only inside a root (see paths.ts and
// entry-ops.ts), and the composer's "Folders" picker finds files in the roots.

import type { Dirent } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

import type { PluginHandlerContext, PluginServerContext } from '@getpaseo/plugin/server';

import {
  type BrowseView,
  DOWNLOAD_MAX_BYTES,
  entryCreate,
  entryDelete,
  entryDuplicate,
  entryRename,
  fileDownload,
  fileSearch,
  folderBrowse,
  type FolderEntry,
  listFolders,
  rootAdd,
  rootMove,
  rootRemove,
  type RootsView,
  rootsWatch,
  type RootView,
} from '../shared/contracts';
import type { FileAttachmentRoot } from '../shared/file-attachment';
import { createEntry, deleteEntry, duplicateEntry, renameEntry } from './entry-ops';
import { searchFiles } from './file-search';
import { GitStatusReader } from './git-status';
import { comparableOf, isInside, readDownload } from './paths';

/** One entry of a folder on disk, before its Git state is looked up. */
type DiskEntry = Omit<FolderEntry, 'gitStatus'>;

/** The Paseo client a handler receives. */
type PaseoClient = PluginHandlerContext['paseo'];

/** The metadata key the added folders are kept under. */
const METADATA_KEY = 'multi-root';

/** What the plugin keeps in a workspace's metadata. */
interface StoredRoots {
  // The added folders' absolute paths, in the order the tree shows them.
  roots: string[];
}

/** A workspace's own folder and its added folders, as read from the daemon. */
interface WorkspaceRoots {
  // The workspace's own folder.
  directory: string;

  // The added folders, in order.
  added: string[];
}

/** The added folders kept in a metadata value; anything malformed counts as none. */
function storedRootsOf(metadata: unknown): string[] {
  if (typeof metadata !== 'object' || metadata === null) {
    return [];
  }

  const stored = (metadata as Record<string, unknown>)[METADATA_KEY];
  if (typeof stored !== 'object' || stored === null) {
    return [];
  }

  const roots = (stored as Partial<StoredRoots>).roots;
  return (Array.isArray(roots) ? roots.filter((root): root is string => typeof root === 'string') : []);
}

/** Reads a workspace's own folder and added folders from the daemon. */
async function readWorkspaceRoots(paseo: PaseoClient, workspaceId: string): Promise<WorkspaceRoots> {
  const workspace = await paseo.workspaces.ref(workspaceId).refresh();
  const directory = workspace?.workspaceDirectory ?? workspace?.projectRootPath;
  if (workspace === null || !directory) {
    throw new Error(`Workspace ${workspaceId} has no folder`);
  }

  return { directory, added: storedRootsOf(workspace.metadata) };
}

/** Whether a path is an existing folder, following links. */
async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    return false;
  }
}

/** The roots as the tree shows them: the workspace's own folder first. */
async function rootsViewOf(roots: WorkspaceRoots): Promise<RootView[]> {
  const all = [roots.directory, ...roots.added];
  return Promise.all(all.map(async (root, index): Promise<RootView> => ({
    path: root,
    name: path.basename(root) || root,
    isPrimary: index === 0,
    isMissing: !(await isDirectory(root)),
  })));
}

/** Whether a directory entry is a folder, following a link or junction to see what it points at. */
async function isDirectoryEntry(parent: string, entry: Dirent): Promise<boolean> {
  if (entry.isDirectory()) {
    return true;
  }

  return (entry.isSymbolicLink() ? isDirectory(path.join(parent, entry.name)) : false);
}

/** A folder's entries, folders first, each group by name as the built-in Files panel sorts them. */
async function listFolder(folder: string): Promise<DiskEntry[]> {
  const dirents = await readdir(folder, { withFileTypes: true });
  const entries = await Promise.all(dirents.map(async (entry): Promise<DiskEntry> => ({
    name: entry.name,
    path: path.join(folder, entry.name),
    isDirectory: await isDirectoryEntry(folder, entry),
  })));

  return entries.sort((first, second) => {
    if (first.isDirectory !== second.isDirectory) {
      return (first.isDirectory ? -1 : 1);
    }

    return first.name.localeCompare(second.name, undefined, { sensitivity: 'base', numeric: true });
  });
}

/** Windows' own folders at a drive's root, such as $RECYCLE.BIN, which the browser leaves out. */
const HIDDEN_SYSTEM_FOLDER = /^(\$.*|System Volume Information)$/i;

/** The drive letters a Windows machine may have. */
const DRIVE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** The drives that exist, such as C:\ and F:\. */
async function listDrives(): Promise<{ name: string; path: string }[]> {
  const candidates = [...DRIVE_LETTERS].map((letter) => `${letter}:\\`);
  const presence = await Promise.all(candidates.map((drive) => isDirectory(drive)));
  return candidates
    .filter((_drive, index) => presence[index])
    .map((drive) => ({ name: drive, path: drive }));
}

/**
 * One step of the folder browser. An empty path is the top: the drives on
 * Windows, the filesystem root elsewhere. A drive's root leads up to the drives.
 */
async function browseFolder(requested: string): Promise<BrowseView> {
  const isWindows = (process.platform === 'win32');
  const trimmed = requested.trim().replace(/^"(.*)"$/, '$1');
  if (trimmed === '' && isWindows) {
    return { path: '', parent: null, folders: await listDrives() };
  }

  const folder = path.resolve((trimmed === '' ? '/' : trimmed));
  const entries = await listFolder(folder);
  const upward = path.dirname(folder);
  const isTop = (upward === folder);
  return {
    path: folder,
    parent: (isTop ? (isWindows ? '' : null) : upward),
    folders: entries
      .filter((entry) => entry.isDirectory && !HIDDEN_SYSTEM_FOLDER.test(entry.name))
      .map((entry) => ({ name: entry.name, path: entry.path })),
  };
}

/**
 * Serves the Folders panels: each workspace's roots as a stream, and the RPCs that
 * list a folder and change the added folders. Answers the cleanup that drops the
 * subscribers.
 */
export function startRootsService(server: PluginServerContext): () => void {
  // The push functions of the panels watching each workspace.
  const watchers = new Map<string, Set<(event: RootsView) => Promise<void>>>();

  // The last change to each workspace's metadata, so changes run one after another.
  const writeQueues = new Map<string, Promise<unknown>>();

  // The Git states of listed entries, shared by every panel of every workspace.
  const gitStatusReader = new GitStatusReader();

  const publish = async (paseo: PaseoClient, workspaceId: string): Promise<void> => {
    const pushes = watchers.get(workspaceId);
    if (pushes === undefined || pushes.size === 0) {
      return;
    }

    let rootsView: RootsView;
    try {
      rootsView = { roots: await rootsViewOf(await readWorkspaceRoots(paseo, workspaceId)), error: null };
    } catch (error) {
      rootsView = { roots: [], error: (error instanceof Error ? error.message : String(error)) };
    }

    for (const push of pushes) {
      void push(rootsView);
    }
  };

  /** Runs a change to a workspace's added folders after the ones before it, then tells its panels. */
  const changeRoots = <TResult>(
    paseo: PaseoClient,
    workspaceId: string,
    change: (roots: WorkspaceRoots) => Promise<{ added: string[] | null; result: TResult }>,
  ): Promise<TResult> => {
    const previous = writeQueues.get(workspaceId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(async () => {
      const roots = await readWorkspaceRoots(paseo, workspaceId);
      const { added, result } = await change(roots);
      if (added !== null) {
        await paseo.workspaces.ref(workspaceId).setMetadata({ [METADATA_KEY]: { roots: added } });
        await publish(paseo, workspaceId);
      }

      return result;
    });
    writeQueues.set(workspaceId, next);
    return next;
  };

  // Not async: Paseo closes a subscription once its handler's promise settles.
  server.handle(rootsWatch, ({ workspaceId }, { push, signal, paseo }) => {
    const pushes = watchers.get(workspaceId) ?? new Set();
    pushes.add(push);
    watchers.set(workspaceId, pushes);
    signal.addEventListener('abort', () => {
      pushes.delete(push);
      if (pushes.size === 0) {
        watchers.delete(workspaceId);
      }
    }, { once: true });

    void publish(paseo, workspaceId);
  });

  /** The roots of a workspace as one list: its own folder first. */
  const allRootsOf = async (paseo: PaseoClient, workspaceId: string): Promise<string[]> => {
    const roots = await readWorkspaceRoots(paseo, workspaceId);
    return [roots.directory, ...roots.added];
  };

  server.handle(listFolders, async ({ workspaceId, paths }, { paseo }) => {
    const roots = await allRootsOf(paseo, workspaceId);
    return Promise.all(paths.map(async (folder) => {
      if (!roots.some((root) => isInside(root, folder))) {
        return { entries: [], error: 'This folder is not in the workspace\'s roots' };
      }

      try {
        const diskEntries = await listFolder(folder);
        const gitStatuses = await gitStatusReader.statesOf(folder, diskEntries);
        const entries = diskEntries.map((entry, index): FolderEntry => ({ ...entry, gitStatus: gitStatuses[index] }));
        return { entries, error: null };
      } catch (error) {
        return { entries: [], error: (error instanceof Error ? error.message : String(error)) };
      }
    }));
  });

  server.handle(fileDownload, async ({ workspaceId, path: target }, { paseo }) => (
    readDownload(await allRootsOf(paseo, workspaceId), target, DOWNLOAD_MAX_BYTES)
  ));

  server.handle(entryCreate, async ({ workspaceId, parentPath, name, kind }, { paseo }) => (
    { path: await createEntry(await allRootsOf(paseo, workspaceId), parentPath, name, kind) }
  ));

  server.handle(entryRename, async ({ workspaceId, path: target, name }, { paseo }) => (
    { path: await renameEntry(await allRootsOf(paseo, workspaceId), target, name) }
  ));

  server.handle(entryDuplicate, async ({ workspaceId, path: target }, { paseo }) => (
    { path: await duplicateEntry(await allRootsOf(paseo, workspaceId), target) }
  ));

  server.handle(entryDelete, async ({ workspaceId, path: target }, { paseo }) => {
    await deleteEntry(await allRootsOf(paseo, workspaceId), target);
    return {};
  });

  // The picker's search carries no workspace, so it looks in every workspace a Folders panel shows.
  server.handle(fileSearch, async ({ query }, { paseo }) => {
    const rootLists = await Promise.all([...watchers.keys()].map(
      (workspaceId) => allRootsOf(paseo, workspaceId).catch((): string[] => []),
    ));
    const uniqueRoots = new Map<string, FileAttachmentRoot>();
    for (const root of rootLists.flat()) {
      uniqueRoots.set(comparableOf(root), { path: root, name: path.basename(root) || root });
    }

    return { items: await searchFiles([...uniqueRoots.values()], query) };
  });

  // Lists folder names anywhere on the machine, which the person chose so a folder can be picked from a phone.
  server.handle(folderBrowse, ({ path: requested }) => browseFolder(requested));

  server.handle(rootAdd, ({ workspaceId, path: requested }, { paseo }) => (
    changeRoots<{ isAdded: boolean; reason: string | null }>(paseo, workspaceId, async (roots) => {
      // A path pasted from Explorer's "Copy as path" comes in quotes.
      const folder = path.resolve(requested.trim().replace(/^"(.*)"$/, '$1'));
      if (!(await isDirectory(folder))) {
        return { added: null, result: { isAdded: false, reason: `Folder not found: ${folder}` } };
      }

      if ([roots.directory, ...roots.added].some((root) => comparableOf(root) === comparableOf(folder))) {
        return { added: null, result: { isAdded: false, reason: 'This folder is already in the workspace' } };
      }

      return { added: [...roots.added, folder], result: { isAdded: true, reason: null } };
    })
  ));

  server.handle(rootRemove, ({ workspaceId, path: target }, { paseo }) => (
    changeRoots(paseo, workspaceId, async (roots) => {
      const remaining = roots.added.filter((root) => comparableOf(root) !== comparableOf(target));
      const isRemoved = remaining.length !== roots.added.length;
      return { added: (isRemoved ? remaining : null), result: { isRemoved } };
    })
  ));

  server.handle(rootMove, ({ workspaceId, path: target, offset }, { paseo }) => (
    changeRoots<{ isMoved: boolean }>(paseo, workspaceId, async (roots) => {
      const index =roots.added.findIndex((root) => comparableOf(root) === comparableOf(target));
      const destination = index + offset;
      if (index < 0 || destination < 0 || destination >= roots.added.length) {
        return { added: null, result: { isMoved: false } };
      }

      const reordered = [...roots.added];
      [reordered[index], reordered[destination]] = [reordered[destination], reordered[index]];
      return { added: reordered, result: { isMoved: true } };
    })
  ));

  return () => {
    watchers.clear();
    writeQueues.clear();
    gitStatusReader.clear();
  };
}
