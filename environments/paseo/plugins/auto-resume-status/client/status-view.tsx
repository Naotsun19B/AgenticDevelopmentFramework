// The pill's label and its popover: what the resume is doing for the agent,
// and a button that drops a pending resume.

import { type PluginClientContext, type PluginHostProps, useTranslation } from '@getpaseo/plugin/client';
import { type ReactElement, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import type { ResumeAgentStatus } from '../shared/contracts';
import { messages } from './translations';

/** The theme colours the popover draws with. */
type ThemeColors = PluginHostProps['theme']['colors'];

/** A local clock time, such as 14:05, in the given language. */
function clockOf(isoTime: string | null, locale: string): string {
  const time = new Date(isoTime ?? '');
  return (
    Number.isNaN(time.getTime()) ?
    '' :
    time.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  );
}

/**
 * The pill's short label, such as "Auto-resume 14:05 (1/3)". The clock is written
 * in `locale`, the app's language when the label is made.
 */
export function pillLabelOf(status: ResumeAgentStatus, i18n: PluginClientContext['i18n']): string {
  const { locale } = i18n;
  return (
    status.phase === 'waiting' ?
    i18n.t(
      messages,
      'resumePill.waitingLabel',
      { clock: clockOf(status.dueAt, locale), attempt: status.attempt, maxConsecutive: status.maxConsecutive },
    ) :
    i18n.t(messages, 'resumePill.stoppedLabel')
  );
}

/** The popover: what happened, what comes next, and the cancel button while waiting. */
export function StatusView({ status, colors, onCancel }: {
  status: ResumeAgentStatus;
  colors: ThemeColors;
  onCancel: () => Promise<string | null>;
}): ReactElement {
  const { t, locale } = useTranslation(messages);

  // What the cancel press came to: undefined until pressed, then an error or a done message.
  const [cancelResult, setCancelResult] = useState<string | undefined>(undefined);

  // Set while the cancel request is in flight, so a second press does nothing.
  const [isCancelling, setIsCancelling] = useState(false);

  const isWaiting = (status.phase === 'waiting');
  const heading = (isWaiting ? t('resumeStatus.waitingHeading') : t('resumeStatus.stoppedHeading'));
  const detail = (
    isWaiting ?
    t(
      'resumeStatus.waitingDetail',
      { clock: clockOf(status.dueAt, locale), attempt: status.attempt, maxConsecutive: status.maxConsecutive },
    ) :
    t('resumeStatus.stoppedDetail', { count: status.maxConsecutive })
  );

  const cancel = async (): Promise<void> => {
    if (isCancelling) {
      return;
    }

    setIsCancelling(true);
    try {
      const reason = await onCancel();
      setCancelResult((reason === null ? t('resumeStatus.cancelled') : t('common.couldNotCancel', { reason })));
    } catch (error: unknown) {
      setCancelResult(t('common.couldNotCancel', { reason: String(error) }));
    } finally {
      setIsCancelling(false);
    }
  };

  return (
    <View style={{ gap: 12 }}>
      <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: '600' }}>{heading}</Text>
      <Text style={{ color: colors.foreground, fontSize: 13 }}>{detail}</Text>
      <Text selectable style={{ color: colors.foregroundMuted, fontFamily: 'monospace', fontSize: 11 }}>
        {t('resumeStatus.errorLine', { label: status.label, clock: clockOf(status.updatedAt, locale) })}
      </Text>
      {(isWaiting && cancelResult === undefined ?
        (
          <Pressable
            accessibilityRole='button'
            accessibilityLabel={t('resumeStatus.cancelButton')}
            disabled={isCancelling}
            onPress={() => void cancel()}
            style={{
              alignSelf: 'flex-start',
              paddingHorizontal: 12,
              paddingVertical: 6,
              borderRadius: 6,
              borderWidth: 1,
              borderColor: colors.border,
              opacity: (isCancelling ? 0.5 : 1),
            }}
          >
            <Text style={{ color: colors.foreground, fontSize: 13 }}>{t('resumeStatus.cancelButton')}</Text>
          </Pressable>
        ) :
        null
      )}
      {(cancelResult !== undefined ?
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{cancelResult}</Text> :
        null
      )}
    </View>
  );
}
