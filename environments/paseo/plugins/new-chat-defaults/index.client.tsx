import type { PluginClientContext } from '@getpaseo/plugin/client';

import { ApplyNewChatDefaults } from './client/apply-defaults';

/**
 * Starts each new chat in its provider's new-chat mode (Auto for Claude and
 * Antigravity, Auto-review for Codex) with High effort, through an invisible
 * composer item that sets them once per draft.
 */
export default function contribute(client: PluginClientContext): () => void {
  const removeItem = client.addComposerItem({ id: 'apply-defaults', Component: ApplyNewChatDefaults });
  return () => {
    void removeItem();
  };
}
