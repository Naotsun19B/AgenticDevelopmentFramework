// Sends the person's choices for the Folders panel, from config/folders.json in the framework's
// user data area, to the panels: when a panel subscribes, and again whenever Plugin Settings or a
// hand edit changes the file. A file that cannot be read sends the defaults, as the panel would
// draw without the file.

import type { PluginServerContext } from '@getpaseo/plugin/server';

import { foldersSettingsWatch } from '../shared/contracts';
import { DEFAULT_FOLDERS_SETTINGS, type FoldersSettings } from '../shared/vendored-modules/folders-settings/settings';
import { readFoldersSettings, watchFoldersSettings } from './vendored-modules/folders-settings/store';

/** The settings as the file holds them, or the defaults when it cannot be read. */
function currentSettings(): FoldersSettings {
  try {
    return readFoldersSettings();
  } catch (error: unknown) {
    console.error('[multi-root] reading the Folders settings failed:', error);
    return { ...DEFAULT_FOLDERS_SETTINGS };
  }
}

/** Serves the settings to the panels and follows the file. Answers the cleanup that stops following it. */
export function startSettingsService(server: PluginServerContext): () => void {
  // The push functions of the panels watching the settings.
  const pushes = new Set<(event: FoldersSettings) => Promise<void>>();

  const stopFileWatch = watchFoldersSettings(() => {
    const settings = currentSettings();
    for (const push of pushes) {
      void push(settings);
    }
  });

  // Not async: Paseo closes a subscription once its handler's promise settles.
  server.handle(foldersSettingsWatch, (_input, { push, signal }) => {
    pushes.add(push);
    signal.addEventListener('abort', () => pushes.delete(push), { once: true });
    void push(currentSettings());
  });

  return () => {
    stopFileWatch();
    pushes.clear();
  };
}
