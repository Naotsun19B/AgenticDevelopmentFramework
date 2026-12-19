import { defineRpc, defineSubscription, PluginAttachmentSearchPayloadSchema } from '@getpaseo/plugin';
import { z } from 'zod';

import { MAX_FOLDERS_PER_BATCH } from './folder-batch';
import type { FoldersSettings } from './vendored-modules/folders-settings/settings';

/**
 * The person's choices for the panel, from config/folders.json, which Plugin Settings edits: the
 * current ones when a panel subscribes, then again on each change to the file.
 */
export const foldersSettingsWatch = defineSubscription({
  name: 'multi-root.settings-watch',
  input: z.object({}),
  event: z.custom<FoldersSettings>((value) => typeof value === 'object' && value !== null),
});

/** One root of the tree: the workspace's own folder first, then the added ones in their order. */
export interface RootView {
  /** The folder's absolute path on the daemon's machine. */
  path: string;

  /** The name the tree shows: the folder's own name. */
  name: string;

  /** Whether this is the workspace's own folder, which cannot be removed or moved. */
  isPrimary: boolean;

  /** Whether the folder is missing or no longer a folder. */
  isMissing: boolean;
}

/** The roots of one workspace, streamed to its Folders panels. */
export interface RootsView {
  /** The roots in the order the tree shows them. */
  roots: RootView[];

  /** Why the roots could not be read; null when they were. */
  error: string | null;
}

/**
 * An entry's state in its Git repository, as the tree colours it. A folder takes the strongest
 * state among what it holds, in the order conflict, modified, added; it is ignored only when an
 * ignore pattern matches the folder itself or a folder above it.
 */
export const GIT_STATUSES = ['conflict', 'modified', 'added', 'ignored'] as const;

/** One of {@link GIT_STATUSES}. */
export type GitStatus = typeof GIT_STATUSES[number];

/** One entry of a listed folder. */
export interface FolderEntry {
  /** The entry's name. */
  name: string;

  /** The entry's absolute path. */
  path: string;

  /** Whether the entry is a folder; links to folders count as folders. */
  isDirectory: boolean;

  /** The entry's Git state; null when it is unchanged or not in a Git repository. */
  gitStatus: GitStatus | null;
}

/** The roots of a workspace: the current list when a panel subscribes, then again on each change. */
export const rootsWatch = defineSubscription({
  name: 'multi-root.roots-watch',
  input: z.object({
    workspaceId: z.string().min(1),
  }),
  event: z.custom<RootsView>((value) => typeof value === 'object' && value !== null),
});

/** Each result corresponds to the path at the same index, including folders that disappeared. */
export const listFolders = defineRpc({
  name: 'multi-root.list-folders',
  input: z.object({
    workspaceId: z.string().min(1),
    paths: z.array(z.string().min(1)).min(1).max(MAX_FOLDERS_PER_BATCH),
  }),
  output: z.array(z.object({
    error: z.string().nullable(),
    entries: z.array(z.object({
      name: z.string(),
      path: z.string(),
      isDirectory: z.boolean(),
      gitStatus: z.enum(GIT_STATUSES).nullable(),
    })),
  })),
});

/** The largest file the tree's Download reads, as Paseo's own Download reads over its connection. */
export const DOWNLOAD_MAX_BYTES = 64 * 1024 * 1024;

/**
 * The bytes of one file inside one of a workspace's roots, for the tree's Download. Rejects for a
 * file outside the roots, a folder, or a file larger than {@link DOWNLOAD_MAX_BYTES}.
 */
export const fileDownload = defineRpc({
  name: 'multi-root.file-download',
  input: z.object({
    workspaceId: z.string().min(1),
    path: z.string().min(1),
  }),
  output: z.object({
    name: z.string(),
    bytes: z.instanceof(Uint8Array),
  }),
});

/** The kinds of entry the tree's "New file" and "New folder" make. */
export const ENTRY_KINDS = ['file', 'directory'] as const;

