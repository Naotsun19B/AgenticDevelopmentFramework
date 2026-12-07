// What the settings screen hands to the panel of the chosen category. The
// screen owns the scrolling, the padding and the category's heading, so a panel
// draws only its own content.

import type { PluginHostProps } from '@getpaseo/plugin/client';

/** The props of one category's panel. */
export type PanelProps = Pick<PluginHostProps, 'theme' | 'layout'>;

/** The colours of the app's theme. */
export type ThemeColors = PluginHostProps['theme']['colors'];
