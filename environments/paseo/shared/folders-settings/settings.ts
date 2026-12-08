// The person's choices for the Folders panel of the multi-root plugin, shared by the plugin, whose
// daemon reads them and sends them to its panels, and Plugin Settings, which edits them. They live
// in `config/folders.json` in the framework's user data area; `store.ts` reads and writes that file
// on the daemon. This module only holds the limits and checks the document's shape, so the app can
// use it too.

/** The limits and default of one whole-pixel setting. */
export interface PixelRange {
  /** The smallest value allowed. */
  readonly min: number;

  /** The largest value allowed. */
  readonly max: number;

  /** The value until the person picks another. */
  readonly defaultValue: number;
}

/** The size of the Git state mark over an entry's icon, in pixels; the icon itself is 14. */
export const MARK_SIZE_RANGE: PixelRange = { min: 6, max: 14, defaultValue: 9 };

/** How far the mark reaches past the icon's bottom right corner, in pixels. */
export const MARK_OVERHANG_RANGE: PixelRange = { min: 0, max: 6, defaultValue: 3 };

/** The choices made in Plugin Settings > Folders. */
export interface FoldersSettings {
  /** The size of the Git state mark, in whole pixels. */
  markSize: number;

  /** How far the mark reaches past the icon's corner, in whole pixels. */
  markOverhang: number;
}

/** The settings of a person who has chosen nothing. */
export const DEFAULT_FOLDERS_SETTINGS: Readonly<FoldersSettings> = {
  markSize: MARK_SIZE_RANGE.defaultValue,
  markOverhang: MARK_OVERHANG_RANGE.defaultValue,
};

/** Why `value` cannot be a setting of `range`, named `label` in the message, or null when it can. */
function pixelProblem(value: unknown, range: PixelRange, label: string): string | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return `The ${label} must be a whole number of pixels.`;
  }

  if (value < range.min || value > range.max) {
    return `The ${label} must be between ${range.min} and ${range.max} pixels.`;
  }

  return null;
}

/** Why `value` cannot be the mark's size, or null when it can. */
export function markSizeProblem(value: unknown): string | null {
  return pixelProblem(value, MARK_SIZE_RANGE, 'mark size');
}

/** Why `value` cannot be the mark's overhang, or null when it can. */
export function markOverhangProblem(value: unknown): string | null {
  return pixelProblem(value, MARK_OVERHANG_RANGE, 'mark overhang');
}

/** Why `settings` cannot be saved, or null when they can. */
export function foldersSettingsProblem(settings: Readonly<FoldersSettings>): string | null {
  return markSizeProblem(settings.markSize) ?? markOverhangProblem(settings.markOverhang);
}

/**
 * The settings a stored document holds. A missing or invalid value takes its default, so one bad
 * key does not fail the whole file.
 */
export function foldersSettingsOf(document: unknown): FoldersSettings {
  const isObject = (typeof document === 'object' && document !== null && !Array.isArray(document));
  const values = (isObject ? document as Record<string, unknown> : {});
  return {
    markSize: (
      markSizeProblem(values.markSize) === null ?
      values.markSize as number :
      DEFAULT_FOLDERS_SETTINGS.markSize
    ),
    markOverhang: (
      markOverhangProblem(values.markOverhang) === null ?
      values.markOverhang as number :
      DEFAULT_FOLDERS_SETTINGS.markOverhang
    ),
  };
}
