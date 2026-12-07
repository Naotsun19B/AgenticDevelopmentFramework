import type { PluginClientContext, PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { SidebarRow } from '@getpaseo/plugin/client/ui';
import type { ReactElement } from 'react';

import { messages } from './client/hub/translations';
import { SettingsScreen } from './client/settings-screen';

/** The screen's ID, which the sidebar row opens. */
const SCREEN_ID = 'plugin-settings';

/** The sidebar row's icon (Lucide). */
const ICON = 'SlidersHorizontal';

/** The sidebar row that opens the screen, marked while the screen is open. */
function SettingsSidebarRow({ currentScreen, openScreen }: PluginSidebarItemProps): ReactElement {
  return (
    <SidebarRow
      icon={ICON}
      active={currentScreen?.screenId === SCREEN_ID}
      onPress={() => openScreen({ screenId: SCREEN_ID })}
    />
  );
}

/**
 * Adds the Plugin Settings screen, which gathers the settings of every feature ADF
 * adds to Paseo, and a row at the top of the sidebar that opens it. Each panel
 * reads and writes through the daemon side, which keeps nothing of its own: the
 * settings live in the packs' files and the framework's user data area.
 */
export default function contribute(client: PluginClientContext): () => void {
  // The screen's title and the sidebar row's label.
  const title = messages.message('title');
  const removeScreen = client.addScreen({ id: SCREEN_ID, title, Component: SettingsScreen });
  const removeSidebarItem = client.addSidebarHeaderItem({ id: SCREEN_ID, title, Component: SettingsSidebarRow });
  return () => {
    void removeSidebarItem();
    void removeScreen();
  };
}
