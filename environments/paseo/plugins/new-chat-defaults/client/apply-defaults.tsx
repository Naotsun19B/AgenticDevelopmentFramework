// Applies each provider's permission mode and High effort to a draft composer.
// A marker in the draft's metadata
// records that the defaults were applied, so a remount (the overflow sheet mounts
// a second instance) never overrides what the person picked by hand afterwards.
// Paseo sends draft metadata with the new agent and clears it once the prompt is
// sent, so the next draft starts unmarked.

import { useComposer } from '@getpaseo/plugin/client';
import { type ReactElement, useEffect, useRef } from 'react';

/** Permission modes selected on a fresh draft, using each provider's own IDs. */
const DEFAULT_MODES: ReadonlyMap<string, string> = new Map([
  ['claude', 'auto'],
  ['codex', 'auto-review'],
  ['antigravity', 'default'],
]);

/** The effort a new chat starts with. */
const DEFAULT_THINKING_ID = 'high';

/** The draft metadata key that marks a draft whose defaults were applied. */
export const APPLIED_METADATA_KEY = 'new-chat-defaults.applied';

/**
 * An invisible composer item: renders nothing, and on a supported fresh draft sets
 * the mode and effort once. A running agent's composer is left alone.
 */
export function ApplyNewChatDefaults(): ReactElement | null {
  const composer = useComposer();
  const { provider, model, mode } = composer.agent;
  const isDraft = (composer.context === 'draft' || composer.context === 'new-workspace');
  const marker = composer.agent.metadata[APPLIED_METADATA_KEY];
  const appliedProviders = (Array.isArray(marker) ? marker : (marker === true ? ['claude'] : []));
  const isApplied = appliedProviders.includes(provider);
  const defaultMode = (provider === null ? undefined : DEFAULT_MODES.get(provider));

  // The model and mode are null until the draft has loaded its provider's choices; waiting for them
  // keeps the defaults from being overwritten by the device's remembered values arriving later.
  const isReady = (
    isDraft &&
    !isApplied &&
    defaultMode !== undefined &&
    model !== null &&
    mode !== null
  );

  // Set once this instance has started applying, so a re-render before the marker lands does not start again.
  const startedProviders = useRef(new Set<string>());

  useEffect(() => {
    if (!isReady || provider === null || defaultMode === undefined || startedProviders.current.has(provider)) {
      return;
    }

    startedProviders.current.add(provider);

    // The marker goes first, so a second instance rendering meanwhile sees it and stays out.
    const apply = async (): Promise<void> => {
      await composer.setMetadata({ [APPLIED_METADATA_KEY]: [...appliedProviders, provider] });
      await composer.setMode(defaultMode);

      // A model without effort levels refuses the option; the mode is still set.
      await composer.setThinking(DEFAULT_THINKING_ID).catch((error: unknown) => {
        console.warn('[new-chat-defaults] could not set the effort:', error);
      });
    };
    void apply().catch((error: unknown) => {
      console.error('[new-chat-defaults] could not apply the defaults:', error);
    });
  }, [isReady, composer, defaultMode, provider, appliedProviders]);

  return null;
}
