// The plugin's tab under Settings > Plugins. The choices are saved by the daemon
// side into the framework's user data area, and the row redraws from the
// snapshot the daemon sends back.

import { type PluginSurfaceProps, useTranslation } from '@getpaseo/plugin/client';
import { ScrollView, SettingsSection, SettingsSwitch } from '@getpaseo/plugin/client/ui';
import { type ReactElement, useState } from 'react';
import { View } from 'react-native';

import type { ProviderStatusSettings } from '../shared/contracts';
import { messages } from './translations';

/** What saving a change answers: the settings as saved, and why the save failed, if it did. */
export interface SaveOutcome {
  /** The settings in effect after the attempt. */
  settings: ProviderStatusSettings;

  /** Why the save failed; null when it succeeded. */
  reason: string | null;
}

/**
 * Makes the settings tab, reading the current settings through `useSettings`
 * and saving a change through `save`.
 */
export function settingsScreenOf(
  useSettings: () => ProviderStatusSettings,
  save: (settings: ProviderStatusSettings) => Promise<SaveOutcome>,
): (props: PluginSurfaceProps) => ReactElement {
  return function ProviderStatusSettingsScreen({ theme, layout }: PluginSurfaceProps): ReactElement {
    const { t } = useTranslation(messages);
    const settings = useSettings();
    const [isSaving, setIsSaving] = useState(false);

    // Why the last save failed, worded at drawing so it follows the app's language; null when it succeeded.
    const [saveFailure, setSaveFailure] = useState<string | null>(null);

    const update = (changes: Partial<ProviderStatusSettings>): void => {
      setIsSaving(true);
      void save({ ...settings, ...changes }).then((outcome) => {
        setIsSaving(false);
        setSaveFailure(outcome.reason);
      });
    };

    return (
      <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
        <View style={{ padding: (layout.compact ? 16 : 24), gap: 16 }}>
          <SettingsSection title={t('settings.sidebarRowSection')}>
            <SettingsSwitch
              label={t('settings.showFableWeekly')}
              hint={t('settings.showFableWeeklyHint')}
              error={(saveFailure === null ? null : t('settings.saveFailed', { reason: saveFailure }))}
              value={settings.showClaudeFableWeekly}
              disabled={isSaving}
              onValueChange={(value) => update({ showClaudeFableWeekly: value })}
            />
          </SettingsSection>
        </View>
      </ScrollView>
    );
  };
}
