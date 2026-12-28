import { type PluginHostProps, useTranslation } from '@getpaseo/plugin/client';
import { copyText, Icon, useToast } from '@getpaseo/plugin/client/ui';
import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import { messages } from './translations';

/** Center one pair of controls beside each batch, including wrapped and multiline commands. */
export function CommandBlock({ theme, batches, isSending, onRun, shell }: {
  /** Display the terminal destination alongside shell commands. */
  shell?: string;
  theme: PluginHostProps['theme'];
  batches: string[][];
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
      {shell && <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{shell}</Text>}
      {batches.map((lines, index) => {
        const text = lines.join('\n');
        const controls = (
          <View style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 0, gap: 4 }}>
            <Pressable
              accessibilityRole='button'
              accessibilityLabel={[t('run'), shell, text].filter(Boolean).join(' ')}
              disabled={isSending}
              onPress={() => void onRun(lines)}
              style={({ pressed }) => ({
                alignItems: 'center',
                justifyContent: 'center',
                minWidth: 32,
                minHeight: 32,
                opacity: (isSending || pressed ? 0.5 : 1),
              })}
            >
              <Icon name='Play' size={15} color={colors.accent} />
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
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              paddingVertical: 4,
              borderTopWidth: (index === 0 ? 0 : 1),
              borderColor: colors.border,
            }}
          >
            <Text
              selectable
              style={{
                color: colors.foreground,
                fontFamily: 'monospace',
                fontSize,
                lineHeight: Math.round(fontSize * 1.45),
                minWidth: 0,
                flex: 1,
              }}
            >
              {text}
            </Text>
            {controls}
          </View>
        );
      })}
    </View>
  );
}
