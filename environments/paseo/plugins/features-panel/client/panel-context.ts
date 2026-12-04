import { createContext, useContext } from 'react';

import type { PanelStyles, ThemeColors } from './panel-styles';

/** What every view of the panel reaches for: styles, folding, the reader, the clipboard and new chats. */
export interface PanelServices {
  /** The workspace directory the panel shows. */
  directory: string;

  /** Styles built from the host theme. */
  styles: PanelStyles;

  /** The host theme's colors, for tones the styles do not cover. */
  colors: ThemeColors;

  /** True on phones and narrow windows. */
  isCompact: boolean;

  /** True when the item under `key` is unfolded. */
  isExpanded(key: string): boolean;

  /** Folds or unfolds the item under `key`. */
  toggleExpanded(key: string): void;

  /**
   * Shows a document under .ai-work in the workspace's document tab. `line` is the
   * zero-based line of the item it was opened from, which the tab's link to the file tab goes to.
   */
  openDocument(file: string, line?: number): void;

  /** Copies a slash command and confirms it with a toast. */
  copyCommand(command: string): void;

  /**
   * Opens a new chat in the workspace with a slash command waiting in its composer, unsent.
   * Absent in panels that show no next-step buttons; a button there copies the command instead.
   */
  startChat?(command: string): void;

  /** Shows the Q&A log in the Q&A panel, narrowed to one feature or to every feature when null. */
  showQa(feature: string | null): void;
}

/** Carries the panel's services to its views. */
export const PanelServicesContext = createContext<PanelServices | null>(null);

/** The panel's services; only valid inside the panel. */
export function usePanelServices(): PanelServices {
  const services = useContext(PanelServicesContext);
  if (services === null) {
    throw new Error('usePanelServices is used outside the Features or Q&A panel.');
  }
  return services;
}
