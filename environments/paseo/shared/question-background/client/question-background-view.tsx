// The question background view: one AskUserQuestion call with what Claude said
// just before it, the person's last instruction, the `.ai-work` entries it names
// (each unfolding to its text), the on-demand AI explanation and the follow-up
// questions to the model the question-assist setting names. The question plugin
// shows it from a composer pill while the question waits; the Features panel
// shows it for any logged question. The deploy script copies this folder into
// each plugin that uses it (client/vendored-modules/question-background/), so
// edit it here; each such plugin also vendors the question-assist pack's core
// beside it (client/vendored-modules/question-assist/).

import { type PluginHostProps, useRpc, useTranslation } from '@getpaseo/plugin/client';
import { Loading, Markdown, ScrollView, TextInput } from '@getpaseo/plugin/client/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, Text, View, type TextStyle, type ViewStyle } from 'react-native';

import {
  backgroundAsk,
  backgroundExplain,
  backgroundRead,
  MAX_FOLLOW_UP_QUESTION_LENGTH,
  type BackgroundReference,
  type QuestionBackground,
} from '../../../shared/vendored-modules/question-background/contracts';
import { modelLabel } from '../question-assist/model-setting';
import { messages } from './translations';

/** The host theme's palette; every color the view draws comes from here. */
type ThemeColors = PluginHostProps['theme']['colors'];

/** How often a question not yet in the log is looked up again: the Mod writes it as the dialog opens. */
const MISSING_RETRY_MS = 2000;

/** References at most this many unfold by default; more start folded so the view stays short. */
const OPEN_REFERENCE_LIMIT = 2;

/** The message of each question status. */
const STATUS_KEYS = {
  open: 'status.open',
  answered: 'status.answered',
  cancelled: 'status.cancelled',
  stale: 'status.stale',
} as const satisfies Readonly<Record<QuestionBackground['status'], string>>;

/** Every style the view uses, built once per theme and width. */
interface ViewStyles {
  // The column holding the sections.
  root: ViewStyle;

  // One titled block.
  section: ViewStyle;

  // A section title.
  heading: TextStyle;

  // Ordinary text.
  text: TextStyle;

  // Secondary text such as dates and notes.
  muted: TextStyle;

  // An answer the person gave.
  answer: TextStyle;

  // An error message.
  error: TextStyle;

  // A bordered block such as one reference or one follow-up.
  card: ViewStyle;

  // A pressable action drawn as a button.
  button: ViewStyle;

  // The label of a button.
  buttonLabel: TextStyle;

  // The follow-up question field.
  input: TextStyle;

  // Items on one line that wrap when they run out of room.
  inline: ViewStyle;
}

/** The view's styles for one palette and width. */
function createViewStyles(colors: ThemeColors, isCompact: boolean): ViewStyles {
  return {
    root: { gap: (isCompact ? 14 : 16), padding: (isCompact ? 12 : 16) },
    section: { gap: 6 },
    heading: { color: colors.foreground, fontSize: 13, fontWeight: '600' },
    text: { color: colors.foreground, fontSize: 13, lineHeight: 19 },
    muted: { color: colors.foregroundMuted, fontSize: 12 },
    answer: { color: colors.accent, fontSize: 13 },
    error: { color: colors.statusDanger, fontSize: 12 },
    card: {
      gap: 6,
      padding: 10,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface1,
    },
    button: {
      alignSelf: 'flex-start',
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 6,
      backgroundColor: colors.accent,
    },
    buttonLabel: { color: colors.accentForeground, fontSize: 13, fontWeight: '600' },
    input: {
      color: colors.foreground,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 6,
      paddingHorizontal: 10,
      paddingVertical: 8,
      minHeight: 40,
      backgroundColor: colors.surface0,
    },
    inline: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  };
}

