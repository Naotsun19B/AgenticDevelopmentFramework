// The panel's UI text in English, the language every other one falls back to.

/** Every UI message of the panel, in English. */
export const EN_MESSAGES = {
  settings: {
    documentSectionTitle: 'Documents',
    documentOpeningLabel: 'Open documents in',
    documentOpeningHint: 'Where a document chosen in the Features or Q&A panel opens. The file tab jumps to the item\'s line in the source view; a document without a line opens in its preview. The document tab shows the document rendered from its top.',
    openInFileTab: 'File tab (source at the line)',
    openInDocumentTab: 'Document tab (rendered)',
    readFailed: 'Could not read the settings: {{error}}',
    saveFailed: 'Could not save the settings: {{error}}',
    savedTo: 'Saved to {{file}}. The features-panel plugin follows the file, so a change applies within seconds.',
  },
} as const;
