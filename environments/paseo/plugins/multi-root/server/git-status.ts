// Reads the Git state of the tree's entries. Each folder the tree lists is looked up in the
// repository it belongs to, and that repository's `git status` is shared by every folder listed
// from it. The panels list their open folders again every few seconds, and an engine-sized
// repository takes seconds to read, so a listing answers the last states read while the next read
// runs, and the next read waits longer the longer the last one took. Untracked folders and folders
// an ignore pattern matches come back whole ("dir/"), so a build folder costs one line; that mode
// (`--ignored=matching`) is also several times faster than the default one in a large repository.
// A folder outside any repository, or a machine without Git, gets no states.

import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

import type { GitStatus } from '../shared/contracts';

/** The shortest wait between two reads of one repository's status. */
const STATUS_MIN_INTERVAL_MS = 3 * 1000;

/** How many times as long as the last read took to wait before the next one. */
const STATUS_INTERVAL_PER_READ_TIME = 5;

/** How long to wait after a read failed, such as one that ran too long, before trying again. */
const STATUS_RETRY_INTERVAL_MS = 60 * 1000;

/** How long a repository no panel lists from is kept. */
const STATUS_IDLE_MS = 60 * 1000;

/**
 * The longest a listing waits for a repository's first read. A small repository is read well
 * within it, so its first listing already has states; a listing from an engine-sized one answers
 * without states rather than keep the folder from opening, and the panel's next listing has them.
 */
const FIRST_READ_WAIT_MS = 500;

/** How long the repository a folder belongs to is remembered. */
const TOP_LEVEL_TTL_MS = 30 * 1000;

/** The longest one Git command may run before it is given up on. */
const GIT_TIMEOUT_MS = 30 * 1000;

/** The most output one Git command may write; a repository with more changes gets no states. */
const GIT_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

/** How strongly a state passes up to the folders above it; ignored never does. */
const STATE_STRENGTH: Readonly<Record<GitStatus, number>> = { conflict: 3, modified: 2, added: 1, ignored: 0 };

/** The two-letter codes of a path with merge conflicts. */
const CONFLICT_CODES: ReadonlySet<string> = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

/** One entry the tree shows, as the states are looked up for it. */
export interface ListedEntry {
  /** The entry's absolute path. */
  path: string;

  /** Whether the entry is a folder. */
  isDirectory: boolean;
}

/** The states one `git status` reported, by path relative to the repository's top with `/` separators. */
interface RepositoryStates {
  // The states of single paths.
  paths: Map<string, GitStatus>;

  // Folders reported whole, whose state everything in them shares: untracked ones, and ones an
  // ignore pattern matches.
  wholeFolders: Map<string, GitStatus>;

  // The strongest state, other than ignored, of what each folder holds.
  heldStates: Map<string, GitStatus>;
}

/** A value read once and shared until it expires. */
interface CachedRead<TValue> {
  // When the read started, in milliseconds since the epoch.
  startedAt: number;

  // The read, settled or still running.
  value: Promise<TValue>;
}

/** One repository's status as it is read again and again. */
interface RepositoryRead {
  // The last states read; null before the first read ends, or when the last read failed.
  states: RepositoryStates | null;

  // The first read, which a listing waits for; settled once it has ended.
  firstRead: Promise<void>;

  // Whether a read is running now.
  isReading: boolean;

  // When the next read may start, in milliseconds since the epoch.
  nextReadAt: number;

  // When a listing last asked for the states, in milliseconds since the epoch.
  lastUsedAt: number;
}

/** Runs Git in `cwd` and answers what it wrote; rejects when Git is missing, fails or runs too long. */
function runGit(cwd: string, gitArguments: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...gitArguments],
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER_BYTES,
        windowsHide: true,
        // Reading the status must not take the index lock from the person's own Git commands.
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      },
      (error, stdout) => {
        if (error !== null) {
          reject(error);
          return;
        }

        resolve(stdout);
      },
    );
  });
}

