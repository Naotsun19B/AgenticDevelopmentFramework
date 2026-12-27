import { type Candidate, inspect, isCandidate, loadFolder } from './storage';

/** Android FileObserver notifications delivered by Expo. */
export interface Change {
  /** File lifecycle event. */
  readonly type: string;

  /** Original URI. */
  readonly path: string;

  /** Set for paired renames. */
  readonly newPath?: string;

  /** Ignore directory changes. */
  readonly isDirectory: boolean;
}

/** Queue new files only, rearming their quiet period on writes and pausing prompts outside the app. */
export function monitor(
  root: string,
  isActive: () => boolean,
  offer: (file: Candidate, folder: string) => Promise<void>,
  report: (error: unknown) => void,
): { change(event: Change): void; schedule(): void; stop(): void } {
  const pending = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isStopped = false;
  let isBusy = false;

  function schedule(): void {
    clearTimeout(timer);
    if (!isStopped && !isBusy && pending.size && isActive()) {
      const next = Math.min(...pending.values());
      timer = setTimeout(() => void drain(), Math.max(0, next - Date.now()));
    }
  }

  async function drain(): Promise<void> {
    if (isStopped || isBusy || !isActive()) {
      return;
    }

    const ready = [...pending].find(([, due]) => due <= Date.now());
    if (!ready) {
      schedule();
      return;
    }

    const [uri, due] = ready;
    isBusy = true;
    try {
      const folder = await loadFolder();
      const file = (folder ? await inspect(uri) : undefined);
      if (isStopped || !isActive() || pending.get(uri) !== due) {
        return;
      }

      pending.delete(uri);
      if (file) {
        await offer(file, folder);
      }
    } catch (error) {
      pending.delete(uri);
      if (!isStopped) {
        report(error);
      }
    } finally {
      isBusy = false;
      schedule();
    }
  }

  function change(event: Change): void {
    if (isStopped || event.isDirectory) {
      return;
    }

    if (event.type === 'deleted' || event.type === 'renamed') {
      pending.delete(event.path);
    }

    const uri = event.newPath ?? event.path;
    if (
      isCandidate(root, uri) &&
      (event.type === 'created' || event.type === 'renamed' || pending.has(uri))
    ) {
      pending.set(uri, Date.now() + 3000);
    }
    schedule();
  }

  return {
    change,
    schedule,
    stop() {
      isStopped = true;
      pending.clear();
      clearTimeout(timer);
    },
  };
}
