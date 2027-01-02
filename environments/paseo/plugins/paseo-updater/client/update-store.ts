// What the app knows about the update, shared by the notice and the sidebar. The notice has to
// decide in the middle of a press, so the daemon is asked ahead of time.

import type { UpdateStatus } from '../shared/contracts';

/** How often the daemon is asked while an update is under way, and while there is none. */
const ACTIVE_INTERVAL_MS = 3000;
const IDLE_INTERVAL_MS = 30000;

export interface UpdateSnapshot {
  /** The daemon's last answer, or null before the first one. */
  status: UpdateStatus | null;

  /** Why the last press did nothing, or null. */
  failure: string | null;

  /** Whether a press is being carried out. */
  isBusy: boolean;

  /** Whether that press starts an update. */
  isStarting: boolean;
}

/** The requests the store makes of the daemon. */
export interface UpdateRequests {
  read(): Promise<UpdateStatus>;
  start(version: string): Promise<UpdateStatus>;
  cancel(): Promise<UpdateStatus>;
  dismiss(version: string): Promise<UpdateStatus>;
  choose(provider: string): Promise<UpdateStatus>;
}

export interface UpdateStore {
  getSnapshot(): UpdateSnapshot;
  subscribe(listener: () => void): () => void;
  start(version: string): Promise<void>;
  cancel(): Promise<void>;
  dismiss(version: string): Promise<void>;
  choose(provider: string): Promise<void>;
  stop(): void;
}

/**
 * The version to offer in the plugin's own notice, or null. An update that is under way or has
 * failed is shown instead, and a finished one gives way to the next version only.
 */
export function offerToShow({ status, failure, isStarting }: Readonly<UpdateSnapshot>): string | null {
  if (status === null || status.offer === null || failure !== null || isStarting) {
    return null;
  }

  const { state, offer } = status;
  const hasEnded = state !== null && ['done', 'failed', 'cancelled'].includes(state.phase);
  return (state === null || (hasEnded && state.version !== offer) ? offer : null);
}

/** Starts asking the daemon until `stop` is called. */
export function createUpdateStore(requests: UpdateRequests): UpdateStore {
  let snapshot: UpdateSnapshot = { status: null, failure: null, isBusy: false, isStarting: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isStopped = false;
  const listeners = new Set<() => void>();

  function publish(patch: Partial<UpdateSnapshot>): void {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) {
      listener();
    }
  }

  function schedule(): void {
    clearTimeout(timer);
    if (!isStopped) {
      const phase = snapshot.status?.state?.phase;
      const isActive = snapshot.status === null || (phase !== undefined && phase !== 'done');
      timer = setTimeout(() => { void poll(); }, (isActive ? ACTIVE_INTERVAL_MS : IDLE_INTERVAL_MS));
    }
  }

  async function poll(): Promise<void> {
    try {
      const status = await requests.read();
      if (!snapshot.isBusy && JSON.stringify(status) !== JSON.stringify(snapshot.status)) {
        publish({ status });
      }
    } catch {
      // The daemon is away while Paseo is being replaced. The last answer stays on screen.
    }

    schedule();
  }

  async function press(request: () => Promise<UpdateStatus>, isStarting = false): Promise<void> {
    if (snapshot.isBusy) {
      return;
    }

    publish({ isBusy: true, isStarting, failure: null });
    try {
      publish({ status: await request(), isBusy: false, isStarting: false });
    } catch (error: unknown) {
      publish({
        failure: (error instanceof Error ? error.message : String(error)),
        isBusy: false,
        isStarting: false,
      });
    }

    schedule();
  }

  void poll();
  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start: (version) => press(() => requests.start(version), true),
    cancel: () => press(() => requests.cancel()),
    dismiss: (version) => press(() => requests.dismiss(version)),
    choose: (provider) => press(() => requests.choose(provider)),
    stop() {
      isStopped = true;
      clearTimeout(timer);
    },
  };
}