/** The real path of `target`, with links and short names resolved; `target` itself when it cannot be resolved. */
async function realPathOf(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch {
    return target;
  }
}

/** The state a two-letter `git status --porcelain` code stands for. */
function stateOfCode(code: string): GitStatus {
  if (code === '??') {
    return 'added';
  }

  if (code === '!!') {
    return 'ignored';
  }

  if (CONFLICT_CODES.has(code)) {
    return 'conflict';
  }

  return (code.startsWith('A') ? 'added' : 'modified');
}

/** The folders above a relative path, nearest last: `a/b/c` gives `a` and `a/b`. */
function foldersAbove(relativePath: string): string[] {
  const segments = relativePath.split('/');
  return segments.slice(0, -1).map((_segment, index) => segments.slice(0, index + 1).join('/'));
}

/** Keeps the stronger of a folder's state so far and `state`. */
function raiseHeldState(heldStates: Map<string, GitStatus>, folder: string, state: GitStatus): void {
  const current = heldStates.get(folder);
  if (current === undefined || STATE_STRENGTH[state] > STATE_STRENGTH[current]) {
    heldStates.set(folder, state);
  }
}

/**
 * Parses `git status --porcelain=v1 -z` output. Each record is `XY path`, NUL-terminated; a
 * rename or copy is followed by one more record with the path it came from, which is skipped.
 */
function parseStatus(output: string): RepositoryStates {
  const states: RepositoryStates = { paths: new Map(), wholeFolders: new Map(), heldStates: new Map() };
  const records = output.split('\0');
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (record.length < 4) {
      continue;
    }

    const code = record.slice(0, 2);
    if (code.startsWith('R') || code.startsWith('C')) {
      index++;
    }

    const state = stateOfCode(code);
    const reportedPath = record.slice(3);
    const isWholeFolder = reportedPath.endsWith('/');
    const relativePath = (isWholeFolder ? reportedPath.slice(0, -1) : reportedPath);
    (isWholeFolder ? states.wholeFolders : states.paths).set(relativePath, state);
    if (state === 'ignored') {
      continue;
    }

    for (const folder of foldersAbove(relativePath)) {
      raiseHeldState(states.heldStates, folder, state);
    }
  }

  return states;
}

/** The state of one entry, by its path relative to the repository's top. */
function stateOf(states: RepositoryStates, relativePath: string, isDirectory: boolean): GitStatus | null {
  const ownState = states.paths.get(relativePath);
  if (ownState !== undefined) {
    return ownState;
  }

  // Inside a folder reported whole, everything shares its state.
  for (const folder of [...foldersAbove(relativePath), relativePath]) {
    const wholeState = states.wholeFolders.get(folder);
    if (wholeState !== undefined) {
      return wholeState;
    }
  }

  return (isDirectory ? (states.heldStates.get(relativePath) ?? null) : null);
}

/** Reads the Git states of listed entries, sharing each repository's `git status` between listings. */
export class GitStatusReader {
  // The repository top of each folder looked up, or null for a folder outside any repository.
  private readonly topLevels = new Map<string, CachedRead<string | null>>();

  // Each repository's status reads, by its top.
  private readonly repositories = new Map<string, RepositoryRead>();

  /**
   * The states of the entries of `folder`, in the order given. All null when the folder is in no
   * repository or its status cannot be read.
   */
  async statesOf(folder: string, entries: readonly ListedEntry[]): Promise<(GitStatus | null)[]> {
    const topLevel = await this.topLevelOf(folder);
    const states = (topLevel === null ? null : await this.statusOf(topLevel));
    if (topLevel === null || states === null) {
      return entries.map(() => null);
    }

    // Git reports its top as the real path, while the folder may be named another way, such as
    // through a Windows short name (`RUNNER~1`) or a link. The folder is resolved once and each
    // entry is placed relative to it, so the entries need not be resolved one by one.
    const folderFromTop = path.relative(topLevel, await realPathOf(folder));
    return entries.map((entry) => {
      const joinedPath = path.join(folderFromTop, path.relative(folder, entry.path));
      const relativePath = (joinedPath === '.' ? '' : joinedPath.split(path.sep).join('/'));
      const isInRepository = (relativePath !== '' && !relativePath.startsWith('..') && !path.isAbsolute(relativePath));
      return (isInRepository ? stateOf(states, relativePath, entry.isDirectory) : null);
    });
  }

