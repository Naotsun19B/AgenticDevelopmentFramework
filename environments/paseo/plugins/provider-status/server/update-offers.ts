// The provider updates offered as cards in the sidebar: which release each
// provider has, how its installation is going, and which releases the user closed.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { ProviderUpdateView } from '../shared/contracts';
import { userDataDirectory } from './vendored-modules/python-command/python-command';

/** How long a finished update stays on its card before the card goes away by itself. */
const SUCCESS_VISIBLE_MS = 30 * 1000;

/** What an update check learned about one provider. */
export type UpdateOffer = Omit<ProviderUpdateView, 'phase' | 'error'>;

/** The offered updates. Every change is reported to the callback given at creation. */
export interface UpdateOffers {
  /** Every offered update the user has not closed. */
  views(): ProviderUpdateView[];

  /** The offered update of a provider, closed or not. */
  find(provider: string): ProviderUpdateView | undefined;

  /** Offers a release. The card of the same release, or of a running installation, is left as it is. */
  offer(update: UpdateOffer): void;

  /** Drops a provider that is up to date, so a later release is offered even under the same name. */
  withdraw(provider: string): void;

  /** Drops every provider not listed, except one being installed. */
  retain(providers: readonly string[]): void;

  /** Moves an installation on; `error` says why it failed. */
  setPhase(provider: string, phase: ProviderUpdateView['phase'], error?: string): void;

  /** Closes the card of exactly this release, which is then not offered again. */
  dismiss(provider: string, release: string | null): void;

  /** Stops the pending timers. */
  dispose(): void;
}

/** Where the closed releases are kept, so that they stay closed when the daemon restarts. */
function dismissalsPath(): string {
  return join(userDataDirectory(), 'state', 'provider-status', 'dismissed-updates.json');
}

/** The closed release of each provider; empty when the file is missing or unreadable. */
function readDismissals(): Map<string, string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(dismissalsPath(), 'utf8'));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return new Map();
    }

    return new Map(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch {
    return new Map();
  }
}

/** Saves the closed releases. A failure only means that a card may come back after a restart. */
function writeDismissals(dismissals: ReadonlyMap<string, string>): void {
  const path = dismissalsPath();
  const temporaryPath = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temporaryPath, `${JSON.stringify(Object.fromEntries(dismissals), null, 2)}\n`, 'utf8');
    renameSync(temporaryPath, path);
  } catch (error) {
    console.error('[provider-status] saving closed updates failed', error);
  }
}

/** Makes the set of offered updates; `onChange` hears of every change. */
export function createUpdateOffers(onChange: () => void): UpdateOffers {
  const offers = new Map<string, ProviderUpdateView>();
  const dismissals = readDismissals();
  const successTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const remove = (provider: string): void => {
    clearTimeout(successTimers.get(provider));
    successTimers.delete(provider);
    if (offers.delete(provider)) {
      onChange();
    }
  };

  const isInstalling = (provider: string): boolean => offers.get(provider)?.phase === 'updating';

  return {
    views() {
      // Only an untouched offer can be closed for good; a running or failed one was asked for.
      return [...offers.values()].filter((view) => (
        view.phase !== 'available' || dismissals.get(view.provider) !== (view.release ?? '')
      ));
    },
    find(provider) {
      return offers.get(provider);
    },
    offer(update) {
      const current = offers.get(update.provider);
      if (current?.phase === 'updating') {
        return;
      }

      // Keep a failure visible, but follow a changed installation method.
      const isSameRelease = current !== undefined && current.release === update.release;
      const progress = (
        isSameRelease ?
        { phase: current.phase, error: current.error } :
        { phase: 'available' as const, error: null }
      );
      offers.set(update.provider, { ...update, ...progress });
      onChange();
    },
    withdraw(provider) {
      if (isInstalling(provider)) {
        return;
      }

      if (dismissals.delete(provider)) {
        writeDismissals(dismissals);
      }

      remove(provider);
    },
    retain(providers) {
      for (const provider of [...offers.keys()]) {
        if (!providers.includes(provider) && !isInstalling(provider)) {
          remove(provider);
        }
      }
    },
    setPhase(provider, phase, error) {
      const current = offers.get(provider);
      if (current === undefined) {
        return;
      }

      offers.set(provider, { ...current, phase, error: error ?? null });
      if (phase === 'succeeded') {
        clearTimeout(successTimers.get(provider));
        successTimers.set(provider, setTimeout(() => remove(provider), SUCCESS_VISIBLE_MS));
      }

      onChange();
    },
    dismiss(provider, release) {
      const current = offers.get(provider);
      if (current === undefined || current.release !== release || current.phase === 'updating') {
        return;
      }

      if (current.phase === 'succeeded') {
        remove(provider);
        return;
      }

      dismissals.set(provider, release ?? '');
      writeDismissals(dismissals);
      offers.set(provider, { ...current, phase: 'available', error: null });
      onChange();
    },
    dispose() {
      for (const timer of successTimers.values()) {
        clearTimeout(timer);
      }

      successTimers.clear();
    },
  };
}
