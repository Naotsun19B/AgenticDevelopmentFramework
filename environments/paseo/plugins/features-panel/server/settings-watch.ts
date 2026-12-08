// Sends the person's choices for the Features and Q&A panels, from config/features-panel.json in
// the framework's user data area, to the panels: when a panel subscribes, and again whenever Plugin
// Settings or a hand edit changes the file. A file that cannot be read sends the defaults, as the
// panels would act without the file.

import type { PluginServerContext } from '@getpaseo/plugin/server';

import { featuresPanelSettingsWatch } from '../shared/contracts';
import {
  DEFAULT_FEATURES_PANEL_SETTINGS,
  type FeaturesPanelSettings,
} from '../shared/vendored-modules/features-panel-settings/settings';
import {
  readFeaturesPanelSettings,
  watchFeaturesPanelSettings,
} from './vendored-modules/features-panel-settings/store';

/** The settings as the file holds them, or the defaults when it cannot be read. */
function currentSettings(): FeaturesPanelSettings {
  try {
    return readFeaturesPanelSettings();
  } catch (error: unknown) {
    console.error('[features-panel] reading the settings failed:', error);
    return { ...DEFAULT_FEATURES_PANEL_SETTINGS };
  }
}

/** Serves the settings to the panels and follows the file. Answers the cleanup that stops following it. */
export function startSettingsService(server: PluginServerContext): () => void {
  // The push functions of the panels watching the settings.
  const pushes = new Set<(event: FeaturesPanelSettings) => Promise<void>>();

  const stopFileWatch = watchFeaturesPanelSettings(() => {
    const settings = currentSettings();
    for (const push of pushes) {
      void push(settings);
    }
  });

  // Not async: Paseo closes a subscription once its handler's promise settles.
  server.handle(featuresPanelSettingsWatch, (_input, { push, signal }) => {
    pushes.add(push);
    signal.addEventListener('abort', () => pushes.delete(push), { once: true });
    void push(currentSettings());
  });

  return () => {
    stopFileWatch();
    pushes.clear();
  };
}
