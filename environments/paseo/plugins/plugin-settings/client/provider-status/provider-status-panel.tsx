// The Provider Status panel of Plugin Settings: which windows the provider status
// row in the sidebar shows. The daemon side saves the choice into the
// framework's user data area (config/provider-status.json), and the
// provider-status plugin redraws its row when the file changes.

import { usePaseo, useRpc, useTranslation } from '@getpaseo/plugin/client';
import { Loading, SettingsSection, SettingsSwitch } from '@getpaseo/plugin/client/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { Text, View } from 'react-native';

import {
  type ProviderStatusSettingsAnswer,
  providerStatusSettingsRead,
  providerStatusSettingsSave,
} from '../../shared/settings-contracts';
import { activeInstallations } from '../../shared/vendored-modules/provider-aliases/providers';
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
  const paseo = usePaseo();
  const providers = useQuery({
    queryKey: [...SETTINGS_QUERY_KEY, 'providers'],
    queryFn: async () => {
      const snapshot = await paseo.providers.snapshot();
      return activeInstallations(snapshot.entries);
    },
  });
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
          value={answer.settings.showClaudeFableWeekly}
          disabled={isSaving}
          onValueChange={(value) => update({ showClaudeFableWeekly: value })}
        />
        <SettingsSwitch
          label={t('settings.showCopilotInline')}
          hint={t('settings.showCopilotInlineHint')}
          value={answer.settings.showCopilotInline === true}
          disabled={isSaving}
          onValueChange={(value) => update({ showCopilotInline: value })}
        />
      </SettingsSection>
      {saveFailure !== null && (
        <Text style={{ color: theme.colors.statusDanger }}>
          {t('settings.saveFailed', { reason: saveFailure })}
        </Text>
      )}
      {providers.isLoading && <Loading />}
      {providers.error !== null && (
        <Text style={{ color: theme.colors.statusDanger }}>
          {t('settings.providersFailed', { reason: messageOf(providers.error) })}
        </Text>
      )}
      {providers.data?.map(({ provider, label }) => {
        const updates = answer.settings.updates ?? {};
        const choice = updates[provider] ?? { shouldNotify: false, shouldAutoUpdate: false };
        const saveChoice = (changes: Partial<typeof choice>): void => {
          update({ updates: { ...updates, [provider]: { ...choice, ...changes } } });
        };

        return (
          <SettingsSection key={provider} title={label ?? provider}>
            <SettingsSwitch
              label={t('settings.notify')}
              hint={t('settings.notifyHint')}
              value={choice.shouldNotify}
              disabled={isSaving}
              onValueChange={(shouldNotify) => saveChoice({ shouldNotify })}
            />
            <SettingsSwitch
              label={t('settings.autoUpdate')}
              hint={t('settings.autoUpdateHint')}
              value={choice.shouldAutoUpdate}
              disabled={isSaving}
              onValueChange={(shouldAutoUpdate) => saveChoice({ shouldAutoUpdate })}
            />
          </SettingsSection>
        );
      })}
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }} selectable={true}>
        {t('settings.savedTo', { file: answer.file })}
      </Text>
    </View>
  );
}
