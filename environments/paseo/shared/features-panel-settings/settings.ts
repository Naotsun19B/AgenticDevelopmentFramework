// The person's choices for the features-panel plugin, shared by the plugin, whose daemon reads them
// and sends them to its panels, and Plugin Settings, which edits them. They live in
// `config/features-panel.json` in the framework's user data area; `store.ts` reads and writes that
// file on the daemon. This module only holds the choices and checks the document's shape, so the
// app can use it too.

/**
 * Where a document chosen in the Features or Q&A panel opens. `file-tab` is Paseo's own file tab:
 * an item with a line opens in the source view at that line, an item without one in the preview.
 * `document-tab` is the plugin's document tab, which shows the document rendered from its top.
 */
export const DOCUMENT_OPENINGS = ['file-tab', 'document-tab'] as const;

/** One of {@link DOCUMENT_OPENINGS}. */
export type DocumentOpening = typeof DOCUMENT_OPENINGS[number];

/** The choices made in Plugin Settings > Features. */
export interface FeaturesPanelSettings {
  /** Where a chosen document opens. */
  documentOpening: DocumentOpening;
}

/** The settings of a person who has chosen nothing. */
export const DEFAULT_FEATURES_PANEL_SETTINGS: Readonly<FeaturesPanelSettings> = {
  documentOpening: 'file-tab',
};

/** Whether `value` is one of the places a document can open. */
function isDocumentOpening(value: unknown): value is DocumentOpening {
  return (DOCUMENT_OPENINGS as readonly unknown[]).includes(value);
}

/** Why `settings` cannot be saved, or null when they can. */
export function featuresPanelSettingsProblem(settings: Readonly<FeaturesPanelSettings>): string | null {
  return (
    isDocumentOpening(settings.documentOpening) ?
    null :
    `Where a document opens must be one of ${DOCUMENT_OPENINGS.join(', ')}.`
  );
}

/** The settings a stored document holds. A missing or invalid value takes its default. */
export function featuresPanelSettingsOf(document: unknown): FeaturesPanelSettings {
  const isObject = (typeof document === 'object' && document !== null && !Array.isArray(document));
  const documentOpening = (isObject ? (document as Record<string, unknown>).documentOpening : undefined);
  return {
    documentOpening: (
      isDocumentOpening(documentOpening) ?
      documentOpening :
      DEFAULT_FEATURES_PANEL_SETTINGS.documentOpening
    ),
  };
}
