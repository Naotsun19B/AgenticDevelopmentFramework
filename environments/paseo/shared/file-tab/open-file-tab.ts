// Opens a file in Paseo's own file tab, the tab an agent reply's file link opens. The plugin API has
// no call made for files, but the workspace layout opens Paseo's own panels by their `paseo/...`
// name as it opens a plugin's, and the file tab is one of them. It takes the file's path and,
// optionally, the lines to show. A path outside the workspace opens too: the tab reads it from its
// drive's root, as it does for a link. The SDK's typings do not list the file tab's params; they
// are read from the Paseo app's implementation, so a Paseo update may change them.

import type { PluginTabLocation, PluginWorkspaceLayout } from '@getpaseo/plugin/client';

/** Paseo's own file tab. */
const FILE_PANEL_ID = 'paseo/file';

/**
 * Opens `filePath` in the workspace's file tab and answers where the tab is. An open tab of the
 * same file is reused and brought to the front. `lineStart` is one-based; the tab scrolls to it
 * and marks it. Throws when the workspace's layout cannot open the tab, such as for a workspace
 * the client does not know.
 */
export function openFileTab(layout: PluginWorkspaceLayout, filePath: string, lineStart?: number): PluginTabLocation {
  // Forward slashes, as the app writes the path of a tab opened from a link, so both find one tab.
  const path = filePath.replace(/\\/g, '/');
  const hasLine = (lineStart !== undefined && Number.isInteger(lineStart) && lineStart > 0);
  return layout.open({ panelId: FILE_PANEL_ID, params: (hasLine ? { path, lineStart } : { path }) });
}
