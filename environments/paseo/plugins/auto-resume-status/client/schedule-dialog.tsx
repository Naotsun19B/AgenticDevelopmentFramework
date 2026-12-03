// The schedule dialog: when to send the composer's text (in 30 min, 1 h or 3 h,
// at a clock time, or at the usage limit's reset) and what to do if the agent is
// mid-turn then. Scheduling empties the composer; a refusal keeps it and shows why.

import { type PluginClientContext, type PluginHostProps, useAgent, useTranslation } from '@getpaseo/plugin/client';
import { Icon, Modal, TextInput, useToast } from '@getpaseo/plugin/client/ui';
import { type ReactElement, type ReactNode, useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { type ScheduledPostWhenBusy, scheduledPostCreate, usageResetLookup } from '../shared/contracts';
import { dueLabelOf, localUtcOffsetMinutes } from './schedule-time';
import { type Translate, messages } from './translations';

/** The theme colours the dialog draws with. */
type ThemeColors = PluginHostProps['theme']['colors'];

/** A choice of time: one of the fixed delays, a clock time typed in, or the limit reset. */
type TimeChoice = 'in30m' | 'in1h' | 'in3h' | 'at' | 'reset';

/** A fixed delay the dialog offers. */
interface DelayChoice {
  // The time choice it stands for.
  choice: TimeChoice;

  // The `when` it sends.
  when: string;

  // The message of its label.
  labelKey: 'scheduleDialog.in30m' | 'scheduleDialog.in1h' | 'scheduleDialog.in3h';
}

/** A way to meet a busy agent that the dialog offers. */
interface BusyChoice {
  // What the post does if the agent is mid-turn.
  whenBusy: ScheduledPostWhenBusy;

  // The message of its label.
  labelKey: 'scheduleDialog.waitForTurn' | 'scheduleDialog.interrupt';

  // The message that says what it means, shown beside the label.
  hintKey: 'scheduleDialog.waitForTurnHint' | 'scheduleDialog.interruptHint';
}

/** What is known of the agent's limit reset. */
interface ResetLookup {
  // Still being read, read, or could not be read.
  status: 'loading' | 'ready' | 'failed';

  // The reset once read; null when no window is used up, and until it is read.
  resetsAt: string | null;
}

/** Props of {@link ChoiceRow}. */
interface ChoiceRowProps {
  // The choice's label.
  label: string;

  // A note shown after the label and any extra content, if any.
  note?: string;

  // Whether the choice is the selected one.
  isSelected: boolean;

  // Whether the choice cannot be selected now.
  isDisabled?: boolean;

  // The theme colours to draw with.
  colors: ThemeColors;

  // Selects the choice.
  onPress(): void;

  // Extra content after the label, such as an input.
  children?: ReactNode;
}

/** Props of {@link FooterButton}. */
interface FooterButtonProps {
  // The button's label.
  label: string;

  // Whether it is the dialog's main action, drawn filled.
  isPrimary: boolean;

  // Whether it cannot be pressed now.
  isDisabled: boolean;

  // The theme colours to draw with.
  colors: ThemeColors;

  // Runs the button's action.
  onPress(): void;
}

/** The fixed delays, in the order shown. */
const DELAY_CHOICES: readonly DelayChoice[] = [
  { choice: 'in30m', when: '30m', labelKey: 'scheduleDialog.in30m' },
  { choice: 'in1h', when: '1h', labelKey: 'scheduleDialog.in1h' },
  { choice: 'in3h', when: '3h', labelKey: 'scheduleDialog.in3h' },
] as const;

/** The ways to meet a busy agent, the default first. */
const BUSY_CHOICES: readonly BusyChoice[] = [
  { whenBusy: 'queue', labelKey: 'scheduleDialog.waitForTurn', hintKey: 'scheduleDialog.waitForTurnHint' },
  { whenBusy: 'interrupt', labelKey: 'scheduleDialog.interrupt', hintKey: 'scheduleDialog.interruptHint' },
] as const;

/** The lookup before the reset has been read. */
const RESET_LOADING: ResetLookup = { status: 'loading', resetsAt: null };

/** Props of {@link ScheduleDialog}. */
export interface ScheduleDialogProps {
  /** The plugin client, for the RPCs and the agent's composer. */
  client: PluginClientContext;

  /** The agent the post goes to. */
  agentId: string;

  /** The theme colours of the composer item that draws the dialog. */
  colors: ThemeColors;

  /** Closes the dialog. */
  onClose(): void;
}

/** The `when` a choice sends, or null when the typed clock time is still empty. */
function whenOf(choice: TimeChoice, clockText: string): string | null {
  if (choice === 'reset') {
    return 'reset';
  }

  if (choice === 'at') {
    const typed = clockText.trim();
    return (typed === '' ? null : typed);
  }

  return DELAY_CHOICES.find((delay) => delay.choice === choice)?.when ?? null;
}

/** The note beside "At limit reset": the reset time, or why it cannot be chosen. */
function resetNoteOf(lookup: ResetLookup, t: Translate, locale: string): string {
  if (lookup.status === 'loading') {
    return t('scheduleDialog.resetChecking');
  }

  if (lookup.status === 'failed') {
    return t('scheduleDialog.resetUnreadable');
  }

  return (
    lookup.resetsAt === null ?
    t('scheduleDialog.resetNotReached') :
    t('scheduleDialog.resetsAt', { time: dueLabelOf(lookup.resetsAt, locale) })
  );
}

/** One selectable row with a radio mark. */
function ChoiceRow({ label, note, isSelected, isDisabled, colors, onPress, children }: ChoiceRowProps): ReactElement {
  const { t } = useTranslation(messages);
  return (
    <Pressable
      accessibilityRole='radio'
      accessibilityState={{ selected: isSelected, disabled: isDisabled === true }}
      accessibilityLabel={(note === undefined ? label : t('scheduleDialog.choiceWithNote', { label, note }))}
      disabled={isDisabled === true}
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingVertical: 6,
        opacity: (isDisabled === true ? 0.5 : 1),
      }}
    >
      <Icon name={(isSelected ? 'CircleDot' : 'Circle')} size={16} color={colors.foreground} />
      <Text style={{ color: colors.foreground, fontSize: 14 }}>{label}</Text>
      {children}
      {(note !== undefined ? <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{note}</Text> : null)}
    </Pressable>
  );
}

