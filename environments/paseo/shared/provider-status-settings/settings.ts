// The choices a person makes for the provider status row, shared by the
// provider-status plugin, which draws the row, and Plugin Settings, which edits them.

/** The choices made in Plugin Settings > Provider Status. */
export interface ProviderStatusSettings {
  /** Whether Claude's Fable weekly window joins the row's summary. */
  showClaudeFableWeekly: boolean;
}

/** The settings used when the user has made no choice. */
export const DEFAULT_SETTINGS: ProviderStatusSettings = { showClaudeFableWeekly: false };
