// The registry of decision providers. The router and the hooks module look
// providers up by id here and never import a concrete provider themselves.
// One id selects a provider for every question it answers (routing and the
// turn-ending guard), so /lr-provider switches both together.

import type { ClosingClassifier, DecisionProvider } from './decision-provider'
import { haikuClosing, haikuProvider } from './haiku-provider'
import { jevClosing, jevProvider } from './jev-provider'
import { localClosing, localProvider } from './local-provider'

export const PROVIDERS: Readonly<Record<string, DecisionProvider>> = {
  [haikuProvider.id]: haikuProvider,
  [jevProvider.id]: jevProvider,
  [localProvider.id]: localProvider,
}

export const CLOSING_CLASSIFIERS: Readonly<Record<string, ClosingClassifier>> = {
  [haikuClosing.id]: haikuClosing,
  [jevClosing.id]: jevClosing,
  [localClosing.id]: localClosing,
}

export const DEFAULT_PROVIDER_ID = haikuProvider.id

export const providerIds = (): string[] => Object.keys(PROVIDERS)

export const resolveProvider = (id: string): DecisionProvider | undefined => PROVIDERS[id]

export const resolveClosing = (id: string): ClosingClassifier | undefined => CLOSING_CLASSIFIERS[id]
