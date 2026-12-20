import { type PluginHostProps, useTranslation } from '@getpaseo/plugin/client';
import { copyText, Icon, useToast } from '@getpaseo/plugin/client/ui';
import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import { messages } from './translations';

/** The first batch has a toolbar. Alternatives share a box with controls beside each command. */
export function CommandBlock({ theme, batches, isPrimary, isSending, onRun }: {
  theme: PluginHostProps['theme'];
  batches: string[][];
  isPrimary: boolean;
  isSending: boolean;
  onRun: (lines: string[]) => Promise<void>;
}): ReactElement {
  const { t } = useTranslation(messages);
  const toast = useToast();
  const { colors } = theme;
  const fontSize = theme.fontSize?.code ?? 13;

  const copy = async (text: string): Promise<void> => {
    try {
      await copyText(text);
      toast.show(t('copied'), { variant: 'success' });
    } catch (error: unknown) {
      toast.error(t('copyFailed') + ' ' + String(error));
    }
  };

  return (
    <View style={{ backgroundColor: colors.surface2, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6 }}>
      {batches.map((lines, index) => {
        const text = lines.join('\n');
        const controls = (
          <View style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 0, gap: 4 }}>
            <Pressable
              accessibilityRole='button'
              accessibilityLabel={t('run') + ' ' + text}
              disabled={isSending}
              onPress={() => void onRun(lines)}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                minWidth: 32,
                minHeight: 32,
                gap: 5,
                paddingHorizontal: 8,
                borderRadius: 6,
                backgroundColor: (isPrimary ? colors.accent : 'transparent'),
                opacity: (isSending || pressed ? 0.5 : 1),
              })}
            >
              <Icon name='Play' size={15} color={(isPrimary ? colors.accentForeground : colors.accent)} />
              {isPrimary && <Text style={{ color: colors.accentForeground, fontWeight: '600' }}>{t('run')}</Text>}
            </Pressable>
            <Pressable
              accessibilityRole='button'
              accessibilityLabel={t('copy') + ' ' + text}
              onPress={() => void copy(text)}
              style={({ pressed }) => ({ padding: 8, opacity: (pressed ? 0.5 : 1) })}
            >
              <Icon name='Copy' size={16} color={colors.foregroundMuted} />
            </Pressable>
          </View>
        );

        // Keep long paths selectable and wrapping independently of the fixed-width controls.
        return (
          <View
            key={index}
            style={{
              flexDirection: (isPrimary ? 'column' : 'row'),
              alignItems: (isPrimary ? 'stretch' : 'center'),
              gap: 6,
              paddingVertical: 4,
              borderTopWidth: (index === 0 ? 0 : 1),
              borderColor: colors.border,
            }}
          >
            {isPrimary && <View style={{ alignSelf: 'flex-end' }}>{controls}</View>}
            <Text
              selectable
              style={{
                color: colors.foreground,
                fontFamily: 'monospace',
                fontSize,
                lineHeight: Math.round(fontSize * 1.45),
                minWidth: 0,
                ...(!isPrimary && { flex: 1 }),
              }}
            >
              {text}
            </Text>
            {!isPrimary && controls}
          </View>
        );
      })}
    </View>
  );
}
