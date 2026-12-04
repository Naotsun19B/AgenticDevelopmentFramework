import type { PluginClientContext, PluginSidebarItemProps } from '@getpaseo/plugin/client';
import { SidebarRow } from '@getpaseo/plugin/client/ui';
import type { ReactElement } from 'react';

import { messages } from './client/translations';
import { UsageScreen } from './client/usage-screen';

const SCREEN_ID = 'usage-analytics';

/** Open analytics from a global sidebar item, independently of agent sessions. */
function UsageSidebarRow({ currentScreen, openScreen }: PluginSidebarItemProps): ReactElement {
  return (
    <SidebarRow icon="ChartColumn" active={currentScreen?.screenId === SCREEN_ID}
      onPress={() => openScreen({ screenId: SCREEN_ID })} />
  );
}

/** Register views without starting an import. */
export default function contribute(client: PluginClientContext): () => void {
  const title = messages.message('title');
  const removeScreen = client.addScreen({ id: SCREEN_ID, title, Component: UsageScreen });
  const removeItem = client.addSidebarHeaderItem({ id: SCREEN_ID, title, Component: UsageSidebarRow });
  return () => {
    void removeItem();
    void removeScreen();
  };
}
