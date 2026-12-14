// The choices a person makes for the provider status row, shared by the
// provider-status plugin, which draws the row, and Plugin Settings, which edits them.

/** Independent opt-ins for a Paseo provider ID. */
export interface UpdatePreferences {
  /** Send a notification for a new release. */
  shouldNotify: boolean;

  /** Ask Paseo to install an available update. */
  shouldAutoUpdate: boolean;
}

/** The choices made in Plugin Settings > Provider Status. */
export interface ProviderStatusSettings {
  /** Whether Claude's Fable weekly window joins the row's summary. */
  showClaudeFableWeekly: boolean;

  /** Include the monthly Inline quota alongside Copilot Credits. */
  showCopilotInline?: boolean;

  /** Absent for older settings. */
  updates?: Record<string, UpdatePreferences>;
}

/** The settings used when the user has made no choice. */
export const DEFAULT_SETTINGS: ProviderStatusSettings = { showClaudeFableWeekly: false, showCopilotInline: false };
