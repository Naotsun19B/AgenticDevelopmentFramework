// Chooses which Behavior document the Paseo panel opens. The shared .ai-work parser prefers the
// generated Behavior.html, which suits the VS Code panel: it opens the HTML in a real browser,
// where the page's script loads Mermaid and draws the diagrams. Paseo's file tab previews HTML in
// a frame without scripts, so the same page shows each diagram as its source text. Paseo's
// Markdown preview draws Mermaid fences itself, so Paseo opens the Behavior.md instead.

import { existsSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';

import type { BehaviorSection } from '../shared/feature-model';

/**
 * The Behavior document Paseo should open: the Behavior.md beside a generated Behavior.html when
 * one exists, and otherwise the document the parser found.
 */
export function behaviorForPaseo(behavior: BehaviorSection): BehaviorSection {
  if (!behavior.present || behavior.file === undefined || behavior.isHtml !== true) {
    return behavior;
  }

  const extension = extname(behavior.file);
  const markdownFile = join(dirname(behavior.file), `${basename(behavior.file, extension)}.md`);
  return (existsSync(markdownFile) ? { present: true, file: markdownFile, isHtml: false } : behavior);
}
