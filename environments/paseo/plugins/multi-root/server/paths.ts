// Paths on the daemon's machine, as the tree compares them: whether a path lies inside a root, and
// the file the tree's Download reads, which must lie inside one. Kept free of the plugin API so the
// tests can load it.

import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

/** A path in the form two paths are compared in: absolute, and case-folded where the disk ignores case. */
export function comparableOf(target: string): string {
  const resolved = path.resolve(target);
  return (process.platform === 'win32' ? resolved.toLowerCase() : resolved);
}

/** Whether `target` is `root` or lies inside it. */
export function isInside(root: string, target: string): boolean {
  const relative = path.relative(comparableOf(root), comparableOf(target));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * The name and bytes of a file inside one of `roots`, for the tree's Download. Throws for a path
 * outside the roots, a folder, or a file larger than `maxBytes`.
 */
export async function readDownload(
  roots: readonly string[],
  target: string,
  maxBytes: number,
): Promise<{ name: string; bytes: Uint8Array<ArrayBuffer> }> {
  if (!roots.some((root) => isInside(root, target))) {
    throw new Error('This file is not in the workspace\'s roots');
  }

  const targetStats = await stat(target);
  if (!targetStats.isFile()) {
    throw new Error(`Not a file: ${target}`);
  }

  if (targetStats.size > maxBytes) {
    throw new Error(`The file is larger than ${Math.round(maxBytes / (1024 * 1024))} MB: ${target}`);
  }

  // A Buffer may sit in a shared pool; a copy of its own is what the RPC's schema takes.
  return { name: path.basename(target), bytes: new Uint8Array(await readFile(target)) };
}
