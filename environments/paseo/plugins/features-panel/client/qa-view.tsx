import { useRpc, useTranslation } from '@getpaseo/plugin/client';
import { Markdown, Modal, TextInput } from '@getpaseo/plugin/client/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import { qaSearch } from '../shared/contracts';
import type { QaRecord, QaSummary } from '../shared/feature-model';
import { featureDisplayName } from '../shared/vendored-modules/feature-names/display.js';
import { FoldHeader, LinkText, Notice, Pill, useFold } from './common-parts';
import { formatDateTime } from './feature-queries';
import { usePanelServices } from './panel-context';
import type { Tone } from './panel-styles';
import { type Translate, messages } from './translations';
import { modelLabel } from './vendored-modules/question-assist/model-setting';
import { QuestionBackgroundView } from './vendored-modules/question-background/question-background-view';

/** Quiet time after the last keystroke before the search runs. */
const SEARCH_DEBOUNCE_MS = 300;

/** How many questions one search draws on a phone and on a wide window; the rest are reached by narrowing. */
const PAGE_SIZE = { compact: 60, wide: 200 } as const;

/** The message and tone of each question status. */
const STATUS_LABELS = {
  open: { key: 'qa.awaitingAnswer', tone: 'warning' },
  answered: { key: 'qa.answered', tone: 'success' },
  cancelled: { key: 'qa.cancelled', tone: 'muted' },
  stale: { key: 'qa.endedUnanswered', tone: 'muted' },
} as const satisfies Readonly<Record<QaRecord['status'], { key: string; tone: Tone }>>;

/**
 * The title of a record's follow-ups: the model they went to when the log names
 * one model for all of them, else a title that names none (older lines record
 * no model, and the setting may have changed between questions).
 */
function followUpTitle(followUps: QaRecord['followUps'], t: Translate): string {
  const models = new Set(followUps.map((followUp) => followUp.model));
  const [onlyModel] = models;
  const isOneModel = models.size === 1 && onlyModel !== undefined;
  return (
    isOneModel ?
    t('qa.questionsToModel', { model: modelLabel(onlyModel), count: followUps.length }) :
    t('qa.followUps', { count: followUps.length })
  );
}

/** Props of {@link QaItem}. */
interface QaItemProps {
  // The question to draw.
  record: QaRecord;
}

/** Props of {@link BackgroundModal}. */
interface BackgroundModalProps {
  // The question to show, or null when the modal is closed.
  record: QaRecord | null;

  // Closes the modal.
  onClose(): void;
}

/**
 * The question background view over the panel: what Claude said before asking,
 * the referenced entries with their text, and the explanation and follow-ups,
 * which can be added here even after the question was answered.
 */
function BackgroundModal({ record, onClose }: BackgroundModalProps): ReactElement {
  const { directory, colors, isCompact } = usePanelServices();
  const { t } = useTranslation(messages);
  return (
    <Modal
      title={t('qa.questionContext')}
      open={record !== null}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          onClose();
        }
      }}
    >
      <Modal.Content>
        {(record !== null ?
          (
            <QuestionBackgroundView
              directory={directory}
              recordId={record.id}
              questionTexts={record.questions.map((question) => question.question)}
              colors={colors}
              isCompact={isCompact}
              shouldScroll={false}
            />
          ) :
          null
        )}
      </Modal.Content>
    </Modal>
  );
}

