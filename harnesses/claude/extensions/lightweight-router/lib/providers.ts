// The registry of decision providers. The router and the hooks module look
// providers up by id here and never import a concrete provider themselves.
// One id selects a provider for every question it answers (routing and the
// turn-ending guard), so /lr-provider switches both together.

import type { ClosingClassifier, DecisionProvider } from './decision-provider'
import { haikuClosing, haikuProvider } from './haiku-provider'
import { jevClosing, jevProvider } from './jev-provider'
import { localProvider } from './local-provider'
import { DEFAULT_GUARD_SETTINGS, type GuardSettings } from './vendored-modules/lightweight-router/guard-settings';
import { createLocalClassifier, LOCAL_CLASSIFIER_ID } from './vendored-modules/lightweight-router/local-classifier';

export const PROVIDERS: Readonly<Record<string, DecisionProvider>> = {
  [haikuProvider.id]: haikuProvider,
  [jevProvider.id]: jevProvider,
  [localProvider.id]: localProvider,
}

/**
 * The turn-ending classifiers by id. Each is made from the guard's settings,
 * because a classifier may take its address, model or floor from them.
 */
export const CLOSING_CLASSIFIERS: Readonly<Record<string, (settings: Readonly<GuardSettings>) => ClosingClassifier>> = {
  [haikuClosing.id]: () => haikuClosing,
  [jevClosing.id]: () => jevClosing,
  [LOCAL_CLASSIFIER_ID]: (settings) => createLocalClassifier(settings.local),
};

export const DEFAULT_PROVIDER_ID = haikuProvider.id

export const providerIds = (): string[] => Object.keys(PROVIDERS)

export const resolveProvider = (id: string): DecisionProvider | undefined => PROVIDERS[id]

/** The turn-ending classifier selected by an id, set up with the guard's settings; undefined for an unknown id. */
export function resolveClosing(
  id: string,
  settings: Readonly<GuardSettings> = DEFAULT_GUARD_SETTINGS,
): ClosingClassifier | undefined {
  return CLOSING_CLASSIFIERS[id]?.(settings);
}
