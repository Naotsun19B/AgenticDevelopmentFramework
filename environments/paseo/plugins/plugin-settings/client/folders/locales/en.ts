// The panel's UI text in English, the language every other one falls back to.

/** Every UI message of the panel, in English. */
export const EN_MESSAGES = {
  settings: {
    markSectionTitle: 'Git state mark',
    markSizeLabel: 'Mark size',
    markSizeHint: 'The size of the mark over the bottom right of a file or folder icon. The icon itself is 14 px.',
    markOverhangLabel: 'Mark overhang',
    markOverhangHint: 'How far the mark reaches past the icon\'s bottom right corner. 0 keeps it inside the icon.',
    pixels: '{{pixels}} px',
    pixelsDefault: '{{pixels}} px (default)',
    readFailed: 'Could not read the settings: {{error}}',
    saveFailed: 'Could not save the settings: {{error}}',
    savedTo: 'Saved to {{file}}. The multi-root plugin follows the file, so a change applies to open Folders panels within seconds.',
  },
} as const;
