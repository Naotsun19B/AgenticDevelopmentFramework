import { existsSync, watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';

import type { PluginSubscriptionContext } from '@getpaseo/plugin/server';

/** Quiet time after the last file event before the value is read again; a save touches several files. */
const DEBOUNCE_MS = 400;

/** How often a folder that does not exist yet is checked for, so its watcher can start once it appears. */
const MISSING_FOLDER_POLL_MS = 10_000;

/** What {@link watchFolders} watches and how it reads the value it pushes. */
export interface FolderWatchOptions<TValue> {
  /** The workspace directory the folders are relative to. */
  directory: string;

  /** The folders whose changes trigger a new read, relative to `directory`. */
  folders: readonly string[];

  /** Reads the value pushed to the subscriber. */
  read(directory: string): TValue;

  /**
   * The value with the fields that change on every read blanked out, so a
   * touched-but-unchanged file is not pushed again. Defaults to the value itself.
   */
  comparable?(value: TValue): unknown;

  /** The subscription's name, for the log lines. */
  label: string;
}

/**
 * Serves one subscription: pushes a value now and again after each change under
 * the watched folders, until the subscriber releases it. A value equal to the last
 * one pushed is not sent again, so an unchanged file costs the phone nothing. A
 * folder that does not exist yet is polled for and watched once it appears.
 */
export function watchFolders<TValue>(
  options: FolderWatchOptions<TValue>,
  context: PluginSubscriptionContext<TValue>,
): void {
  const { directory, folders, read, comparable, label } = options;
  const watchers = new Map<string, FSWatcher>();
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let lastPushed = '';

  const pushValue = (): void => {
    if (context.signal.aborted) {
      return;
    }

    const value = read(directory);
    const fingerprint = JSON.stringify((comparable !== undefined ? comparable(value) : value));
    if (fingerprint === lastPushed) {
      return;
    }
    lastPushed = fingerprint;
    context.push(value).catch((error: unknown) => {
      console.error(`${label}: push failed for ${directory}:`, error);
    });
  };

  const schedule = (): void => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      pushValue();
    }, DEBOUNCE_MS);
  };

  // Starts the watchers whose folder exists and has none yet; true when one started.
  const attachWatchers = (): boolean => {
    let hasAttached = false;
    for (const relative of folders) {
      const folder = join(directory, relative);
      if (watchers.has(folder) || !existsSync(folder)) {
        continue;
      }
      try {
        const folderWatcher = watch(folder, { recursive: true }, () => schedule());
        folderWatcher.on('error', (error) => {
          // A deleted or renamed folder ends its watcher; the poll starts a new one if it comes back.
          console.error(`${label}: watcher stopped for ${folder}:`, error);
          folderWatcher.close();
          watchers.delete(folder);
          schedule();
        });
        watchers.set(folder, folderWatcher);
        hasAttached = true;
      } catch (error) {
        console.error(`${label}: cannot watch ${folder}:`, error);
      }
    }
    return hasAttached;
  };

  attachWatchers();
  const pollTimer = setInterval(() => {
    if (watchers.size < folders.length && attachWatchers()) {
      schedule();
    }
  }, MISSING_FOLDER_POLL_MS);

  context.signal.addEventListener('abort', () => {
    clearInterval(pollTimer);
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
    }
    for (const folderWatcher of watchers.values()) {
      folderWatcher.close();
    }
    watchers.clear();
  }, { once: true });

  pushValue();
}
