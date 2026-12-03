// Which agent the schedule dialog is open for, and which mounted clock button
// draws it. The clock button is a composer item: Paseo mounts one in the composer
// of every open agent tab, and a second one in a composer's overflow sheet, which
// closes once a control in it is pressed. Paseo also stops rendering the tabs that
// are not on screen, so a dialog drawn by a button of another tab shows only when
// that tab is opened.
//
// So the button that was pressed draws the dialog. When it goes (the overflow
// sheet closed), a button in the focused agent's composer takes over; a button of
// a tab off screen never does.

/** An open schedule dialog. */
export interface ScheduleDialogRequest {
  /** The Paseo agent the post goes to. */
  agentId: string;

  /** The clock button that was pressed. */
  openerHostId: number;
}

/** The dialog's state, shared by every clock button of the plugin. */
export interface ScheduleDialogStore {
  /** Calls `listener` on every change; returns the unsubscriber. */
  subscribe(listener: () => void): () => void;

  /** The open dialog, or null when it is closed. */
  request(): ScheduleDialogRequest | null;

  /** Opens the dialog for an agent from a pressed clock button, replacing one already open. */
  open(agentId: string, openerHostId: number): void;

  /** Closes the dialog. */
  close(): void;

  /** A new ID for a mounted clock button. */
  nextHostId(): number;

  /** Records a mounted clock button, and whether it sits in the focused agent's composer. */
  addHost(hostId: number, isInFocusedComposer: boolean): void;

  /** Records whether a mounted clock button sits in the focused agent's composer. */
  setHostFocus(hostId: number, isInFocusedComposer: boolean): void;

  /** Forgets an unmounted clock button. */
  removeHost(hostId: number): void;

  /** Whether this clock button draws the open dialog. */
  isDrawer(hostId: number): boolean;
}

/**
 * The clock button that draws the open dialog: the pressed one while it is
 * mounted, else the first one in the focused agent's composer, else none.
 */
export function drawerOf(
  request: ScheduleDialogRequest | null,
  hosts: ReadonlyMap<number, boolean>,
): number | null {
  if (request === null) {
    return null;
  }

  if (hosts.has(request.openerHostId)) {
    return request.openerHostId;
  }

  for (const [hostId, isInFocusedComposer] of hosts) {
    if (isInFocusedComposer) {
      return hostId;
    }
  }

  return null;
}

/** Makes the store one plugin client shares. */
export function createScheduleDialogStore(): ScheduleDialogStore {
  // The open dialog.
  let current: ScheduleDialogRequest | null = null;

  // The mounted clock buttons in the order they mounted, each with whether it sits in the focused composer.
  const hosts = new Map<number, boolean>();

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
    open(agentId, openerHostId) {
      current = { agentId, openerHostId };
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
    addHost(hostId, isInFocusedComposer) {
      hosts.set(hostId, isInFocusedComposer);
      notify();
    },
    setHostFocus(hostId, isInFocusedComposer) {
      if (hosts.has(hostId) && hosts.get(hostId) !== isInFocusedComposer) {
        hosts.set(hostId, isInFocusedComposer);
        notify();
      }
    },
    removeHost(hostId) {
      if (hosts.delete(hostId)) {
        notify();
      }
    },
    isDrawer(hostId) {
      return drawerOf(current, hosts) === hostId;
    },
  };
}
