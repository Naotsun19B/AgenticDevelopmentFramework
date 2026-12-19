import type { FolderEntry } from '../shared/contracts';
import { MAX_FOLDERS_PER_BATCH } from '../shared/folder-batch';

/** The result for one path, independent of failures in neighbouring folders. */
interface FolderResult {
  // The entries in display order.
  entries: FolderEntry[];

  // A folder-specific failure, or null on success.
  error: string | null;
}

/** Keep healthy folders current while giving a struggling daemon time to recover. */
export function folderRefreshInterval(hasError: boolean): number {
  return (hasError ? 30_000 : 5_000);
}

/** Group nearby queries from one panel without keeping any listing after the request. */
export function createFolderReader(
  list: (paths: string[]) => Promise<FolderResult[]>,
): (folder: string) => Promise<FolderResult> {
  let pending: { paths: string[]; results: Promise<FolderResult[]> } | undefined;

  return async (folder: string): Promise<FolderResult> => {
    if (pending === undefined || pending.paths.length >= MAX_FOLDERS_PER_BATCH) {
      const paths: string[] = [];
      const results = new Promise<void>((resolve) => setTimeout(resolve, 25)).then(() => {
        // A full batch may already have been replaced before its timer fires.
        if (pending?.paths === paths) {
          pending = undefined;
        }

        return list(paths);
      });
      pending = { paths, results };
    }

    const index = pending.paths.push(folder) - 1;
    const result = (await pending.results)[index];
    if (result.error !== null) {
      throw new Error(result.error);
    }

    return result;
  };
}
