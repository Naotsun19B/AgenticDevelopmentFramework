// The pill's label and its popover: what the auto-resume Mod is doing for the
// agent, for a host that cannot show the Mod's toasts, and a button that drops a
// pending resume.

import type { PluginHostProps } from '@getpaseo/plugin/client';
import { type ReactElement, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import type { ResumeAgentStatus } from '../shared/contracts';

/** The theme colours the popover draws with. */
type ThemeColors = PluginHostProps['theme']['colors'];

/** A local clock time, such as 14:05. */
function clockOf(isoTime: string | null): string {
  const time = new Date(isoTime ?? '');
  return (
    Number.isNaN(time.getTime()) ?
    '' :
    time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  );
}

/** The pill's short label, such as "Auto-resume 14:05 (1/3)". */
export function pillLabelOf(status: ResumeAgentStatus): string {
  return (
    status.phase === 'waiting' ?
    `Auto-resume ${clockOf(status.dueAt)} (${status.attempt}/${status.maxConsecutive})` :
    'Auto-resume stopped'
  );
}

/** The popover: what happened, what comes next, and the cancel button while waiting. */
export function StatusView({ status, colors, onCancel }: {
  status: ResumeAgentStatus;
  colors: ThemeColors;
  onCancel: () => Promise<string | null>;
}): ReactElement {
  // What the cancel press came to: undefined until pressed, then an error or a done message.
  const [cancelResult, setCancelResult] = useState<string | undefined>(undefined);

  // Set while the cancel request is in flight, so a second press does nothing.
  const [isCancelling, setIsCancelling] = useState(false);

  const isWaiting = (status.phase === 'waiting');
  const heading = (isWaiting ? 'Interrupted by an API error; resuming automatically' : 'Auto-resume stopped');
  const detail = (
    isWaiting ?
    `A resume prompt is sent automatically at ${clockOf(status.dueAt)} ` +
    `(attempt ${status.attempt} of ${status.maxConsecutive} in a row). Sending anything before then cancels it.` :
    `The limit of ${status.maxConsecutive} attempts in a row, or the hourly limit, was reached, ` +
    'so the agent is not resumed automatically. Send a message to continue.'
  );

  const cancel = async (): Promise<void> => {
    if (isCancelling) {
      return;
    }

    setIsCancelling(true);
    try {
      const reason = await onCancel();
      setCancelResult((reason === null ? 'Cancelled' : `Could not cancel: ${reason}`));
    } catch (error: unknown) {
      setCancelResult(`Could not cancel: ${String(error)}`);
    } finally {
      setIsCancelling(false);
    }
  };

  return (
    <View style={{ gap: 12 }}>
      <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: '600' }}>{heading}</Text>
      <Text style={{ color: colors.foreground, fontSize: 13 }}>{detail}</Text>
      <Text selectable style={{ color: colors.foregroundMuted, fontFamily: 'monospace', fontSize: 11 }}>
        {`error: ${status.label} · updated ${clockOf(status.updatedAt)}`}
      </Text>
      {(isWaiting && cancelResult === undefined ?
        (
          <Pressable
            accessibilityRole='button'
            accessibilityLabel='Cancel auto-resume'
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
            <Text style={{ color: colors.foreground, fontSize: 13 }}>Cancel auto-resume</Text>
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
