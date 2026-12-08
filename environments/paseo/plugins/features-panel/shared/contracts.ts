import { defineRpc, defineSubscription } from '@getpaseo/plugin';
import { z } from 'zod';

import type { FeaturesSnapshot, QaRecord, QaSummary } from './feature-model';
import type { FeaturesPanelSettings } from './vendored-modules/features-panel-settings/settings';

/**
 * The person's choices for the panels, from config/features-panel.json, which Plugin Settings
 * edits: the current ones when a panel subscribes, then again on each change to the file.
 */
export const featuresPanelSettingsWatch = defineSubscription({
  name: 'features.settings-watch',
  input: z.object({}),
  event: z.custom<FeaturesPanelSettings>((value) => typeof value === 'object' && value !== null),
});

/**
 * Streams the workspace directory's Features snapshot: one event when the panel
 * subscribes, then one each time a document under .ai-work or the Q&A log changes.
 * The snapshot is the parser's own output, so it is passed through unchecked
 * instead of being restated as a schema that would drift from the parser.
 */
export const featuresWatch = defineSubscription({
  name: 'features.watch',
  input: z.object({ directory: z.string().min(1) }),
  event: z.custom<FeaturesSnapshot>((value) => typeof value === 'object' && value !== null),
});

/**
 * Streams the counts of the workspace directory's Q&A log for the Q&A panel: one
 * event when the panel subscribes, then one each time the log changes. Unlike
 * {@link featuresWatch} it needs no .ai-work folder.
 */
export const qaWatch = defineSubscription({
  name: 'features.qa-watch',
  input: z.object({ directory: z.string().min(1) }),
  event: z.custom<QaSummary>((value) => typeof value === 'object' && value !== null),
});

/**
 * Tells which of the given workspace directories hold an .ai-work folder and which
 * hold a Q&A log, so the header's Features and Q&A buttons are offered only where
 * their panel has something to show.
 */
export const aiWorkPresence = defineRpc({
  name: 'features.presence',
  input: z.object({ directories: z.array(z.string().min(1)) }),
  output: z.object({
    withAiWork: z.array(z.string()),
    withQaLog: z.array(z.string()),
  }),
});

/**
 * Reads one document under the workspace's .ai-work folder so the document tab can
 * show it rendered, with a link that opens the file itself in Paseo's file tab.
 */
export const documentRead = defineRpc({
  name: 'features.document',
  input: z.object({
    directory: z.string().min(1),
    file: z.string().min(1),
  }),
  output: z.object({
    title: z.string(),
    // The absolute path of the file shown, which can be the .md beside a requested .html.
    path: z.string(),
    text: z.string(),
    format: z.enum(['markdown', 'text']),
    isTruncated: z.boolean(),
  }),
});

/**
 * Searches the Q&A log. The log can hold thousands of questions, so the snapshot
 * carries only its counts and the view fetches the page it shows.
 */
export const qaSearch = defineRpc({
  name: 'features.qa',
  input: z.object({
    directory: z.string().min(1),
    feature: z.string().nullable(),
    query: z.string(),
    limit: z.number().int().min(1).max(1000),
  }),
  output: z.object({
    matched: z.number().int(),
    records: z.custom<readonly QaRecord[]>((value) => Array.isArray(value)),
  }),
});
