import type { PluginCleanup } from '@getpaseo/plugin';
import type { PluginClientContext, PluginSidebarItemContribution, PluginText } from '@getpaseo/plugin/client';

/**
 * The compact footer lives in More. The compact header is the group below native Usage.
 * Mount only one meter so an invisible placement never subscribes or polls.
 */
export function registerMeter(
  client: PluginClientContext,
  item: PluginSidebarItemContribution<PluginText>,
): PluginCleanup {
  const { id, title, Component } = item;
  const removeWide = client.addSidebarFooterItem({
    id,
    title,
    Component: (props) => (props.layout.compact ? null : <Component {...props} />),
  });
  const removeCompact = client.addSidebarHeaderItem({
    id: 'compact-' + id,
    title,
    Component: (props) => (props.layout.compact ? <Component {...props} /> : null),
  });

  return () => {
    void removeCompact();
    void removeWide();
  };
}
