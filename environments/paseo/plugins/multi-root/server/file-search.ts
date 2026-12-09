// Finds files by name in the roots of the workspaces whose Folders panels are open, for the
// composer's "Folders" attachment picker. A file matches when every word of the query appears in
// its path relative to its root, ignoring case; files whose name holds the query rank first. The
// walk skips Git's own folder and installed packages, and stops after a fixed number of entries or
// a fixed time, so an engine-sized root answers quickly with what it found so far.

import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { type FileAttachmentRoot, fileAttachmentItemOf } from '../shared/file-attachment';

/** Folders the walk never enters: Git's own data and installed packages. */
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set(['.git', 'node_modules']);

/** How many results one search answers. */
const MAX_RESULTS = 50;

/** How many entries one search looks at before it stops. */
const MAX_VISITED_ENTRIES = 50 * 1000;

/** How long one search runs before it stops. */
const MAX_SEARCH_MS = 1500;

/** One file found, before the results are ranked. */
interface FoundFile {
  // The file's absolute path.
  path: string;

  // The root the file lies in.
  root: FileAttachmentRoot;

  // Whether the file's own name holds the whole query.
  isNameMatch: boolean;
}

/** The query's words, in lower case. */
function wordsOf(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter((word) => word !== '');
}

/** The items of the files under `roots` that match `query`, best first; none for an empty query. */
export async function searchFiles(
  roots: readonly FileAttachmentRoot[],
  query: string,
): Promise<ReturnType<typeof fileAttachmentItemOf>[]> {
  const words = wordsOf(query);
  if (words.length === 0) {
    return [];
  }

  const wholeQuery = words.join(' ');
  const startedAt = Date.now();
  const found: FoundFile[] = [];
  let visitedCount = 0;
  const isOverBudget = (): boolean => (
    visitedCount >= MAX_VISITED_ENTRIES ||
    Date.now() - startedAt >= MAX_SEARCH_MS ||
    found.length >= MAX_RESULTS * 4
  );

  for (const root of roots) {
    // Breadth first, so files near the top are found before a deep folder uses up the budget.
    const pending: string[] = [root.path];
    while (pending.length > 0 && !isOverBudget()) {
      const folder = pending.shift() ?? root.path;
      let dirents: Dirent[] = [];
      try {
        dirents = await readdir(folder, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of dirents) {
        visitedCount++;
        const entryPath = path.join(folder, entry.name);
        if (entry.isDirectory()) {
          if (!SKIPPED_FOLDERS.has(entry.name)) {
            pending.push(entryPath);
          }

          continue;
        }

        const relativePath = path.relative(root.path, entryPath).split(path.sep).join('/').toLowerCase();
        if (words.every((word) => relativePath.includes(word))) {
          found.push({ path: entryPath, root, isNameMatch: entry.name.toLowerCase().includes(wholeQuery) });
        }
      }
    }
  }

  found.sort((first, second) => {
    if (first.isNameMatch !== second.isNameMatch) {
      return (first.isNameMatch ? -1 : 1);
    }

    return first.path.length - second.path.length;
  });
  return found.slice(0, MAX_RESULTS).map((file) => fileAttachmentItemOf(file.root, file.path));
}