  /** Forgets every read, for when the service stops; a read still running is left to end unseen. */
  clear(): void {
    this.topLevels.clear();
    this.repositories.clear();
  }

  /** The top of the repository `folder` belongs to, or null outside any repository. */
  private topLevelOf(folder: string): Promise<string | null> {
    return this.cachedRead(this.topLevels, folder, TOP_LEVEL_TTL_MS, async () => {
      const output = await runGit(folder, ['rev-parse', '--show-toplevel']);
      return realPathOf(path.resolve(output.trim()));
    });
  }

  /**
   * The last states read of one repository, or null when its status cannot be read or has not been
   * read yet. A listing waits a moment for the repository's first read; later ones answer the last
   * states read and start the next read when it is due, so they never wait for a read.
   */
  private async statusOf(topLevel: string): Promise<RepositoryStates | null> {
    const now = Date.now();
    this.dropIdleRepositories(now);
    let repository = this.repositories.get(topLevel);
    if (repository === undefined) {
      repository = { states: null, firstRead: Promise.resolve(), isReading: false, nextReadAt: 0, lastUsedAt: now };
      this.repositories.set(topLevel, repository);
      repository.firstRead = this.readRepository(topLevel, repository);
    } else if (!repository.isReading && now >= repository.nextReadAt) {
      void this.readRepository(topLevel, repository);
    }

    repository.lastUsedAt = now;
    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    const waitLimit = new Promise<void>((resolve) => {
      waitTimer = setTimeout(resolve, FIRST_READ_WAIT_MS);
    });
    await Promise.race([repository.firstRead, waitLimit]);
    clearTimeout(waitTimer);
    return repository.states;
  }

  /** Reads one repository's status into `repository` and sets when the next read is due. */
  private async readRepository(topLevel: string, repository: RepositoryRead): Promise<void> {
    repository.isReading = true;
    const startedAt = Date.now();
    try {
      const output = await runGit(
        topLevel,
        ['status', '--porcelain=v1', '-z', '--ignored=matching', '--untracked-files=normal', '--no-renames'],
      );
      repository.states = parseStatus(output);
      const endedAt = Date.now();
      const interval = Math.max(STATUS_MIN_INTERVAL_MS, (endedAt - startedAt) * STATUS_INTERVAL_PER_READ_TIME);
      repository.nextReadAt = endedAt + interval;
    } catch {
      repository.states = null;
      repository.nextReadAt = Date.now() + STATUS_RETRY_INTERVAL_MS;
    } finally {
      repository.isReading = false;
    }
  }

  /** Forgets the repositories no listing asked about for a while, such as one whose folders were closed. */
  private dropIdleRepositories(now: number): void {
    for (const [topLevel, repository] of this.repositories) {
      if (now - repository.lastUsedAt >= STATUS_IDLE_MS) {
        this.repositories.delete(topLevel);
      }
    }
  }

  /** Answers the shared read of `key` while it is fresh, and starts a new one after; a failed read answers null. */
  private cachedRead<TValue>(
    cache: Map<string, CachedRead<TValue | null>>,
    key: string,
    ttlMs: number,
    read: () => Promise<TValue>,
  ): Promise<TValue | null> {
    const now = Date.now();
    const cached = cache.get(key);
    if (cached !== undefined && now - cached.startedAt < ttlMs) {
      return cached.value;
    }

    // Folders closed long ago are dropped here, so the cache holds only what was read lately.
    for (const [staleKey, staleRead] of cache) {
      if (now - staleRead.startedAt >= ttlMs) {
        cache.delete(staleKey);
      }
    }

    const value = read().catch(() => null);
    cache.set(key, { startedAt: now, value });
    return value;
  }
}