/** One of {@link ENTRY_KINDS}. */
export type EntryKind = typeof ENTRY_KINDS[number];

/**
 * Makes an empty file or folder in a folder inside one of a workspace's roots, and answers its
 * path. Rejects with the daemon's wording, such as `"name" already exists`.
 */
export const entryCreate = defineRpc({
  name: 'multi-root.entry-create',
  input: z.object({
    workspaceId: z.string().min(1),
    parentPath: z.string().min(1),
    name: z.string(),
    kind: z.enum(ENTRY_KINDS),
  }),
  output: z.object({
    path: z.string(),
  }),
});

/** Renames an entry inside one of a workspace's roots, through `git mv` when Git tracks it. */
export const entryRename = defineRpc({
  name: 'multi-root.entry-rename',
  input: z.object({
    workspaceId: z.string().min(1),
    path: z.string().min(1),
    name: z.string(),
  }),
  output: z.object({
    path: z.string(),
  }),
});

/** Copies an entry inside one of a workspace's roots beside it, as "<name> copy". */
export const entryDuplicate = defineRpc({
  name: 'multi-root.entry-duplicate',
  input: z.object({
    workspaceId: z.string().min(1),
    path: z.string().min(1),
  }),
  output: z.object({
    path: z.string(),
  }),
});

/** Deletes an entry inside one of a workspace's roots for good. */
export const entryDelete = defineRpc({
  name: 'multi-root.entry-delete',
  input: z.object({
    workspaceId: z.string().min(1),
    path: z.string().min(1),
  }),
  output: z.object({}),
});

/**
 * Finds files by name for the composer's "Folders" attachment picker, in the roots of the
 * workspaces whose Folders panels are open: Paseo hands the picker's search only the query.
 */
export const fileSearch = defineRpc({
  name: 'multi-root.file-search',
  input: z.object({
    query: z.string(),
  }),
  output: PluginAttachmentSearchPayloadSchema,
});

/** One step of the folder browser: a folder's subfolders, and where "up" leads. */
export interface BrowseView {
  /** The folder listed; empty for the list of drives. */
  path: string;

  /** The folder "up" leads to; empty for the list of drives, null at the top. */
  parent: string | null;

  /** The subfolders, by name. */
  folders: { name: string; path: string }[];
}

/**
 * The subfolders of any folder on the daemon's machine, for picking a folder to
 * add. Only folder names are listed, never files. An empty path lists the drives
 * on Windows and the filesystem root elsewhere.
 */
export const folderBrowse = defineRpc({
  name: 'multi-root.folder-browse',
  input: z.object({
    path: z.string(),
  }),
  output: z.object({
    path: z.string(),
    parent: z.string().nullable(),
    folders: z.array(z.object({
      name: z.string(),
      path: z.string(),
    })),
  }),
});

/** Adds a folder to a workspace's roots, at the end. */
export const rootAdd = defineRpc({
  name: 'multi-root.root-add',
  input: z.object({
    workspaceId: z.string().min(1),
    path: z.string().min(1),
  }),
  output: z.object({
    isAdded: z.boolean(),
    reason: z.string().nullable(),
  }),
});

/** Removes an added folder from a workspace's roots; the folder itself is left alone. */
export const rootRemove = defineRpc({
  name: 'multi-root.root-remove',
  input: z.object({
    workspaceId: z.string().min(1),
    path: z.string().min(1),
  }),
  output: z.object({
    isRemoved: z.boolean(),
  }),
});

/** Moves an added folder one place up or down among the added ones. */
export const rootMove = defineRpc({
  name: 'multi-root.root-move',
  input: z.object({
    workspaceId: z.string().min(1),
    path: z.string().min(1),
    offset: z.union([z.literal(-1), z.literal(1)]),
  }),
  output: z.object({
    isMoved: z.boolean(),
  }),
});
