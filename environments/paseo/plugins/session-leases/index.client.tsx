import type { PluginClientContext, PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { SidebarRow } from '@getpaseo/plugin/client/ui';
import type { ReactElement } from 'react';

import { LeasesScreen } from './client/leases-screen';
import { messages } from './client/translations';

/** The screen's ID, which the sidebar row opens. */
const SCREEN_ID = 'leases';

/** The sidebar row's icon (Lucide). */
const ICON = 'Lock';

/** The sidebar row that opens the screen, marked while the screen is open. */
function LeasesSidebarRow({ currentScreen, openScreen }: PluginSidebarItemProps): ReactElement {
  return (
    <SidebarRow
      icon={ICON}
      active={currentScreen?.screenId === SCREEN_ID}
      onPress={() => openScreen({ screenId: SCREEN_ID })}
    />
  );
}

/**
 * Adds the session leases screen and the sidebar row that opens it. The screen
 * reads the leases through the daemon while it is open, so nothing runs while
 * it is closed.
 */
export default function contribute(client: PluginClientContext): () => void {
  // The screen's title and the sidebar row's label.
  const title = messages.message('screen.title');
  const removeScreen = client.addScreen({ id: SCREEN_ID, title, Component: LeasesScreen });
  const removeSidebarItem = client.addSidebarHeaderItem({ id: SCREEN_ID, title, Component: LeasesSidebarRow });
  return () => {
    void removeSidebarItem();
    void removeScreen();
  };
}
