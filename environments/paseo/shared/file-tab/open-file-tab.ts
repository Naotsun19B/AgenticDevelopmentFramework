// Opens a file in Paseo's own file tab, the tab an agent reply's file link opens. The plugin API has
// no call made for files, but the workspace layout opens Paseo's own panels by their `paseo/...`
// name as it opens a plugin's, and the file tab is one of them. It takes the file's path and,
// optionally, the lines to show. A path outside the workspace opens too: the tab reads it from its
// drive's root, as it does for a link. The SDK's typings do not list the file tab's params; they
// are read from the Paseo app's implementation, so a Paseo update may change them.

import type { PluginTabLocation, PluginWorkspaceLayout } from '@getpaseo/plugin/client';

/** Paseo's own file tab. */
const FILE_PANEL_ID = 'paseo/file';

/** Whether `line` is a one-based line the file tab takes. */
function isLine(line: number | undefined): line is number {
  return (line !== undefined && Number.isInteger(line) && line > 0);
}

/**
 * Opens `filePath` in the workspace's file tab and answers where the tab is. An open tab of the
 * same file is reused and brought to the front. `lineStart` and `lineEnd` are one-based; the tab
 * switches to the source view, scrolls to `lineStart`, and selects from its start to the end of
 * `lineEnd` when `lineEnd` is past it, or only places the cursor on `lineStart` otherwise. Without
 * `lineStart`, the tab opens in its preview where the file has one. Throws when the workspace's
 * layout cannot open the tab, such as for a workspace the client does not know.
 */
export function openFileTab(
  layout: PluginWorkspaceLayout,
  filePath: string,
  lineStart?: number,
  lineEnd?: number,
): PluginTabLocation {
  // Forward slashes, as the app writes the path of a tab opened from a link, so both find one tab.
  const path = filePath.replace(/\\/g, '/');
  if (!isLine(lineStart)) {
    return layout.open({ panelId: FILE_PANEL_ID, params: { path } });
  }

  const hasEnd = (isLine(lineEnd) && lineEnd >= lineStart);
  return layout.open({ panelId: FILE_PANEL_ID, params: (hasEnd ? { path, lineStart, lineEnd } : { path, lineStart }) });
}
