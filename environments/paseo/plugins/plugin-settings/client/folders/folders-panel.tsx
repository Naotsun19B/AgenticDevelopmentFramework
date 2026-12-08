// The Folders panel of Plugin Settings: the size of the Git state mark over each entry's icon in
// the multi-root plugin's Folders panel, and how far it reaches past the icon's corner. The daemon
// side saves the choices into the framework's user data area (config/folders.json), which the
// multi-root plugin follows and sends to its panels.

import { useRpc, useTranslation } from '@getpaseo/plugin/client';
import { Loading, SettingsSection, SettingsSelect } from '@getpaseo/plugin/client/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { Text, View } from 'react-native';

import {
  type FoldersSettingsAnswer,
  foldersSettingsRead,
  foldersSettingsSave,
} from '../../shared/settings-contracts';
import {
  type FoldersSettings,
  MARK_OVERHANG_RANGE,
  MARK_SIZE_RANGE,
  type PixelRange,
} from '../../shared/vendored-modules/folders-settings/settings';
import type { PanelProps } from '../panel-props';
import { type Translate, messages } from './translations';

/** The query the settings are cached under. */
const SETTINGS_QUERY_KEY = ['plugin-settings', 'folders'] as const;

/** The text size of the notes. */
const NOTE_FONT_SIZE = 12;

/** The message of a failed call. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** A select's options: every whole pixel of `range`, the default marked. */
function pixelOptionsOf(range: PixelRange, t: Translate): { label: string; value: string }[] {
  const options: { label: string; value: string }[] = [];
  for (let pixels = range.min; pixels <= range.max; pixels += 1) {
    const label = (
      pixels === range.defaultValue ?
      t('settings.pixelsDefault', { pixels }) :
      t('settings.pixels', { pixels })
    );
    options.push({ label, value: String(pixels) });
  }

  return options;
}

/** The panel: the Git state mark's size and overhang. */
export function FoldersPanel({ theme }: PanelProps): ReactElement {
  const { t } = useTranslation(messages);
  const readSettings = useRpc(foldersSettingsRead);
  const saveSettings = useRpc(foldersSettingsSave);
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

  const save = (changes: Partial<FoldersSettings>): void => {
    setIsSaving(true);
    setSaveFailure(null);
    saveSettings({ ...answer.settings, ...changes }).then(
      (saved: FoldersSettingsAnswer) => {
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

  const saveError = (saveFailure === null ? null : t('settings.saveFailed', { error: saveFailure }));
  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title={t('settings.markSectionTitle')}>
        <SettingsSelect<string>
          label={t('settings.markSizeLabel')}
          hint={t('settings.markSizeHint')}
          error={saveError}
          value={String(answer.settings.markSize)}
          options={pixelOptionsOf(MARK_SIZE_RANGE, t)}
          disabled={isSaving}
          onValueChange={(value) => save({ markSize: Number(value) })}
        />
        <SettingsSelect<string>
          label={t('settings.markOverhangLabel')}
          hint={t('settings.markOverhangHint')}
          value={String(answer.settings.markOverhang)}
          options={pixelOptionsOf(MARK_OVERHANG_RANGE, t)}
          disabled={isSaving}
          onValueChange={(value) => save({ markOverhang: Number(value) })}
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
