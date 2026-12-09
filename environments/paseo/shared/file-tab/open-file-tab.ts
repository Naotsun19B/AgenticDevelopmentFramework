// Opens a file in Paseo's own file tab, the tab an agent reply's file link opens. The plugin API has
// no call made for files, but the workspace layout opens Paseo's own panels by their `paseo/...`
// name as it opens a plugin's, and the file tab is one of them. It takes the file's path and,
// optionally, the lines to show. A path outside the workspace opens too: the tab reads it from its
// drive's root, as it does for a link. The SDK's typings do not list the file tab's params; they
// are read from the Paseo app's implementation, so a Paseo update may change them.
//
// Paseo tells one file tab from another by the path text alone, and its own ways of opening a file
// write that text differently: the Files explorer writes it relative to the workspace, a link writes
// it absolute. So an open tab of the file is looked for first, whatever way it was opened, and the
// file is opened with that tab's own path text, which brings the tab to the front instead of adding
// a second one.

import type {
  PluginOpenTabOptions,
  PluginPanelTargetParams,
  PluginTabLocation,
  PluginWorkspaceLayout,
} from '@getpaseo/plugin/client';

/** Paseo's own file tab. */
const FILE_PANEL_ID = 'paseo/file';

/** A path that starts at a drive (`C:/`) or at the root (`/`), once its separators are forward slashes. */
const ABSOLUTE_PATH_PATTERN = /^(?:[A-Za-z]:\/|\/)/;

/** A path on a Windows drive, which is compared without regard to letter case. */
const DRIVE_PATH_PATTERN = /^[A-Za-z]:\//;

/** Whether `line` is a one-based line the file tab takes. */
function isLine(line: number | undefined): line is number {
  return (line !== undefined && Number.isInteger(line) && line > 0);
}

/** `filePath` with forward slashes and without `.` segments, doubled slashes or a trailing slash. */
function withForwardSlashes(filePath: string): string {
  const segments = filePath.replace(/\\/g, '/').split('/');
  const keptSegments = segments.filter((segment, index) => segment !== '.' && (segment !== '' || index === 0));
  return keptSegments.join('/');
}

/**
 * The text `filePath` is compared by: absolute, with forward slashes, and in lower case on a
 * Windows drive. A relative path is taken from `workspaceDirectory`, as the file tab reads it;
 * without the directory, it is compared as written.
 */
function comparablePath(filePath: string, workspaceDirectory: string | null): string {
  const slashedPath = withForwardSlashes(filePath.trim());
  const isRelative = !ABSOLUTE_PATH_PATTERN.test(slashedPath);
  const absolutePath = (
    isRelative && workspaceDirectory !== null ?
    `${withForwardSlashes(workspaceDirectory.trim())}/${slashedPath}` :
    slashedPath
  );
  return (DRIVE_PATH_PATTERN.test(absolutePath) ? absolutePath.toLowerCase() : absolutePath);
}

/**
 * The path text of an open file tab showing `filePath`, or null when none does. A tab's relative
 * path is read from `workspaceDirectory`. The focused tab wins when several show the file.
 */
export function openFileTabPath(
  layout: PluginWorkspaceLayout,
  workspaceDirectory: string | null,
  filePath: string,
): string | null {
  const wantedPath = comparablePath(filePath, workspaceDirectory);
  const layoutState = layout.get();
  let foundPath: string | null = null;
  for (const tab of layoutState.tabs) {
    const tabPath = tab.params.path;
    if (tab.panelId !== FILE_PANEL_ID || typeof tabPath !== 'string') {
      continue;
    }

    if (comparablePath(tabPath, workspaceDirectory) !== wantedPath) {
      continue;
    }

    if (tab.id === layoutState.focusedTabId) {
      return tabPath;
    }

    foundPath ??= tabPath;
  }

  return foundPath;
}

/**
 * Opens `filePath` in the workspace's file tab and answers where the tab is. An open tab of the
 * same file is reused and brought to the front, however its path was written; `workspaceDirectory`
 * is where a tab's relative path, as the Files explorer writes it, is read from. `lineStart` and
 * `lineEnd` are one-based; the tab switches to the source view, scrolls to `lineStart`, and selects
 * from its start to the end of `lineEnd` when `lineEnd` is past it, or only places the cursor on
 * `lineStart` otherwise. Without `lineStart`, the tab opens in its preview where the file has one.
 * `options` places a tab that is not open yet, such as in the side pane for "Open to the side".
 * Throws when the workspace's layout cannot open the tab, such as for a workspace the client does
 * not know.
 */
export function openFileTab(
  layout: PluginWorkspaceLayout,
  workspaceDirectory: string | null,
  filePath: string,
  lineStart?: number,
  lineEnd?: number,
  options?: PluginOpenTabOptions,
): PluginTabLocation {
  // Without an open tab, forward slashes, as the app writes the path of a tab opened from a link.
  const path = openFileTabPath(layout, workspaceDirectory, filePath) ?? filePath.replace(/\\/g, '/');
  if (!isLine(lineStart)) {
    return layout.open({ panelId: FILE_PANEL_ID, params: { path } }, options);
  }

  const hasEnd = (isLine(lineEnd) && lineEnd >= lineStart);
  const params: PluginPanelTargetParams = (hasEnd ? { path, lineStart, lineEnd } : { path, lineStart });
  return layout.open({ panelId: FILE_PANEL_ID, params }, options);
}
