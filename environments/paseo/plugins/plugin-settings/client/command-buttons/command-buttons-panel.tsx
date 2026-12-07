// The Command Buttons panel of Plugin Settings: how long the clear pill waits for
// its second press. The daemon side saves the choice into the framework's user
// data area (config/command-buttons.json), which the command-buttons plugin
// follows and sends to its pills.

import { useRpc, useTranslation } from '@getpaseo/plugin/client';
import { Loading, SettingsSection, SettingsSelect } from '@getpaseo/plugin/client/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { Text, View } from 'react-native';

import {
  type CommandButtonsSettingsAnswer,
  commandButtonsSettingsRead,
  commandButtonsSettingsSave,
} from '../../shared/settings-contracts';
import {
  MAX_CLEAR_CONFIRM_SECONDS,
  MIN_CLEAR_CONFIRM_SECONDS,
} from '../../shared/vendored-modules/command-buttons-settings/settings';
import type { PanelProps } from '../panel-props';
import { type Translate, messages } from './translations';

/** The query the settings are cached under. */
const SETTINGS_QUERY_KEY = ['plugin-settings', 'command-buttons'] as const;

/** The text size of the notes. */
const NOTE_FONT_SIZE = 12;

/** The message of a failed call. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** The select's options: every whole second the wait may last. */
function confirmSecondOptionsOf(t: Translate): { label: string; value: string }[] {
  const options: { label: string; value: string }[] = [];
  for (let seconds = MIN_CLEAR_CONFIRM_SECONDS; seconds <= MAX_CLEAR_CONFIRM_SECONDS; seconds += 1) {
    options.push({ label: t('settings.seconds', { seconds }), value: String(seconds) });
  }

  return options;
}

/** The panel: the clear pill's wait for its second press. */
export function CommandButtonsPanel({ theme }: PanelProps): ReactElement {
  const { t } = useTranslation(messages);
  const readSettings = useRpc(commandButtonsSettingsRead);
  const saveSettings = useRpc(commandButtonsSettingsSave);
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({ queryKey: SETTINGS_QUERY_KEY, queryFn: () => readSettings({}) });
  const [isSaving, setIsSaving] = useState(false);

  // Why the last save failed; null when it succeeded.
  const [saveFailure, setSaveFailure] = useState<string | null>(null);

  const answer = settingsQuery.data;
  if (answer === undefined) {
    return (
      settingsQuery.error === null ?
      <Loading /> :
      <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
        {t('settings.readFailed', { error: messageOf(settingsQuery.error) })}
      </Text>
    );
  }

  const save = (confirmSeconds: number): void => {
    setIsSaving(true);
    setSaveFailure(null);
    saveSettings({ confirmSeconds }).then(
      (saved: CommandButtonsSettingsAnswer) => {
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
      <SettingsSection title={t('settings.clearSectionTitle')}>
        <SettingsSelect<string>
          label={t('settings.confirmSecondsLabel')}
          hint={t('settings.confirmSecondsHint')}
          error={(saveFailure === null ? null : t('settings.saveFailed', { error: saveFailure }))}
          value={String(answer.settings.confirmSeconds)}
          options={confirmSecondOptionsOf(t)}
          disabled={isSaving}
          onValueChange={(value) => save(Number(value))}
        />
      </SettingsSection>
      {(
        answer.reason === null || saveFailure !== null ?
        null :
        <Text style={{ color: theme.colors.statusWarning, fontSize: NOTE_FONT_SIZE }}>
          {t('settings.readFailed', { error: answer.reason })}
        </Text>
      )}
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: NOTE_FONT_SIZE }} selectable={true}>
        {t('settings.savedTo', { file: answer.file })}
      </Text>
    </View>
  );
}
