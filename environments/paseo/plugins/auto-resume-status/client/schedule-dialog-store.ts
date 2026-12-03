// Which agent the schedule dialog is open for, and which mounted clock button
// draws it. The clock button is a composer item, and Paseo mounts a second
// instance of it in the composer's overflow sheet, which closes once a control
// in it is pressed. Keeping the dialog's state here, and letting the
// longest-mounted instance draw it, keeps the dialog open after that sheet goes.

/** An open schedule dialog. */
export interface ScheduleDialogRequest {
  /** The Paseo agent the post goes to. */
  agentId: string;
}

/** The dialog's state, shared by every clock button of the plugin. */
export interface ScheduleDialogStore {
  /** Calls `listener` on every change; returns the unsubscriber. */
  subscribe(listener: () => void): () => void;

  /** The open dialog, or null when it is closed. */
  request(): ScheduleDialogRequest | null;

  /** Opens the dialog for an agent, replacing one already open. */
  open(agentId: string): void;

  /** Closes the dialog. */
  close(): void;

  /** A new ID for a mounted clock button. */
  nextHostId(): number;

  /** Records a mounted clock button. */
  addHost(hostId: number): void;

  /** Forgets an unmounted clock button. */
  removeHost(hostId: number): void;

  /** Whether this clock button draws the dialog: the longest-mounted one does. */
  isHost(hostId: number): boolean;
}

/** Makes the store one plugin client shares. */
export function createScheduleDialogStore(): ScheduleDialogStore {
  // The open dialog.
  let current: ScheduleDialogRequest | null = null;

  // The mounted clock buttons, in the order they mounted.
  const hosts = new Set<number>();

  // The last host ID handed out.
  let lastHostId = 0;

  // Who to tell about a change.
  const listeners = new Set<() => void>();

  const notify = (): void => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    request() {
      return current;
    },
    open(agentId) {
      current = { agentId };
      notify();
    },
    close() {
      if (current !== null) {
        current = null;
        notify();
      }
    },
    nextHostId() {
      lastHostId += 1;
      return lastHostId;
    },
    addHost(hostId) {
      hosts.add(hostId);
      notify();
    },
    removeHost(hostId) {
      if (hosts.delete(hostId)) {
        notify();
      }
    },
    isHost(hostId) {
      const first = hosts.values().next();
      return (!first.done && first.value === hostId);
    },
  };
}