/** "11/30 19:05" in the device's time zone. */
function formatAskedTime(epochMs: number): string {
  const date = new Date(epochMs);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Props of {@link Section}. */
interface SectionProps {
  // The section title.
  title: string;

  // The view's styles.
  styles: ViewStyles;

  // The section body.
  children: ReactNode;
}

/** One titled block of the view. */
function Section({ title, styles, children }: SectionProps): ReactElement {
  return (
    <View style={styles.section}>
      <Text style={styles.heading}>{title}</Text>
      {children}
    </View>
  );
}

/** Props of {@link ActionButton}. */
interface ActionButtonProps {
  // The button label.
  label: string;

  // Runs the action.
  onPress(): void;

  // True while the action runs; the button then shows it and ignores presses.
  isBusy: boolean;

  // The view's styles.
  styles: ViewStyles;
}

/** A small filled button. */
function ActionButton({ label, onPress, isBusy, styles }: ActionButtonProps): ReactElement {
  return (
    <Pressable
      accessibilityRole='button'
      accessibilityLabel={label}
      accessibilityState={{ busy: isBusy, disabled: isBusy }}
      disabled={isBusy}
      onPress={onPress}
      style={[styles.button, (isBusy ? { opacity: 0.6 } : null)]}
    >
      <Text style={styles.buttonLabel}>{(isBusy ? `${label}…` : label)}</Text>
    </Pressable>
  );
}

/** Props of {@link ReferenceCard}. */
interface ReferenceCardProps {
  // The entry to show.
  reference: BackgroundReference;

  // Whether the entry starts unfolded.
  isOpenByDefault: boolean;

  // The view's styles.
  styles: ViewStyles;
}

/** One referenced entry; its title unfolds the entry's own text in place. */
function ReferenceCard({ reference, isOpenByDefault, styles }: ReferenceCardProps): ReactElement {
  const { t } = useTranslation(messages);
  const [isOpen, setIsOpen] = useState(isOpenByDefault);
  const hasExcerpt = reference.excerpt !== '';
  return (
    <View style={styles.card}>
      <Pressable
        accessibilityRole='button'
        accessibilityLabel={`${reference.id} ${reference.title}`}
        accessibilityState={{ expanded: isOpen, disabled: !hasExcerpt }}
        disabled={!hasExcerpt}
        onPress={() => setIsOpen((value) => !value)}
      >
        <Text style={styles.text}>
          {(hasExcerpt ? `${(isOpen ? '▾' : '▸')} ` : '')}
          <Text style={{ fontWeight: '600' }}>{reference.id}</Text>
          {` ${reference.title}`}
        </Text>
      </Pressable>
      {(isOpen && hasExcerpt ? <Markdown>{reference.excerpt}</Markdown> : null)}
      {(isOpen && reference.isExcerptTruncated ? <Text style={styles.muted}>{t('references.truncated')}</Text> : null)}
    </View>
  );
}

/** Props of {@link QuestionBackgroundView}. */
export interface QuestionBackgroundViewProps {
  /** The workspace directory whose question-assist log holds the call. */
  directory: string;

  /** The tool call ID; empty when not known. */
  recordId: string;

  /** The question texts, to find a waiting call whose ID is not known. */
  questionTexts: readonly string[];

  /** The host theme's palette. */
  colors: ThemeColors;

  /** True on phones and narrow windows. */
  isCompact: boolean;

  /** True to scroll inside the view; false when the host container already scrolls. */
  shouldScroll: boolean;
}

/** Shows one AskUserQuestion call with everything needed to answer it. */
export function QuestionBackgroundView({
  directory,
  recordId,
  questionTexts,
  colors,
  isCompact,
  shouldScroll,
}: QuestionBackgroundViewProps): ReactElement {
  const { t } = useTranslation(messages);
  const styles = useMemo(() => createViewStyles(colors, isCompact), [colors, isCompact]);
  const queryClient = useQueryClient();
  const read = useRpc(backgroundRead);
  const explain = useRpc(backgroundExplain);
  const ask = useRpc(backgroundAsk);
  const [draft, setDraft] = useState('');

  const selector = { directory, recordId, questionTexts: [...questionTexts] };
  const queryKey = ['question-background', directory, recordId, questionTexts.join('\n')];
  const result = useQuery({
    queryKey,
    queryFn: () => read(selector),
    refetchInterval: (query) => (query.state.data?.background === null ? MISSING_RETRY_MS : false),
  });

  // Both small-model calls store their result on the log line, so a re-read shows it.
  const explainMutation = useMutation({
    mutationFn: () => explain(selector),
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
  });
  const askMutation = useMutation({
    mutationFn: (question: string) => ask({ ...selector, question }),
    onSuccess: () => {
      setDraft('');
      return queryClient.invalidateQueries({ queryKey });
    },
  });

  const sendDraft = (): void => {
    const question = draft.trim();
    if (question !== '' && !askMutation.isPending) {
      askMutation.mutate(question);
    }
  };

  let body: ReactNode;
  if (result.isPending) {
    body = <Loading />;
  } else if (result.isError) {
    body = <Text style={styles.error}>{t('load.failed', { error: String(result.error) })}</Text>;
  } else if (result.data.background === null) {
    body = <Text style={styles.muted}>{t('load.missing')}</Text>;
  } else {
    const background = result.data.background;
    // The model a new explanation or question goes to; each stored reply names its own.
    const configuredLabel = modelLabel(result.data.model);
    const summaryValues = {
      status: t(STATUS_KEYS[background.status]),
      kind: (background.kind === 'approval' ? t('kind.approval') : t('kind.decision')),
      askedAt: formatAskedTime(background.askedMs),
    };
    body = (
      <>
        <Text style={styles.muted}>
          {(
            background.feature ?
            t('summary.lineWithFeature', { ...summaryValues, feature: background.feature }) :
            t('summary.line', summaryValues)
          )}
        </Text>

        <Section title={t('question.heading')} styles={styles}>
          {background.questions.map((question, questionIndex) => (
            <View key={`${questionIndex}`} style={styles.card}>
              <Text style={styles.text}>
                {(question.header ? <Text style={{ fontWeight: '600' }}>{`[${question.header}] `}</Text> : null)}
                {(
                  question.multiSelect ?
                  t('question.multipleChoice', { question: question.question }) :
                  question.question
                )}
              </Text>
              {question.options.map((option, optionIndex) => (
                <Text key={`${optionIndex}`} style={styles.text}>
                  {`${optionIndex + 1}. `}
                  <Text style={{ fontWeight: '600' }}>{option.label}</Text>
                  {(option.description ? `: ${option.description}` : '')}
                </Text>
              ))}
              {(question.answer !== undefined ? <Text style={styles.answer}>{`→ ${question.answer}`}</Text> : null)}
            </View>
          ))}
          {(background.freeform !== undefined ? <Text style={styles.answer}>{`→ ${background.freeform}`}</Text> : null)}
        </Section>

        <Section title={t('lead.heading')} styles={styles}>
          {(background.lead !== '' ?
            <Markdown>{background.lead}</Markdown> :
            <Text style={styles.muted}>{t('lead.notRecorded')}</Text>
          )}
        </Section>

        {(background.lastPrompt !== '' ?
          (
            <Section title={t('lastPrompt.heading')} styles={styles}>
              <Text selectable style={styles.text}>{background.lastPrompt}</Text>
            </Section>
          ) :
          null
        )}

        {(background.references.length > 0 ?
          (
            <Section title={t('references.heading')} styles={styles}>
              {background.references.map((reference) => (
                <ReferenceCard
                  key={`${reference.kind}|${reference.id}`}
                  reference={reference}
                  isOpenByDefault={background.references.length <= OPEN_REFERENCE_LIMIT}
                  styles={styles}
                />
              ))}
            </Section>
          ) :
          null
        )}

        <Section title={t('explanation.heading')} styles={styles}>
          {(background.explanation !== '' ?
            <Markdown>{background.explanation}</Markdown> :
            (
              <ActionButton
                label={t('explanation.askButton', { model: configuredLabel })}
                isBusy={explainMutation.isPending}
                onPress={() => explainMutation.mutate()}
                styles={styles}
              />
            )
          )}
          {(explainMutation.isError ? <Text style={styles.error}>{String(explainMutation.error)}</Text> : null)}
        </Section>

        <Section title={t('followUp.heading', { model: configuredLabel })} styles={styles}>
          {background.followUps.map((followUp, followUpIndex) => (
            <View key={`${followUpIndex}`} style={styles.card}>
              <Text style={styles.heading}>{t('followUp.question', { question: followUp.question })}</Text>
              <Markdown>{followUp.reply}</Markdown>
              {(followUp.model !== undefined ?
                <Text style={styles.muted}>{t('followUp.answeredBy', { model: modelLabel(followUp.model) })}</Text> :
                null
              )}
            </View>
          ))}
          <TextInput
            value={draft}
            onChangeText={setDraft}
            onSubmitEditing={sendDraft}
            placeholder={t('followUp.placeholder', { model: configuredLabel })}
            maxLength={MAX_FOLLOW_UP_QUESTION_LENGTH}
            multiline={isCompact}
            editable={!askMutation.isPending}
            style={styles.input}
          />
          <View style={styles.inline}>
            <ActionButton
              label={t('followUp.send')}
              isBusy={askMutation.isPending}
              onPress={sendDraft}
              styles={styles}
            />
            <Text style={styles.muted}>{t('followUp.keptNote')}</Text>
          </View>
          {(askMutation.isError ? <Text style={styles.error}>{String(askMutation.error)}</Text> : null)}
        </Section>
      </>
    );
  }

  const content = <View style={styles.root}>{body}</View>;
  return (shouldScroll ? <ScrollView>{content}</ScrollView> : content);
}
