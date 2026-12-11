// Applies the permission mode and effort the person chose for the provider's new
// chats in Plugin Settings to a draft composer. The daemon reads the choice when
// the draft is ready, so a change applies from the next draft.
// A marker in the draft's metadata
// records that the defaults were applied, so a remount (the overflow sheet mounts
// a second instance) never overrides what the person picked by hand afterwards.
// Paseo sends draft metadata with the new agent and clears it once the prompt is
// sent, so the next draft starts unmarked.

import { useComposer, useRpc } from '@getpaseo/plugin/client';
import { type ReactElement, useEffect, useRef } from 'react';

import { newChatDefaultRead } from '../shared/contracts';
import { builtInNewChatDefaultOf } from '../shared/vendored-modules/new-chat-defaults/settings';

/** The draft metadata key that marks a draft whose defaults were applied. */
export const APPLIED_METADATA_KEY = 'new-chat-defaults.applied';

/**
 * An invisible composer item: renders nothing, and on a fresh draft sets
 * the mode and effort once. A running agent's composer is left alone.
 */
export function ApplyNewChatDefaults(): ReactElement | null {
  const composer = useComposer();
  const readDefault = useRpc(newChatDefaultRead);
  const { provider, model, mode } = composer.agent;
  const isDraft = (composer.context === 'draft' || composer.context === 'new-workspace');
  const marker = composer.agent.metadata[APPLIED_METADATA_KEY];
  const appliedProviders = (Array.isArray(marker) ? marker : (marker === true ? ['claude'] : []));
  const isApplied = (provider !== null && appliedProviders.includes(provider));

  // The model and mode are null until the draft has loaded its provider's choices; waiting for them
  // keeps the defaults from being overwritten by the device's remembered values arriving later.
  const isReady = (
    isDraft &&
    !isApplied &&
    model !== null &&
    mode !== null
  );

  // Set once this instance has started applying, so a re-render before the marker lands does not start again.
  const startedProviders = useRef(new Set<string>());

  useEffect(() => {
    if (!isReady || provider === null || startedProviders.current.has(provider)) {
      return;
    }

    startedProviders.current.add(provider);

    // The marker goes first, so a second instance rendering meanwhile sees it and stays out.
    const apply = async (): Promise<void> => {
      await composer.setMetadata({ [APPLIED_METADATA_KEY]: [...appliedProviders, provider] });
      const choice = await readDefault({ provider }).catch((error: unknown) => {
        console.warn('[new-chat-defaults] could not read the choice, so the built-in one is used:', error);
        return builtInNewChatDefaultOf(provider);
      });

      // A mode the provider no longer offers is refused; the effort is still set.
      if (choice.modeId !== null) {
        await composer.setMode(choice.modeId).catch((error: unknown) => {
          console.warn('[new-chat-defaults] could not set the mode:', error);
        });
      }

      // A model without the effort refuses the option; the mode is still set.
      if (choice.thinkingOptionId !== null) {
        await composer.setThinking(choice.thinkingOptionId).catch((error: unknown) => {
          console.warn('[new-chat-defaults] could not set the effort:', error);
        });
      }
    };
    void apply().catch((error: unknown) => {
      console.error('[new-chat-defaults] could not apply the defaults:', error);
    });
  }, [isReady, composer, provider, appliedProviders, readDefault]);

  return null;
}
