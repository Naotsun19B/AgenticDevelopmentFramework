// Applies the new-chat defaults to a draft composer. Paseo starts a Claude draft
// in the mode and effort the device last remembered, which falls back to Always
// Ask and the model's own default effort (Medium for current models); this sets
// Auto mode and High effort once per draft. A marker in the draft's metadata
// records that the defaults were applied, so a remount (the overflow sheet mounts
// a second instance) never overrides what the person picked by hand afterwards.
// Paseo sends draft metadata with the new agent and clears it once the prompt is
// sent, so the next draft starts unmarked.

import { useComposer } from '@getpaseo/plugin/client';
import { type ReactElement, useEffect, useRef } from 'react';

/** The provider the defaults are for. */
const TARGET_PROVIDER = 'claude';

/** The mode a new chat starts in: Auto mode, which reviews permission prompts with a classifier. */
const DEFAULT_MODE_ID = 'auto';

/** The effort a new chat starts with. */
const DEFAULT_THINKING_ID = 'high';

/** The draft metadata key that marks a draft whose defaults were applied. */
export const APPLIED_METADATA_KEY = 'new-chat-defaults.applied';

/**
 * An invisible composer item: renders nothing, and on a fresh Claude draft sets
 * the mode and effort once. A running agent's composer is left alone.
 */
export function ApplyNewChatDefaults(): ReactElement | null {
  const composer = useComposer();
  const { provider, model, mode } = composer.agent;
  const isDraft = (composer.context === 'draft' || composer.context === 'new-workspace');
  const isApplied = (composer.agent.metadata[APPLIED_METADATA_KEY] === true);

  // The model and mode are null until the draft has loaded its provider's choices; waiting for them
  // keeps the defaults from being overwritten by the device's remembered values arriving later.
  const isReady = (
    isDraft &&
    !isApplied &&
    provider === TARGET_PROVIDER &&
    model !== null &&
    mode !== null
  );

  // Set once this instance has started applying, so a re-render before the marker lands does not start again.
  const hasStartedRef = useRef(false);

  useEffect(() => {
    if (!isReady || hasStartedRef.current) {
      return;
    }

    hasStartedRef.current = true;

    // The marker goes first, so a second instance rendering meanwhile sees it and stays out.
    const apply = async (): Promise<void> => {
      await composer.setMetadata({ [APPLIED_METADATA_KEY]: true });
      await composer.setMode(DEFAULT_MODE_ID);

      // A model without effort levels refuses the option; the mode is still set.
      await composer.setThinking(DEFAULT_THINKING_ID).catch((error: unknown) => {
        console.warn('[new-chat-defaults] could not set the effort:', error);
      });
    };
    void apply().catch((error: unknown) => {
      console.error('[new-chat-defaults] could not apply the defaults:', error);
    });
  }, [isReady, composer]);

  return null;
}
