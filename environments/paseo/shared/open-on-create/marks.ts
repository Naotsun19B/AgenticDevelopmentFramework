// Marks that ask a panel to open itself in the Explorer of a workspace the framework created.
// Paseo gives a plugin no way to open another plugin's panel, to set the Explorer's default tabs,
// or to tell when a workspace is opened. So the plugin that creates the workspace puts a mark in
// the workspace's metadata, and the plugin that owns each panel opens it when it sees its mark.
//
// Each panel has its own key: the daemon patches metadata key by key, so two plugins clearing
// their marks at the same time do not overwrite each other, as they would with one shared list.

/**
 * The panels a new workspace opens, in the order they open. Paseo brings the tab opened last to
 * the front, so the last panel here is the one shown: Folders, which stands in for Files.
 */
export const OPEN_ON_CREATE_PANELS = ['qa-history', 'folders'] as const;

/** One panel a new workspace opens. */
export type OpenOnCreatePanel = typeof OPEN_ON_CREATE_PANELS[number];

/**
 * How long a mark asks for its panel. A mark older than this is cleared without opening, so a
 * plugin enabled long after the workspace was created does not move the app to it.
 */
export const MARK_LIFETIME_MS = 10 * 60 * 1000;

/** What every mark key starts with. */
const MARK_KEY_PREFIX = 'adf.open-on-create.';

/** The metadata key of one panel's mark. */
export function markKeyOf(panel: OpenOnCreatePanel): string {
  return `${MARK_KEY_PREFIX}${panel}`;
}

/** The metadata patch that marks every panel, stamped with the time it was made. */
export function openOnCreatePatch(markedAtMs: number): Record<string, { markedAtMs: number }> {
  return Object.fromEntries(OPEN_ON_CREATE_PANELS.map((panel) => [markKeyOf(panel), { markedAtMs }]));
}

/** The panels a workspace's metadata marks, with when each was marked; malformed marks are left out. */
export function markedPanelsOf(metadata: unknown): Map<OpenOnCreatePanel, number> {
  const marked = new Map<OpenOnCreatePanel, number>();
  if (metadata === null || typeof metadata !== 'object') {
    return marked;
  }

  const record = metadata as Record<string, unknown>;
  for (const panel of OPEN_ON_CREATE_PANELS) {
    const mark = record[markKeyOf(panel)];
    const markedAtMs = (
      mark !== null && typeof mark === 'object' ?
      (mark as { markedAtMs?: unknown }).markedAtMs :
      undefined
    );
    if (typeof markedAtMs === 'number') {
      marked.set(panel, markedAtMs);
    }
  }

  return marked;
}

/** Whether a mark made at the given time still asks for its panel. */
export function isMarkLive(markedAtMs: number, nowMs: number): boolean {
  return nowMs - markedAtMs <= MARK_LIFETIME_MS;
}

/** The panels that open before the given one. */
export function panelsOpenedBefore(panel: OpenOnCreatePanel): OpenOnCreatePanel[] {
  return OPEN_ON_CREATE_PANELS.slice(0, OPEN_ON_CREATE_PANELS.indexOf(panel));
}
