// The Features panel of Plugin Settings: where a document chosen in the features-panel plugin's
// Features and Q&A panels opens, Paseo's file tab (the source view at the item's line) or the
// plugin's document tab (the document rendered). The daemon side saves the choice into the
// framework's user data area (config/features-panel.json), which the features-panel plugin follows
// and sends to its panels.

import { useRpc, useTranslation } from '@getpaseo/plugin/client';
import { Loading, SettingsSection, SettingsSelect } from '@getpaseo/plugin/client/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { Text, View } from 'react-native';

import {
  type FeaturesPanelSettingsAnswer,
  featuresPanelSettingsRead,
  featuresPanelSettingsSave,
} from '../../shared/settings-contracts';
import type { DocumentOpening } from '../../shared/vendored-modules/features-panel-settings/settings';
import type { PanelProps } from '../panel-props';
import { messages } from './translations';

/** The query the settings are cached under. */
const SETTINGS_QUERY_KEY = ['plugin-settings', 'features-panel'] as const;

/** The text size of the notes. */
const NOTE_FONT_SIZE = 12;

/** The message of a failed call. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** The panel: where a chosen document opens. */
export function FeaturesSettingsPanel({ theme }: PanelProps): ReactElement {
  const { t } = useTranslation(messages);
  const readSettings = useRpc(featuresPanelSettingsRead);
  const saveSettings = useRpc(featuresPanelSettingsSave);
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

  const save = (documentOpening: DocumentOpening): void => {
    setIsSaving(true);
    setSaveFailure(null);
    saveSettings({ ...answer.settings, documentOpening }).then(
      (saved: FeaturesPanelSettingsAnswer) => {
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

  const options: { label: string; value: DocumentOpening }[] = [
    { label: t('settings.openInFileTab'), value: 'file-tab' },
    { label: t('settings.openInDocumentTab'), value: 'document-tab' },
  ];
  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title={t('settings.documentSectionTitle')}>
        <SettingsSelect<DocumentOpening>
          label={t('settings.documentOpeningLabel')}
          hint={t('settings.documentOpeningHint')}
          error={(saveFailure === null ? null : t('settings.saveFailed', { error: saveFailure }))}
          value={answer.settings.documentOpening}
          options={options}
          disabled={isSaving}
          onValueChange={save}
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
