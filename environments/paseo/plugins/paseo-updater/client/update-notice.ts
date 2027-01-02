// Takes over the install button of Paseo's update notice. Paseo offers plugins no way to replace
// that button, so its events are caught on the window before React sees them. The check in
// environments/paseo/updater proves on every new version that this still works.

/** The notice, and its button that installs the update. The first button shows the release notes. */
const NOTICE_SELECTOR = '[data-testid="update-callout"]';
const INSTALL_SELECTOR = '[data-testid="update-callout-action-1"]';

/** Every event a press is made of. Letting one through would let Paseo see the press. */
const PRESS_EVENTS = [
  'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'click', 'keydown', 'keyup',
] as const;

/**
 * The version a notice offers, or null for a notice that offers none, such as a failed download. The
 * text of a notice runs its title, version and sentence together, so nothing is expected around it.
 */
export function offeredVersion(noticeText: string): string | null {
  return /v(\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?)/.exec(noticeText)?.[1] ?? null;
}

/** Whether an event carries out a press, rather than being one of the steps that lead to it. */
export function isPress(event: Readonly<{ type: string; key?: string; repeat?: boolean }>): boolean {
  return (
    event.type === 'click' ||
    (event.type === 'keydown' && event.repeat !== true && (event.key === 'Enter' || event.key === ' '))
  );
}

/**
 * Calls `onInstall` with the offered version instead of letting Paseo install it, while
 * `canTakeOver` allows it. Returns the cleanup.
 */
export function interceptUpdateNotice(
  target: Window,
  canTakeOver: () => boolean,
  onInstall: (version: string) => void,
): () => void {
  const intercept = (event: Event): void => {
    const button = (event.target instanceof Element ? event.target.closest(INSTALL_SELECTOR) : null);
    const version = offeredVersion(button?.closest(NOTICE_SELECTOR)?.textContent ?? '');
    if (version === null || !canTakeOver()) {
      return;
    }

    // Tab and the other keys keep moving the focus.
    const isKey = event instanceof KeyboardEvent;
    if (isKey && event.key !== 'Enter' && event.key !== ' ') {
      return;
    }

    event.stopImmediatePropagation();
    if (isKey || event.type === 'click') {
      event.preventDefault();
    }

    if (isPress(event as KeyboardEvent)) {
      onInstall(version);
    }
  };
  for (const name of PRESS_EVENTS) {
    target.addEventListener(name, intercept, true);
  }

  return () => {
    for (const name of PRESS_EVENTS) {
      target.removeEventListener(name, intercept, true);
    }
  };
}
