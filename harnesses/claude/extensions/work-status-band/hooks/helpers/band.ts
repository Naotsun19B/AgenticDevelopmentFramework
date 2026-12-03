// The band's one line, as coloured segments. Pure; the hook module turns the
// segments into Text elements.

import { buildText, type BuildView } from '../vendored-modules/unreal-toolbox/build-status';
import { formatReset, usageColor, type UsageReading } from './usage';

/** Separator between the band's sections. */
const SECTION_SEPARATOR = ' │ ';

/** Surfaces that draw the band; VS Code's Claude panel has no row above its prompt. */
export const BAND_SURFACES: readonly string[] = ['terminal', 'desktop'];

/** Returns whether any of the session's surfaces draws the band. */
export function hasBandSurface(surfaces: readonly string[]): boolean {
  return surfaces.some((surface) => BAND_SURFACES.includes(surface));
}

/** One run of text in the band. */
export interface BandSegment {
  /** The text itself. */
  text: string;

  /** A `#rrggbb` colour, or undefined for the default. */
  color?: string;

  /** True to draw it dim (stale readings, separators). */
  isDim?: boolean;
}

/** Colours of the build states that are not usage shares. */
const BUILD_COLORS = {
  succeeded: '#50c878',
  failed: '#ff5c5c',
  attention: '#ffb000',
} as const;

/** The segments of the build section. */
function buildSegments(view: BuildView): BandSegment[] {
  let color: string | undefined;
  if (view.phase === 'succeeded') {
    color = BUILD_COLORS.succeeded;
  } else if (view.phase === 'failed') {
    color = BUILD_COLORS.failed;
  } else if (view.phase === 'stalled' || view.phase === 'abandoned' || view.phase === 'interrupted') {
    color = BUILD_COLORS.attention;
  }

  return [{ text: buildText(view), color }];
}

/** The segments of one provider's usage. */
function usageSegments(reading: UsageReading): BandSegment[] {
  const segments: BandSegment[] = [];
  if (reading.prefix !== '') {
    segments.push({ text: `${reading.prefix} `, isDim: true });
  }

  reading.windows.forEach((window, index) => {
    if (index > 0) {
      segments.push({ text: '  ' });
    }

    const reset = formatReset(window);
    segments.push({ text: `${window.label} `, isDim: true });
    segments.push({
      text: `● ${Math.round(window.percent)}%`,
      color: (reading.isStale ? undefined : usageColor(window.percent)),
      isDim: reading.isStale,
    });
    if (reset !== '') {
      segments.push({ text: ` ${reset}`, isDim: true });
    }
  });

  if (reading.isStale) {
    segments.push({ text: ' (stale)', isDim: true });
  }

  return segments;
}

/**
 * Lays out the band: the build first while there is one to show, then each
 * usage reading. Empty when there is nothing to draw.
 */
export function bandSegments(
  build: BuildView | undefined,
  readings: readonly (UsageReading | undefined)[],
): BandSegment[] {
  const sections: BandSegment[][] = [];
  if (build !== undefined) {
    sections.push(buildSegments(build));
  }

  for (const reading of readings) {
    if (reading !== undefined && reading.windows.length > 0) {
      sections.push(usageSegments(reading));
    }
  }

  return sections.flatMap((section, index) => (
    index === 0 ?
    section :
    [{ text: SECTION_SEPARATOR, isDim: true }, ...section]
  ));
}

/** The band as plain text, for tests and the status command. */
export function bandText(segments: readonly BandSegment[]): string {
  return segments.map((segment) => segment.text).join('');
}
