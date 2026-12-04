// The plugin's tab under Settings > Plugins: how long the clear pill waits for its
// second press. The value is kept on the host, so every app connected to it waits
// the same time, and the daemon sends it to the pills with the offers.

import { type PluginSurfaceProps, useSettings, useTranslation } from '@getpaseo/plugin/client';
import { Loading, ScrollView, SettingsSection, SettingsSelect } from '@getpaseo/plugin/client/ui';
import type { ReactElement } from 'react';
import { Text, View } from 'react-native';

import { MAX_CLEAR_CONFIRM_SECONDS, MIN_CLEAR_CONFIRM_SECONDS, clearPillSettings } from '../shared/contracts';
import { type Translate, messages } from './translations';

/** Every wait the select offers, in whole seconds, as the select's string values. */
const CONFIRM_SECOND_CHOICES = Array.from(
  { length: MAX_CLEAR_CONFIRM_SECONDS - MIN_CLEAR_CONFIRM_SECONDS + 1 },
  (_, index) => String(MIN_CLEAR_CONFIRM_SECONDS + index),
);

/** The select's options in the app's language. */
function confirmSecondOptionsOf(t: Translate): readonly { label: string; value: string }[] {
  return CONFIRM_SECOND_CHOICES.map((seconds) => ({ label: t('settings.seconds', { seconds }), value: seconds }));
}

/** The settings tab, which reads and saves the clear pill's settings on the host. */
export function CommandButtonsSettingsScreen({ theme, layout }: PluginSurfaceProps): ReactElement {
  const { t } = useTranslation(messages);
  const settings = useSettings(clearPillSettings);

  const errorText = { color: theme.colors.statusDanger, fontSize: 13 };
  let body: ReactElement;
  if (settings.status === 'loading') {
    body = <Loading />;
  } else if (settings.status === 'error') {
    body = <Text style={errorText}>{t('settings.readFailed', { error: settings.error })}</Text>;
  } else {
    const revision = settings.revision;
    const confirmSeconds = (settings.status === 'ready' ? settings.values.confirmSeconds : null);
    body = (
      <SettingsSection title={t('settings.clearSectionTitle')}>
        <SettingsSelect<string>
          label={t('settings.confirmSecondsLabel')}
          hint={t('settings.confirmSecondsHint')}
          error={(
            settings.status === 'invalid' ?
            t('settings.readFailed', { error: settings.error }) :
            (settings.saveError === null ? null : t('settings.saveFailed'))
          )}
          value={(confirmSeconds === null ? '' : String(confirmSeconds))}
          options={confirmSecondOptionsOf(t)}
          disabled={settings.saving}
          onValueChange={(value) => {
            void settings.save({ confirmSeconds: Number(value) }, revision);
          }}
        />
      </SettingsSection>
    );
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View style={{ padding: (layout.compact ? 16 : 24), gap: 16 }}>{body}</View>
    </ScrollView>
  );
}
