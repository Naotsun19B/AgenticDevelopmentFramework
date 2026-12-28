// The plugin's tab under Settings > Plugins: the output's height in lines.

import { type PluginSurfaceProps, useSettings, useTranslation } from '@getpaseo/plugin/client';
import { Loading, ScrollView, SettingsSection, SettingsSelect, SettingsSwitch } from '@getpaseo/plugin/client/ui';
import type { ReactElement } from 'react';
import { Text, View } from 'react-native';

import { DEFAULT_VISIBLE_LINES, VISIBLE_LINE_CHOICES, displaySettings } from '../shared/settings';
import { messages } from './translations';

export function CommandSettingsScreen({ theme, layout }: PluginSurfaceProps): ReactElement {
  const settings = useSettings(displaySettings);
  const { t } = useTranslation(messages);

  let body: ReactElement;
  if (settings.status === 'loading') {
    body = <Loading />;
  } else if (settings.status === 'error') {
    body = (
      <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>
        {t('settings.readFailed', { error: settings.error })}
      </Text>
    );
  } else {
    const revision = settings.revision;
    const values = (settings.status === 'ready' ? settings.values : {
      showRecommendations: true,
      showTerminalButtons: true,
      visibleLines: DEFAULT_VISIBLE_LINES,
    });
    const current = values.visibleLines;
    const choices: number[] = [...VISIBLE_LINE_CHOICES];
    if (!choices.includes(current)) {
      choices.push(current);
      choices.sort((left, right) => left - right);
    }
    body = (
      <SettingsSection title={t('settings.section')}>
        {(['showRecommendations', 'showTerminalButtons'] as const).map((name) => (
          <SettingsSwitch
            key={name}
            label={t(`settings.${name}`)}
            value={values[name]}
            disabled={settings.saving}
            onValueChange={(value) => void settings.save({ ...values, [name]: value }, revision)}
          />
        ))}
        <SettingsSelect<string>
          label={t('settings.visibleLines')}
          error={
            settings.status === 'invalid'
              ? t('settings.readFailed', { error: settings.error })
              : settings.saveError === null
                ? null
                : t('settings.saveFailed', { error: settings.saveError })
          }
          value={String(current)}
          options={choices.map((lines) => ({ label: t('settings.lines', { count: lines }), value: String(lines) }))}
          disabled={settings.saving}
          onValueChange={(value) => {
            void settings.save({ ...values, visibleLines: Number(value) }, revision);
          }}
        />
      </SettingsSection>
    );
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View style={{ padding: layout.compact ? 16 : 24, gap: 16 }}>{body}</View>
    </ScrollView>
  );
}
