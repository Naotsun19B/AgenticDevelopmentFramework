// How the tree shows an entry's Git state: the name's colour, and a small mark over the bottom
// right of the entry's icon, as an editor's explorer does. Added (new or untracked) is a green
// mark with a plus, modified a yellow dot, a conflict a red mark with an exclamation point. An
// ignored entry has no mark; the row is greyed out instead.

import type { PluginWorkspacePanelProps } from '@getpaseo/plugin/client';
import { Icon } from '@getpaseo/plugin/client/ui';
import type { ReactElement } from 'react';
import { View } from 'react-native';

import type { GitStatus } from '../shared/contracts';
import type { FoldersSettings } from '../shared/vendored-modules/folders-settings/settings';

/** The app's theme, as the host hands it to a panel. */
type PanelTheme = PluginWorkspacePanelProps['theme'];

/** How faint an ignored entry's row is drawn. */
export const IGNORED_OPACITY = 0.6;

/** The glyph drawn inside each state's mark, in a 10 by 10 box; the dot of modified has none. */
const MARK_GLYPHS: Readonly<Record<Exclude<GitStatus, 'ignored'>, (glyphColor: string) => string>> = {
  added: (glyphColor) => (
    `<path d="M5 3.1V6.9M3.1 5H6.9" stroke="${glyphColor}" stroke-width="1.3" stroke-linecap="round"/>`
  ),
  modified: () => '',
  conflict: (glyphColor) => (
    `<path d="M5 2.8V5.4" stroke="${glyphColor}" stroke-width="1.3" stroke-linecap="round"/>` +
    `<circle cx="5" cy="7.1" r="0.75" fill="${glyphColor}"/>`
  ),
};

/** A theme colour made safe to put in an SVG attribute. */
function svgColorOf(color: string): string {
  return color.replace(/["<>&]/g, '');
}

/** The colour of an entry's name for its state; the plain text colour when it has none. */
export function nameColorOf(theme: PanelTheme, gitStatus: GitStatus | null): string {
  switch (gitStatus) {
    case 'conflict':
      return theme.colors.statusDanger;
    case 'modified':
      return theme.colors.statusWarning;
    case 'added':
      return theme.colors.statusSuccess;
    case 'ignored':
      return theme.colors.foregroundMuted;
    default:
      return theme.colors.foreground;
  }
}

/**
 * The SVG of a state's mark: a disc in the state's colour inside a ring of the panel's background,
 * which keeps it apart from the icon under it, with the state's glyph cut out of the disc.
 */
function markSvgOf(theme: PanelTheme, gitStatus: Exclude<GitStatus, 'ignored'>): string {
  const backgroundColor = svgColorOf(theme.colors.surface0);
  const stateColor = svgColorOf(nameColorOf(theme, gitStatus));
  const discRadius = (gitStatus === 'modified' ? 3.2 : 4);
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">' +
    `<circle cx="5" cy="5" r="5" fill="${backgroundColor}"/>` +
    `<circle cx="5" cy="5" r="${discRadius}" fill="${stateColor}"/>` +
    MARK_GLYPHS[gitStatus](backgroundColor) +
    '</svg>'
  );
}

/**
 * An entry's icon, with its Git state's mark over the bottom right corner when it has one. The
 * mark's size and overhang are the person's choices in Plugin Settings > Folders.
 */
export function EntryIcon({ theme, name, size, gitStatus, settings }: {
  // The colours to draw with.
  theme: PanelTheme;

  // The Lucide icon, such as `File` or `FolderOpen`.
  name: string;

  // The icon's size.
  size: number;

  // The entry's Git state.
  gitStatus: GitStatus | null;

  // The mark's size and how far it reaches past the icon's corner.
  settings: Readonly<FoldersSettings>;
}): ReactElement {
  return (
    <View style={{ width: size, height: size }}>
      <Icon name={name} size={size} color={theme.colors.foregroundMuted} />
      {(
        gitStatus !== null && gitStatus !== 'ignored' ?
        (
          <View
            pointerEvents='none'
            style={{ position: 'absolute', right: -settings.markOverhang, bottom: -settings.markOverhang }}
          >
            <Icon
              icon={{ svg: markSvgOf(theme, gitStatus) }}
              size={settings.markSize}
              color={nameColorOf(theme, gitStatus)}
            />
          </View>
        ) :
        null
      )}
    </View>
  );
}
