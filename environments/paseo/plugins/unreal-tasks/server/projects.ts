import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const runGit = promisify(execFile);
const OUTPUTS = new Set(['binaries', 'deriveddatacache', 'intermediate', 'saved', 'node_modules']);
const ASSETS = new Set(['source', 'config', 'content', 'build']);

/** Normalize for comparison only. */
export function folderKey(folder: string): string {
  const resolved = path.resolve(folder).replace(/\\/g, '/');
  return (process.platform === 'win32' ? resolved.toLowerCase() : resolved);
}

/** Keep worktrees distinct even when two directories share a name or detached HEAD. */
async function treesOf(directory: string) {
  try {
    const options = { cwd: directory, windowsHide: true, timeout: 5000 };
    const root = (await runGit('git', ['rev-parse', '--show-toplevel'], options)).stdout.trim();
    const listing = await runGit('git', ['worktree', 'list', '--porcelain', '-z'], options);
    const trees = listing.stdout.split('\0\0').flatMap((block, index) => {
      const [first, ...fields] = block.split('\0');
      if (!first.startsWith('worktree ') || fields.some((field) => /^(bare|prunable)/.test(field))) {
        return [];
      }

      const treeRoot = first.slice(9);
      const branch = fields.find((field) => field.startsWith('branch refs/heads/'))?.slice(18);
      return [{
        treeRoot,
        tree: branch || path.basename(treeRoot),
        isMain: index === 0,
        isCurrent: folderKey(root) === folderKey(treeRoot),
      }];
    });
    if (trees.some((tree) => tree.isCurrent)) {
      return trees;
    }
  } catch {
    // A standalone UE folder is also a valid workspace.
  }

  return [{ treeRoot: directory, tree: path.basename(directory), isCurrent: true, isMain: true }];
}

/** Avoid following links or descending into another checkout while walking a monorepo. */
async function discover(root: string, excluded: ReadonlySet<string>) {
  const folders = new Map<string, string>();
  const pending = [root];
  while (pending.length > 0) {
    const directory = pending.pop()!;
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    const descriptor = entries.find((entry) => entry.isFile() && /\.uproject$/i.test(entry.name));
    if (descriptor) {
      folders.set(directory, descriptor.name.slice(0, -9));
    }

    for (const entry of entries) {
      const name = entry.name.toLowerCase();
      if (
        !entry.isDirectory() ||
        name.startsWith('.') ||
        OUTPUTS.has(name) ||
        (descriptor && ASSETS.has(name))
      ) {
        continue;
      }

      const child = path.join(directory, entry.name);
      if (!excluded.has(folderKey(child))) {
        pending.push(child);
      }
    }
  }
  return folders;
}

/** A launchable project or a legacy workspace with build files only. */
export interface WatchedProject {
  /** Original path used by commands. */
  projectRoot: string;

  /** Project descriptor stem. */
  projectName: string;

  /** All workspaces sharing this menu. */
  workspaceIds: string[];

  /** Workspaces belonging to this checkout. */
  registeredIds?: string[];

  /** Registered tree or fallback for executions without a session. */
  owner?: string;

  /** Only known project roots may start new tasks. */
  isProject: boolean;

  /** Displayed branch or directory. */
  tree: string;

  /** Stable worktree grouping. */
  treeRoot: string;
}

/** Group registered workspaces through Git's own list, including unregistered siblings. */
export async function discoverProjects(workspaces: ReadonlyMap<string, string>): Promise<Map<string, WatchedProject>> {
  const projects = new Map<string, WatchedProject>();
  const registered = new Map<string, string>();
  const groups = new Map<string, Awaited<ReturnType<typeof treesOf>>>();
  for (const [workspaceId, directory] of workspaces) {
    const trees = await treesOf(directory);
    registered.set(workspaceId, folderKey(trees.find((tree) => tree.isCurrent)!.treeRoot));
    groups.set(folderKey(trees[0].treeRoot), trees);
  }

  for (const trees of groups.values()) {
    const roots = new Set(trees.map((tree) => folderKey(tree.treeRoot)));
    const workspaceIds = [...registered.keys()].filter((id) => roots.has(registered.get(id)!));
    const main = trees.find((tree) => tree.isMain);
    const fallback = (
      workspaceIds.length === 1 ?
      workspaceIds[0] :
      workspaceIds.find((id) => main && registered.get(id) === folderKey(main.treeRoot))
    );
    for (const { treeRoot, tree } of trees) {
      const root = folderKey(treeRoot);
      const owners = workspaceIds.filter((id) => registered.get(id) === root);
      const folders = await discover(treeRoot, roots);
      for (const id of owners) {
        const directory = workspaces.get(id)!;
        if (![...folders.keys()].some((folder) => folderKey(folder) === folderKey(directory))) {
          folders.set(directory, '');
        }
      }

      for (const [projectRoot, name] of folders) {
        const key = folderKey(projectRoot);
        const owner = owners.find((id) => folderKey(workspaces.get(id)!) === key) ?? owners[0] ?? fallback;
        projects.set(key, {
          projectRoot,
          projectName: name || path.basename(projectRoot),
          workspaceIds,
          registeredIds: owners,
          owner,
          isProject: Boolean(name),
          tree,
          treeRoot,
        });
      }
    }
  }
  return projects;
}
