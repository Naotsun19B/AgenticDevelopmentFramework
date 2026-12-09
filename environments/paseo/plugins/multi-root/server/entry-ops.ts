// The tree's changes to files and folders, as Paseo's daemon makes them for its Files panel: a new
// file or folder, a rename (through `git mv` when Git tracks the entry), a duplicate named
// "<name> copy", "<name> copy 2", ..., and a permanent delete. Every change stays inside one of the
// workspace's roots, also after links are followed, and never touches a root itself. The errors
// read as the daemon's do, since the panel shows them as they come. Kept free of the plugin API so
// the tests can load it.

import { execFile } from 'node:child_process';
import type { Stats } from 'node:fs';
import { cp, lstat, mkdir, open, realpath, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { comparableOf, isInside } from './paths';

/** The longest one Git command of a rename may run. */
const GIT_TIMEOUT_MS = 30 * 1000;

/** The mode of a new file, as the daemon makes one. */
const NEW_FILE_MODE = 0o644;

/** A path inside a root, as written and with its links followed. */
interface ScopedPath {
  // The path as asked for, so a link is acted on as a link.
  requestedPath: string;

  // The path with its links followed; a part that does not exist yet is kept as written.
  resolvedPath: string;

  // The root the path lies in.
  root: string;
}

/** Whether a thrown value is the system's "no such file" error. */
function isMissingEntryError(error: unknown): boolean {
  return (typeof error === 'object' && error !== null && Reflect.get(error, 'code') === 'ENOENT');
}

/** Whether a thrown value is the system's "already exists" error. */
function isEntryExistsError(error: unknown): boolean {
  return (typeof error === 'object' && error !== null && Reflect.get(error, 'code') === 'EEXIST');
}

/** The trimmed name, or the reason it cannot name an entry. */
function checkedName(name: string): string {
  const trimmedName = name.trim();
  if (trimmedName === '' || trimmedName === '.' || trimmedName === '..') {
    throw new Error('Invalid name');
  }

  if (trimmedName.includes('/') || trimmedName.includes('\\')) {
    throw new Error('Name cannot contain path separators');
  }

  return trimmedName;
}

/**
 * `absolutePath` with its links and short (8.3) names resolved. A part that does not exist yet is
 * kept as written on top of its nearest existing folder, so a missing entry still compares with
 * its root the same way an existing one does.
 */
async function realPathAllowingMissing(absolutePath: string): Promise<string> {
  const missingNames: string[] = [];
  let existingPath = absolutePath;
  for (;;) {
    try {
      return path.join(await realpath(existingPath), ...missingNames);
    } catch (error) {
      const parentPath = path.dirname(existingPath);
      if (!isMissingEntryError(error) || parentPath === existingPath) {
        throw error;
      }

      missingNames.unshift(path.basename(existingPath));
      existingPath = parentPath;
    }
  }
}

/**
 * `target` placed inside the root it lies in. Throws when it lies in none, or when a link leads it
 * out of its root.
 */
async function scopedPathOf(roots: readonly string[], target: string): Promise<ScopedPath> {
  const requestedPath = path.resolve(target);
  const root = roots.find((candidate) => isInside(candidate, requestedPath));
  if (root === undefined) {
    throw new Error('This entry is not in the workspace\'s roots');
  }

  const resolvedPath = await realPathAllowingMissing(requestedPath);
  if (!isInside(await realpath(root), resolvedPath)) {
    throw new Error('This entry is not in the workspace\'s roots');
  }

  return { requestedPath, resolvedPath, root };
}

/** Throws when `scoped` is its root, which the tree never renames, duplicates or deletes. */
async function refuseRoot(scoped: ScopedPath, action: string): Promise<void> {
  if (comparableOf(scoped.resolvedPath) === comparableOf(await realpath(scoped.root))) {
    throw new Error(`Cannot ${action} a root folder`);
  }
}

/** Runs Git in `cwd` and answers what it wrote; rejects when Git is missing or fails. */
function runGit(cwd: string, gitArguments: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...gitArguments], { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
      if (error !== null) {
        reject(error);
        return;
      }

      resolve(stdout);
    });
  });
}

/** Whether Git tracks the entry at `entryPath`; false outside a repository or without Git. */
async function isTrackedByGit(entryPath: string): Promise<boolean> {
  try {
    const literalName = `:(literal)${path.basename(entryPath)}`;
    const output = await runGit(path.dirname(entryPath), ['ls-files', '-z', '--', literalName]);
    return output !== '';
  } catch {
    return false;
  }
}

/**
 * Whether renaming `source` to `targetPath` only changes the letter case of its name, which a
 * disk that ignores case reports as the target already existing.
 */
