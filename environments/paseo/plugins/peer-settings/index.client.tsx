import type { PluginClientContext } from '@getpaseo/plugin/client';

import { PeerSettingsScreen } from './client/settings-screen';

/** The settings tab's title under Settings > Plugins. */
const SETTINGS_TITLE = 'Peer routing';

/** The settings tab's Lucide icon. */
const SETTINGS_ICON = 'Split';

/**
 * Adds a tab under Settings > Plugins that edits who takes each use of the
 * peer pack: the use's default peers and permission for the same harness, and
 * an override per asking harness. The daemon side reads and writes through
 * the pack's own peer.py, so the tab holds no copy of the settings.
 */
export default function contribute(client: PluginClientContext): () => void {
  const removeSettings = client.addSettingsScreen({
    id: 'peer-settings',
    title: SETTINGS_TITLE,
    icon: SETTINGS_ICON,
    Component: PeerSettingsScreen,
  });

  return () => {
    void removeSettings();
  };
}
