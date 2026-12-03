import { useRpc } from '@getpaseo/plugin/client';
import { Markdown, Modal, TextInput } from '@getpaseo/plugin/client/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import { qaSearch } from '../shared/contracts';
import type { QaRecord, QaSummary } from '../shared/feature-model';
import { FoldHeader, LinkText, Notice, Pill, useFold } from './common-parts';
import { formatDateTime } from './feature-queries';
import { usePanelServices } from './panel-context';
import type { Tone } from './panel-styles';
import { modelLabel } from './vendored-modules/question-assist/model-setting';
import { QuestionBackgroundView } from './vendored-modules/question-background/question-background-view';

/** Quiet time after the last keystroke before the search runs. */
const SEARCH_DEBOUNCE_MS = 300;

/** How many questions one search draws on a phone and on a wide window; the rest are reached by narrowing. */
const PAGE_SIZE = { compact: 60, wide: 200 } as const;

/** The label and tone of each question status. */
const STATUS_LABELS: Readonly<Record<QaRecord['status'], { label: string; tone: Tone }>> = {
  open: { label: 'Awaiting answer', tone: 'warning' },
  answered: { label: 'Answered', tone: 'success' },
  cancelled: { label: 'Cancelled', tone: 'muted' },
  stale: { label: 'Ended unanswered', tone: 'muted' },
};

/**
 * The title of a record's follow-ups: the model they went to when the log names
 * one model for all of them, else a title that names none (older lines record
 * no model, and the setting may have changed between questions).
 */
function followUpTitle(followUps: QaRecord['followUps']): string {
  const models = new Set(followUps.map((followUp) => followUp.model));
  const [onlyModel] = models;
  const isOneModel = models.size === 1 && onlyModel !== undefined;
  return (
    isOneModel ?
    `Questions to ${modelLabel(onlyModel)} (${followUps.length})` :
    `Follow-up questions (${followUps.length})`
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
  return (
    <Modal
      title='Question context'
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
  const [isBackgroundOpen, setIsBackgroundOpen] = useState(false);
  const status = STATUS_LABELS[record.status] ?? STATUS_LABELS.answered;
  const explainKey = `qa|${record.id}|explain`;
  const followUpKey = `qa|${record.id}|follow-ups`;
  const isExplainOpen = useFold(explainKey, false);
  const isFollowUpOpen = useFold(followUpKey, false);
  return (
    <View style={[styles.card, { backgroundColor: colors.surface1 }]}>
      <View style={styles.inline}>
        <Pill label={status.label} tone={status.tone} />
        <Pill label={(record.kind === 'approval' ? 'Approval' : 'Decision')} />
        <Text style={styles.muted}>{formatDateTime(record.askedMs)}</Text>
        <LinkText label='Open context' onPress={() => setIsBackgroundOpen(true)} />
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
                <Pill label={reference.id} tone={(reference.kind === 'feature' ? 'accent' : 'muted')} />
              </Pressable>
            ))}
          </View>
        ) :
        null
      )}
      {(record.explanation ?
        (
          <View style={{ gap: 4 }}>
            <FoldHeader foldKey={explainKey}><Text style={styles.link}>AI explanation</Text></FoldHeader>
            {(isExplainOpen ? <Markdown>{record.explanation}</Markdown> : null)}
          </View>
        ) :
        null
      )}
      {(record.followUps.length > 0 ?
        (
          <View style={{ gap: 4 }}>
            <FoldHeader foldKey={followUpKey}>
              <Text style={styles.link}>{followUpTitle(record.followUps)}</Text>
            </FoldHeader>
            {(isFollowUpOpen ?
              record.followUps.map((followUp, followUpIndex) => (
                <View key={`${followUpIndex}`} style={{ gap: 2 }}>
                  <Text style={styles.heading}>{`Q. ${followUp.question}`}</Text>
                  <Markdown>{followUp.reply}</Markdown>
                  {(followUp.model !== undefined ?
                    <Text style={styles.muted}>{`Answered by ${modelLabel(followUp.model)}`}</Text> :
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
    return <Notice text='No Q&A records yet. The question-assist Mod writes them to .claude/question-assist/log/.' />;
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
        placeholder='Filter by words (space-separated words must all match)'
        autoCapitalize='none'
        autoCorrect={false}
        style={styles.searchInput}
      />
      {(feature !== null ?
        (
          <View style={styles.inline}>
            <Text style={styles.muted}>{`Feature: ${feature}`}</Text>
            <LinkText label='× Clear the feature filter' onPress={() => showQa(null)} />
          </View>
        ) :
        null
      )}
      {(result.isError ? <Notice text={`Search failed: ${String(result.error)}`} /> : null)}
      {(result.data !== undefined && matched === 0 ? <Notice text='No matching questions.' /> : null)}
      {(matched > 0 ? <Text style={styles.muted}>{`${matched} found`}</Text> : null)}
      {Array.from(groups, ([groupFeature, featureRecords]) => (
        <View key={groupFeature} style={{ gap: 8 }}>
          <Text style={styles.heading}>{groupFeature || 'No feature identified'}</Text>
          {featureRecords.map((record) => <QaItem key={record.id} record={record} />)}
        </View>
      ))}
      {(matched > records.length ? <Notice text={`${matched - records.length} more. Narrow them down by search or feature.`} /> : null)}
    </>
  );
}