async function isCaseOnlyRename(
  source: ScopedPath,
  targetPath: string,
  sourceStats: Stats,
  targetStats: Stats,
): Promise<boolean> {
  const hasStableFileIds = (
    sourceStats.dev !== 0 ||
    sourceStats.ino !== 0 ||
    targetStats.dev !== 0 ||
    targetStats.ino !== 0
  );
  const isEitherLink = (sourceStats.isSymbolicLink() || targetStats.isSymbolicLink());
  const isSameEntry = (
    hasStableFileIds ?
    targetStats.dev === sourceStats.dev && targetStats.ino === sourceStats.ino :
    !isEitherLink && (await realpath(targetPath)) === source.resolvedPath
  );
  return isSameEntry && source.requestedPath.toLowerCase() === targetPath.toLowerCase();
}

/** Makes an empty file or folder named `name` in `parentPath`, and answers its path. */
export async function createEntry(
  roots: readonly string[],
  parentPath: string,
  name: string,
  kind: 'file' | 'directory',
): Promise<string> {
  const trimmedName = checkedName(name);
  const parent = await scopedPathOf(roots, parentPath);
  if (!(await stat(parent.resolvedPath)).isDirectory()) {
    throw new Error('Parent path is not a directory');
  }

  const targetPath = path.join(parent.requestedPath, trimmedName);
  try {
    if (kind === 'directory') {
      await mkdir(targetPath);
    } else {
      const handle = await open(targetPath, 'wx', NEW_FILE_MODE);
      await handle.close();
    }
  } catch (error) {
    throw (isEntryExistsError(error) ? new Error(`"${trimmedName}" already exists`) : error);
  }

  return targetPath;
}

/** Renames the entry at `target` to `name` in the same folder, and answers its new path. */
export async function renameEntry(roots: readonly string[], target: string, name: string): Promise<string> {
  const trimmedName = checkedName(name);
  try {
    const source = await scopedPathOf(roots, target);
    await refuseRoot(source, 'rename');
    const targetPath = path.join(path.dirname(source.requestedPath), trimmedName);
    const sourceStats = await lstat(source.requestedPath);
    let targetStats: Stats | null = null;
    try {
      targetStats = await lstat(targetPath);
    } catch (error) {
      if (!isMissingEntryError(error)) {
        throw error;
      }
    }

    if (targetStats !== null && !(await isCaseOnlyRename(source, targetPath, sourceStats, targetStats))) {
      throw new Error(`"${trimmedName}" already exists`);
    }

    if (source.requestedPath === targetPath) {
      return targetPath;
    }

    // Git keeps a tracked entry's history across the rename, as the daemon's rename does.
    if (await isTrackedByGit(source.requestedPath)) {
      await runGit(path.dirname(source.requestedPath), ['mv', '--', path.basename(source.requestedPath), trimmedName]);
    } else {
      await rename(source.requestedPath, targetPath);
    }

    return targetPath;
  } catch (error) {
    if (isEntryExistsError(error)) {
      throw new Error(`"${trimmedName}" already exists`);
    }

    throw (isMissingEntryError(error) ? new Error('File or folder no longer exists') : error);
  }
}

/** Copies the entry at `target` beside it as "<name> copy", "<name> copy 2", ..., and answers the copy's path. */
export async function duplicateEntry(roots: readonly string[], target: string): Promise<string> {
  try {
    const source = await scopedPathOf(roots, target);
    await refuseRoot(source, 'duplicate');
    const sourceStats = await lstat(source.requestedPath);
    const sourceName = path.basename(source.requestedPath);
    const extension = (sourceStats.isDirectory() ? '' : path.extname(sourceName));
    const baseName = (extension === '' ? sourceName : sourceName.slice(0, -extension.length));
    let targetPath = '';
    for (let copyNumber = 1; ; copyNumber++) {
      const suffix = (copyNumber === 1 ? ' copy' : ` copy ${copyNumber}`);
      targetPath = path.join(path.dirname(source.requestedPath), `${baseName}${suffix}${extension}`);
      try {
        await lstat(targetPath);
      } catch (error) {
        if (isMissingEntryError(error)) {
          break;
        }

        throw error;
      }
    }

    await cp(source.requestedPath, targetPath, {
      recursive: sourceStats.isDirectory(),
      errorOnExist: true,
      force: false,
      preserveTimestamps: true,
      verbatimSymlinks: true,
    });
    return targetPath;
  } catch (error) {
    throw (isMissingEntryError(error) ? new Error('File or folder no longer exists') : error);
  }
}

/** Deletes the entry at `target` for good; a link is removed, never what it points at. */
export async function deleteEntry(roots: readonly string[], target: string): Promise<void> {
  try {
    const scoped = await scopedPathOf(roots, target);
    await refuseRoot(scoped, 'delete');
    const targetStats = await lstat(scoped.requestedPath);
    await rm(scoped.requestedPath, { recursive: targetStats.isDirectory(), force: false });
  } catch (error) {
    throw (isMissingEntryError(error) ? new Error('File or folder no longer exists') : error);
  }
}