/** One AskUserQuestion call: its questions and answers, what it was about, and any explanation. */
function QaItem({ record }: QaItemProps): ReactElement {
  const { styles, colors, openDocument, showQa } = usePanelServices();
  const { t } = useTranslation(messages);
  const [isBackgroundOpen, setIsBackgroundOpen] = useState(false);
  const status = STATUS_LABELS[record.status] ?? STATUS_LABELS.answered;
  const explainKey = `qa|${record.id}|explain`;
  const followUpKey = `qa|${record.id}|follow-ups`;
  const isExplainOpen = useFold(explainKey, false);
  const isFollowUpOpen = useFold(followUpKey, false);
  return (
    <View style={[styles.card, { backgroundColor: colors.surface1 }]}>
      <View style={styles.inline}>
        <Pill label={t(status.key)} tone={status.tone} />
        <Pill label={(record.kind === 'approval' ? t('qa.approval') : t('qa.decision'))} />
        <Text style={styles.muted}>{formatDateTime(record.askedMs)}</Text>
        <LinkText label={t('qa.openContext')} onPress={() => setIsBackgroundOpen(true)} />
      </View>
      {(isBackgroundOpen ? <BackgroundModal record={record} onClose={() => setIsBackgroundOpen(false)} /> : null)}
      {record.questions.map((question, questionIndex) => (
        <View key={`${questionIndex}`} style={{ gap: 2 }}>
          <Text style={styles.text}>
            {(question.header ? <Text style={styles.identifier}>{`[${question.header}] `}</Text> : null)}
            {question.question}
          </Text>
          {(question.answer !== undefined ? <Text style={[styles.text, { color: colors.accent }]}>{`→ ${question.answer}`}</Text> : null)}
        </View>
      ))}
      {(record.freeform !== undefined ? <Text style={[styles.text, { color: colors.accent }]}>{`→ ${record.freeform}`}</Text> : null)}
      {(record.references.length > 0 ?
        (
          <View style={styles.inline}>
            {record.references.map((reference) => (
              <Pressable
                key={`${reference.kind}|${reference.id}`}
                accessibilityRole='link'
                accessibilityLabel={reference.title}
                onPress={() => {
                  if (reference.kind === 'feature') {
                    showQa(reference.id);
                  } else if (reference.file) {
                    openDocument(reference.file, reference.line);
                  }
                }}
              >
                <Pill
                  label={featureDisplayName(reference.id)}
                  tone={(reference.kind === 'feature' ? 'accent' : 'muted')}
                />
              </Pressable>
            ))}
          </View>
        ) :
        null
      )}
      {(record.explanation ?
        (
          <View style={{ gap: 4 }}>
            <FoldHeader foldKey={explainKey}><Text style={styles.link}>{t('qa.aiExplanation')}</Text></FoldHeader>
            {(isExplainOpen ? <Markdown>{record.explanation}</Markdown> : null)}
          </View>
        ) :
        null
      )}
      {(record.followUps.length > 0 ?
        (
          <View style={{ gap: 4 }}>
            <FoldHeader foldKey={followUpKey}>
              <Text style={styles.link}>{followUpTitle(record.followUps, t)}</Text>
            </FoldHeader>
            {(isFollowUpOpen ?
              record.followUps.map((followUp, followUpIndex) => (
                <View key={`${followUpIndex}`} style={{ gap: 2 }}>
                  <Text style={styles.heading}>{t('qa.followUpQuestion', { question: followUp.question })}</Text>
                  <Markdown>{followUp.reply}</Markdown>
                  {(followUp.model !== undefined ?
                    <Text style={styles.muted}>{t('qa.answeredBy', { model: modelLabel(followUp.model) })}</Text> :
                    null
                  )}
                </View>
              )) :
              null
            )}
          </View>
        ) :
        null
      )}
    </View>
  );
}

/** Props of {@link QaView}. */
export interface QaViewProps {
  /** The log at a glance, from the snapshot; its revision triggers a new search. */
  summary: QaSummary;

  /** The feature the view is narrowed to, or null for every feature. */
  feature: string | null;

  /** The stored search words. */
  query: string;

  /** Stores new search words. */
  onQueryChange(query: string): void;
}

/** The Q&A view: every question asked in this workspace, searchable and grouped by feature. */
export function QaView({ summary, feature, query, onQueryChange }: QaViewProps): ReactElement {
  const { styles, directory, isCompact, showQa } = usePanelServices();
  const { t } = useTranslation(messages);
  const search = useRpc(qaSearch);
  const [draftQuery, setDraftQuery] = useState(query);
  const limit = (isCompact ? PAGE_SIZE.compact : PAGE_SIZE.wide);

  useEffect(() => {
    if (draftQuery === query) {
      return undefined;
    }
    const timer = setTimeout(() => onQueryChange(draftQuery), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draftQuery, query, onQueryChange]);

  const result = useQuery({
    queryKey: ['features.qa', directory, feature, query, limit, summary.revision],
    queryFn: () => search({ directory, feature, query, limit }),
    placeholderData: keepPreviousData,
    enabled: summary.present,
  });

  if (!summary.present) {
    return <Notice text={t('qa.noRecords')} />;
  }

  const records = result.data?.records ?? [];
  const matched = result.data?.matched ?? 0;
  const groups = new Map<string, QaRecord[]>();
  for (const record of records) {
    const featureRecords = groups.get(record.feature) ?? [];
    featureRecords.push(record);
    groups.set(record.feature, featureRecords);
  }
  return (
    <>
      <TextInput
        value={draftQuery}
        onChangeText={setDraftQuery}
        placeholder={t('qa.searchPlaceholder')}
        autoCapitalize='none'
        autoCorrect={false}
        style={styles.searchInput}
      />
      {(feature !== null ?
        (
          <View style={styles.inline}>
            <Text style={styles.muted}>{t('qa.featureFilter', { feature: featureDisplayName(feature) })}</Text>
            <LinkText label={t('qa.clearFeatureFilter')} onPress={() => showQa(null)} />
          </View>
        ) :
        null
      )}
      {(result.isError ? <Notice text={t('qa.searchFailed', { error: String(result.error) })} /> : null)}
      {(result.data !== undefined && matched === 0 ? <Notice text={t('qa.noMatches')} /> : null)}
      {(matched > 0 ? <Text style={styles.muted}>{t('qa.found', { count: matched })}</Text> : null)}
      {Array.from(groups, ([groupFeature, featureRecords]) => (
        <View key={groupFeature} style={{ gap: 8 }}>
          <Text style={styles.heading}>{featureDisplayName(groupFeature) || t('qa.noFeature')}</Text>
          {featureRecords.map((record) => <QaItem key={record.id} record={record} />)}
        </View>
      ))}
      {(matched > records.length ? <Notice text={t('qa.more', { count: matched - records.length })} /> : null)}
    </>
  );
}
