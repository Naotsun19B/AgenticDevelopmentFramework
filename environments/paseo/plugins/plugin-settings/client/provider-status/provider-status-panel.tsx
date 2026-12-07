// The Provider Status panel of Plugin Settings: which windows the provider status
// row in the sidebar shows. The daemon side saves the choice into the
// framework's user data area (config/provider-status.json), and the
// provider-status plugin redraws its row when the file changes.

import { useRpc, useTranslation } from '@getpaseo/plugin/client';
import { Loading, SettingsSection, SettingsSwitch } from '@getpaseo/plugin/client/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { Text, View } from 'react-native';

import {
  type ProviderStatusSettingsAnswer,
  providerStatusSettingsRead,
  providerStatusSettingsSave,
} from '../../shared/settings-contracts';
import type { ProviderStatusSettings } from '../../shared/vendored-modules/provider-status-settings/settings';
import type { PanelProps } from '../panel-props';
import { messages } from './translations';

/** The query the settings are cached under. */
const SETTINGS_QUERY_KEY = ['plugin-settings', 'provider-status'] as const;

/** The message of a failed call. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** The panel: the switches of the provider status row. */
export function ProviderStatusPanel({ theme }: PanelProps): ReactElement {
  const { t } = useTranslation(messages);
  const readSettings = useRpc(providerStatusSettingsRead);
  const saveSettings = useRpc(providerStatusSettingsSave);
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({ queryKey: SETTINGS_QUERY_KEY, queryFn: () => readSettings({}) });
  const [isSaving, setIsSaving] = useState(false);

  // Why the last save failed, worded at drawing so it follows the app's language; null when it succeeded.
  const [saveFailure, setSaveFailure] = useState<string | null>(null);

  const answer = settingsQuery.data;
  if (answer === undefined) {
    return (
      settingsQuery.error === null ?
      <Loading /> :
      <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
        {t('settings.saveFailed', { reason: messageOf(settingsQuery.error) })}
      </Text>
    );
  }

  const update = (changes: Partial<ProviderStatusSettings>): void => {
    setIsSaving(true);
    saveSettings({ ...answer.settings, ...changes }).then(
      (saved: ProviderStatusSettingsAnswer) => {
        queryClient.setQueryData(SETTINGS_QUERY_KEY, saved);
        setSaveFailure(saved.reason);
        setIsSaving(false);
      },
      (error: unknown) => {
        setSaveFailure(messageOf(error));
        setIsSaving(false);
      },
    );
  };

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title={t('settings.sidebarRowSection')}>
        <SettingsSwitch
          label={t('settings.showFableWeekly')}
          hint={t('settings.showFableWeeklyHint')}
          error={(saveFailure === null ? null : t('settings.saveFailed', { reason: saveFailure }))}
          value={answer.settings.showClaudeFableWeekly}
          disabled={isSaving}
          onValueChange={(value) => update({ showClaudeFableWeekly: value })}
        />
      </SettingsSection>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }} selectable={true}>
        {t('settings.savedTo', { file: answer.file })}
      </Text>
    </View>
  );
}
