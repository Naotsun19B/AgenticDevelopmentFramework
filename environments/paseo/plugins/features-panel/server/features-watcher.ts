import type { PluginSubscriptionContext } from '@getpaseo/plugin/server';

import type { FeaturesSnapshot, QaSummary } from '../shared/feature-model';
import { AI_WORK_PARSER } from './ai-work-parser';
import { watchFolders } from './folder-watcher';
import { QA_LOG_FOLDERS, readQaSummary, readSnapshot } from './snapshot-reader';

/** The folders whose changes the Features panel shows, relative to the workspace directory. */
const FEATURES_FOLDERS = [...AI_WORK_PARSER.WORKFLOW_ROOTS, ...QA_LOG_FOLDERS] as const;

/** The input of either subscription after validation. */
export interface WorkspaceWatchInput {
  /** The workspace directory to read. */
  directory: string;
}

/**
 * Serves one Features panel's subscription. The Q&A log is watched too, because
 * each feature card shows how many questions were asked about it.
 */
export function watchFeatures(
  input: WorkspaceWatchInput,
  context: PluginSubscriptionContext<FeaturesSnapshot>,
): void {
  watchFolders({
    directory: input.directory,
    folders: FEATURES_FOLDERS,
    read: readSnapshot,
    // generatedAt differs on every read, so it is left out of the comparison.
    comparable: (snapshot) => ({ ...snapshot, generatedAt: 0 }),
    label: 'features.watch',
  }, context);
}

/** Serves one Q&A panel's subscription: the log's counts, which need no .ai-work folder. */
export function watchQa(
  input: WorkspaceWatchInput,
  context: PluginSubscriptionContext<QaSummary>,
): void {
  watchFolders({
    directory: input.directory,
    folders: QA_LOG_FOLDERS,
    read: readQaSummary,
    label: 'features.qa-watch',
  }, context);
}