/** A button of the dialog's footer. */
function FooterButton({ label, isPrimary, isDisabled, colors, onPress }: FooterButtonProps): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      disabled={isDisabled}
      onPress={onPress}
      style={{
        paddingHorizontal: 14,
        paddingVertical: 7,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: (isPrimary ? colors.accent : colors.border),
        backgroundColor: (isPrimary ? colors.accent : 'transparent'),
        opacity: (isDisabled ? 0.5 : 1),
      }}
    >
      <Text style={{ color: (isPrimary ? colors.accentForeground : colors.foreground), fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
}

/**
 * The dialog that schedules the agent's composer text. It reads the text when
 * Schedule is pressed, so an edit made while it was open is what gets sent.
 */
export function ScheduleDialog({ client, agentId, colors, onClose }: ScheduleDialogProps): ReactElement {
  const toast = useToast();
  const { t, locale } = useTranslation(messages);
  const agentTitle = useAgent(agentId, (agent) => agent.title ?? agent.provider);

  // The chosen time, and the clock time typed for the "At" choice.
  const [choice, setChoice] = useState<TimeChoice>('in30m');
  const [clockText, setClockText] = useState('');

  // What the post does if the agent is mid-turn.
  const [whenBusy, setWhenBusy] = useState<ScheduledPostWhenBusy>('queue');

  // The agent's limit reset, read when the dialog opens.
  const [resetLookup, setResetLookup] = useState<ResetLookup>(RESET_LOADING);

  // Set while the schedule request is in flight, so a second press does nothing.
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Why the last press did not schedule, shown above the buttons.
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let isCurrent = true;
    setResetLookup(RESET_LOADING);
    client.rpc(usageResetLookup, { agentId }).then((result) => {
      if (isCurrent) {
        setResetLookup({ status: 'ready', resetsAt: result.resetsAt });
      }
    }).catch((error: unknown) => {
      console.error('[auto-resume-status] could not look up the limit reset:', error);
      if (isCurrent) {
        setResetLookup({ status: 'failed', resetsAt: null });
      }
    });
    return () => {
      isCurrent = false;
    };
  }, [client, agentId]);

  const isResetAvailable = (resetLookup.status === 'ready' && resetLookup.resetsAt !== null);
  const when = whenOf(choice, clockText);
  const canSchedule = (!isSubmitting && when !== null && (choice !== 'reset' || isResetAvailable));

  const schedule = async (): Promise<void> => {
    if (!canSchedule || when === null) {
      return;
    }

    const composer = client.composers({ agentId })[0];
    const text = (composer?.prompt ?? '').trim();
    if (text === '') {
      setFailure(t('scheduleDialog.emptyMessage'));
      return;
    }

    setIsSubmitting(true);
    setFailure(null);
    try {
      const result = await client.rpc(scheduledPostCreate, {
        agentId,
        text,
        when,
        whenBusy,
        utcOffsetMinutes: localUtcOffsetMinutes(),
      });
      if (!result.isScheduled) {
        setFailure(t('common.couldNotSchedule', { reason: result.reason ?? t('common.unknownReason') }));
        return;
      }

      composer?.setPrompt('');
      toast.show(t('scheduleDialog.scheduledFor', { time: dueLabelOf(result.dueAt, locale) }), { variant: 'success' });
      onClose();
    } catch (error: unknown) {
      setFailure(t('common.couldNotSchedule', { reason: (error instanceof Error ? error.message : String(error)) }));
    } finally {
      setIsSubmitting(false);
    }
  };

  const sectionTitleStyle = { color: colors.foregroundMuted, fontSize: 12, fontWeight: '600' as const };
  return (
    <Modal
      title={t('scheduleDialog.title')}
      open
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          onClose();
        }
      }}
    >
      <Modal.Content>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {(
            agentTitle === null ?
            t('scheduleDialog.introUnnamedAgent') :
            t('scheduleDialog.intro', { agent: agentTitle })
          )}
        </Text>
        <View>
          <Text style={sectionTitleStyle}>{t('scheduleDialog.whenHeading')}</Text>
          {DELAY_CHOICES.map((delay) => (
            <ChoiceRow
              key={delay.choice}
              label={t(delay.labelKey)}
              isSelected={choice === delay.choice}
              colors={colors}
              onPress={() => setChoice(delay.choice)}
            />
          ))}
          <ChoiceRow
            label={t('scheduleDialog.at')}
            isSelected={choice === 'at'}
            colors={colors}
            onPress={() => setChoice('at')}
          >
            <TextInput
              value={clockText}
              onChangeText={(typed) => {
                setClockText(typed);
                setChoice('at');
              }}
              onFocus={() => setChoice('at')}
              placeholder={t('scheduleDialog.clockPlaceholder')}
              placeholderTextColor={colors.foregroundMuted}
              autoCapitalize='none'
              autoCorrect={false}
              maxLength={5}
              accessibilityLabel={t('scheduleDialog.clockAccessibilityLabel')}
              style={{
                width: 72,
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors.border,
                color: colors.foreground,
                fontSize: 14,
              }}
            />
          </ChoiceRow>
          <ChoiceRow
            label={t('scheduleDialog.atReset')}
            note={resetNoteOf(resetLookup, t, locale)}
            isSelected={choice === 'reset'}
            isDisabled={!isResetAvailable}
            colors={colors}
            onPress={() => setChoice('reset')}
          />
        </View>
        <View>
          <Text style={sectionTitleStyle}>{t('scheduleDialog.busyHeading')}</Text>
          {BUSY_CHOICES.map((busy) => (
            <ChoiceRow
              key={busy.whenBusy}
              label={t(busy.labelKey)}
              note={t(busy.hintKey)}
              isSelected={whenBusy === busy.whenBusy}
              colors={colors}
              onPress={() => setWhenBusy(busy.whenBusy)}
            />
          ))}
        </View>
        {(failure !== null ? <Text style={{ color: colors.statusDanger, fontSize: 13 }}>{failure}</Text> : null)}
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
          <FooterButton
            label={t('scheduleDialog.cancel')}
            isPrimary={false}
            isDisabled={false}
            colors={colors}
            onPress={onClose}
          />
          <FooterButton
            label={(isSubmitting ? t('scheduleDialog.scheduling') : t('scheduleDialog.schedule'))}
            isPrimary
            isDisabled={!canSchedule}
            colors={colors}
            onPress={() => void schedule()}
          />
        </View>
      </Modal.Content>
    </Modal>
  );
}
