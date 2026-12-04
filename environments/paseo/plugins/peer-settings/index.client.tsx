import type { PluginClientContext, PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { SidebarRow } from '@getpaseo/plugin/client/ui';
import type { ReactElement } from 'react';

import { PeerSettingsScreen } from './client/settings-screen';
import { messages } from './client/translations';

/** The screen's ID, which the sidebar row opens. */
const SCREEN_ID = 'peer-settings';

/** The sidebar row's icon (Lucide). */
const ICON = 'Split';

/** The sidebar row that opens the screen, marked while the screen is open. */
function PeerSettingsSidebarRow({ currentScreen, openScreen }: PluginSidebarItemProps): ReactElement {
  return (
    <SidebarRow
      icon={ICON}
      active={currentScreen?.screenId === SCREEN_ID}
      onPress={() => openScreen({ screenId: SCREEN_ID })}
    />
  );
}

/**
 * Adds a screen that edits who takes each use of the peer pack (the use's
 * default peers and permission for the same harness, and an override per
 * asking harness), and a row at the top of the sidebar that opens it. The
 * daemon side reads and writes through the pack's own peer.py, so the screen
 * holds no copy of the settings.
 */
export default function contribute(client: PluginClientContext): () => void {
  // The screen's title and the sidebar row's label.
  const title = messages.message('settings.title');
  const removeScreen = client.addScreen({ id: SCREEN_ID, title, Component: PeerSettingsScreen });
  const removeSidebarItem = client.addSidebarHeaderItem({ id: SCREEN_ID, title, Component: PeerSettingsSidebarRow });
  return () => {
    void removeSidebarItem();
    void removeScreen();
  };
}
