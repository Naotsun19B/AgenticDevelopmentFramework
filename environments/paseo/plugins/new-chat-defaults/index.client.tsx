import type { PluginClientContext } from '@getpaseo/plugin/client';

import { ApplyNewChatDefaults } from './client/apply-defaults';

/**
 * Starts each new chat in the mode and effort chosen for its provider in Plugin
 * Settings > New Chat, through an invisible composer item that sets them once
 * per draft.
 */
export default function contribute(client: PluginClientContext): () => void {
  const removeItem = client.addComposerItem({ id: 'apply-defaults', Component: ApplyNewChatDefaults });
  return () => {
    void removeItem();
  };
}
