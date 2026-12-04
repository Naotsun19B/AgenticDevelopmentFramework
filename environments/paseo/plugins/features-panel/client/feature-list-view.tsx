import { useTranslation } from '@getpaseo/plugin/client';
import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import type {
  ChecklistSection,
  DecisionsSection,
  Feature,
  FeaturesSnapshot,
  Knowledge,
  Ledger,
  MissingSection,
} from '../shared/feature-model';
import {
  CappedList,
  CommandButton,
  ExpandableItem,
  FoldHeader,
  LinkText,
  Notice,
  Pill,
  ProgressBar,
  useFold,
} from './common-parts';
import { ITEM_MARKS, commandForBadge, formatMonthDay, phaseProgressOf, progressPercent } from './feature-queries';
import { usePanelServices } from './panel-context';
import { type Translate, messages } from './translations';

/** The messages of each registry's label: without and with the breakdown by priority. */
const LEDGER_KEYS = {
  tbd: { plain: 'knowledge.openDecisions', withBreakdown: 'knowledge.openDecisionsWithBreakdown' },
  backlog: { plain: 'knowledge.backlog', withBreakdown: 'knowledge.backlogWithBreakdown' },
} as const;

/** "Open D: 9 (P1 3 / P2 6)" for a registry. */
function ledgerLabel(registry: keyof typeof LEDGER_KEYS, ledger: Ledger, t: Translate): string {
  const total = ledger.total ?? 0;
  const priorities = (['p0', 'p1', 'p2', 'p3'] as const)
    .filter((priority) => (ledger[priority] ?? 0) > 0)
    .map((priority) => `${priority.toUpperCase()} ${ledger[priority]}`);
  const keys = LEDGER_KEYS[registry];
  return (
    priorities.length > 0 ?
    t(keys.withBreakdown, { total, breakdown: priorities.join(' / ') }) :
    t(keys.plain, { total })
  );
}

/** "Phase 3 / 11" or "All 11 phases done" for a feature, or null when it has no phases. */
function phaseText(feature: Feature, t: Translate): string | null {
  const progress = phaseProgressOf(feature);
  if (progress === null) {
    return null;
  }

  return (
    progress.kind === 'allDone' ?
    t('featureList.allPhasesDone', { count: progress.total }) :
    t('featureList.phase', { current: progress.current, total: progress.total })
  );
}

/** Props of {@link KnowledgeStrip}. */
interface KnowledgeStripProps {
  // The registries to summarize.
  knowledge: Knowledge;
}

/** The project registries in one line: open D-###, open B-### and the newest ADR. */
function KnowledgeStrip({ knowledge }: KnowledgeStripProps): ReactElement | null {
  const { styles, openDocument } = usePanelServices();
  const { t } = useTranslation(messages);
  const backlog = knowledge.backlog;
  const hasAny = knowledge.tbd.present || (backlog?.present ?? false) || knowledge.adr.present;
  if (!hasAny) {
    return null;
  }

  const tbdFile = knowledge.tbd.file;
  const backlogFile = backlog?.file;
  const adrFile = knowledge.adr.latestFile;
  return (
    <View style={styles.inline}>
      {(knowledge.tbd.present && tbdFile !== undefined ?
        <LinkText label={ledgerLabel('tbd', knowledge.tbd, t)} onPress={() => openDocument(tbdFile)} /> :
        null
      )}
      {(backlog?.present && backlogFile !== undefined ?
        <LinkText label={ledgerLabel('backlog', backlog, t)} onPress={() => openDocument(backlogFile)} /> :
        null
      )}
      {(knowledge.adr.present && adrFile !== undefined ?
        (
          <LinkText
            label={t('knowledge.adr', { count: knowledge.adr.count ?? 0, name: knowledge.adr.latestName ?? '' })}
            onPress={() => openDocument(adrFile)}
          />
        ) :
        null
      )}
    </View>
  );
}

/** Props of {@link ChecklistCell}. */
interface ChecklistCellProps {
  // The feature the cell belongs to.
  feature: Feature;

  // Which document the cell shows.
  sectionKey: 'tasks' | 'checks';

  // The column label.
  label: string;
}

/** Tasks or Checks of one feature: the summary, and the items by heading when unfolded. */
function ChecklistCell({ feature, sectionKey, label }: ChecklistCellProps): ReactElement {
  const { styles } = usePanelServices();
  const { t } = useTranslation(messages);
  const section: ChecklistSection | MissingSection = feature[sectionKey];
  const foldKey = `${feature.dir}|${sectionKey}`;
  const isOpen = useFold(foldKey, false);
  if (!section.present) {
    return (
      <View style={styles.sectionCell}>
        <Text style={styles.heading}>{label}</Text>
        <Text style={styles.muted}>
          {(section.error ? t('featureList.readFailed', { source: section.source ?? '', error: section.error }) : '—')}
        </Text>
      </View>
    );
  }

  const isCountOnly = section.kind === 'countOnly';
  const percent = progressPercent(section);
  return (
    <View style={styles.sectionCell}>
      <FoldHeader foldKey={foldKey}>
        <Text style={styles.heading}>{label}</Text>
        {(isCountOnly ?
          <Text style={styles.muted}>{t('featureList.noCheckboxes', { count: section.total })}</Text> :
          <Text style={styles.muted}>{`${section.done} / ${section.inScope}  ${percent}%`}</Text>
        )}
        {((section.fail ?? 0) > 0 ? <Pill label={`✗ ${section.fail}`} tone='danger' /> : null)}
        {(section.held > 0 ? <Pill label={`⏸ ${section.held}`} tone='warning' /> : null)}
        {((section.manual ?? 0) > 0 ? <Pill label={`👤 ${section.manual}`} tone='warning' /> : null)}
        {(section.skipped > 0 ? <Pill label={`⊘ ${section.skipped}`} /> : null)}
      </FoldHeader>
      {(isCountOnly ? null : <ProgressBar percent={percent} />)}
      {(isOpen ?
        (
          <CappedList>
            {section.groups.map((group) => (
              <View key={`${group.line}`} style={{ gap: 2 }}>
                <View style={styles.inline}>
                  <Text style={[styles.muted, { flex: 1 }]}>{group.title}</Text>
                  <Text style={styles.identifier}>{`${group.done}/${group.inScope}`}</Text>
                </View>
                {group.items.map((item) => (
                  <ExpandableItem
                    key={`${item.line}`}
                    itemKey={`${foldKey}|${item.line}`}
                    mark={(isCountOnly ? ITEM_MARKS.unknown : ITEM_MARKS[item.state])}
                    identifier={item.id}
                    text={item.text}
                    detail={item.detail}
                    file={section.file}
                    line={item.line}
                    isDimmed={item.state === 'done' || item.state === 'skipped'}
                  />
                ))}
              </View>
            ))}
          </CappedList>
        ) :
        null
      )}
    </View>
  );
}

/** Props of {@link DecisionsCell}. */
interface DecisionsCellProps {
  // The feature the cell belongs to.
  feature: Feature;
}

/** Decisions.md of one feature: the counts, and the DEC entries when unfolded. */
function DecisionsCell({ feature }: DecisionsCellProps): ReactElement {
  const { styles } = usePanelServices();
  const { t } = useTranslation(messages);
  const section: DecisionsSection | MissingSection = feature.decisions;
  const foldKey = `${feature.dir}|decisions`;
  const isOpen = useFold(foldKey, false);
  if (!section.present) {
    return (
      <View style={styles.sectionCell}>
        <Text style={styles.heading}>{t('featureList.decisions')}</Text>
        <Text style={styles.muted}>—</Text>
      </View>
    );
  }

  return (
    <View style={styles.sectionCell}>
      <FoldHeader foldKey={foldKey}>
        <Text style={styles.heading}>{t('featureList.decisions')}</Text>
        <Pill label={t('featureList.decisionsTotal', { count: section.total })} />
        <Pill
          label={t('featureList.needsAttention', { count: section.held })}
          tone={(section.held > 0 ? 'warning' : 'muted')}
        />
      </FoldHeader>
      {(isOpen ?
        (
          <CappedList>
            {section.entries.map((entry) => (
              <ExpandableItem
                key={`${entry.line}`}
                itemKey={`${foldKey}|${entry.line}`}
                identifier={entry.id}
                text={entry.title}
                trailing={
                  <Pill label={(entry.held ? `⏸ ${entry.status}` : entry.status)} tone={(entry.held ? 'warning' : 'muted')} />
                }
                detail={entry.detail}
                file={section.file}
                line={entry.line}
              />
            ))}
          </CappedList>
        ) :
        null
      )}
    </View>
  );
}

/** Props of {@link FeatureCard}. */
interface FeatureCardProps {
  // The feature to draw.
  feature: Feature;

  // How many Q&A questions the feature has.
  qaCount: number;
}

/** One feature: its name, where it stands, the next skills, and its three documents. */
function FeatureCard({ feature, qaCount }: FeatureCardProps): ReactElement {
  const { styles, directory, openDocument, showQa } = usePanelServices();
  const { t } = useTranslation(messages);
  const behaviorFile = feature.behavior.present ? feature.behavior.file : undefined;
  const facts: string[] = [];
  // Full is the default route and goes unlabelled.
  if (feature.route === 'lite') {
    facts.push(t('featureList.routeLite'));
  } else if (feature.route === 'direct') {
    facts.push(t('featureList.routeDirect'));
  }

  // Worded here rather than taken from the parser's English stage text.
  const phase = phaseText(feature, t);
  if (phase !== null) {
    facts.push(phase);
  }

  if (feature.legacy) {
    facts.push(t('featureList.oldFormat'));
  }

  if (feature.mtime) {
    facts.push(t('featureList.updated', { date: formatMonthDay(feature.mtime) }));
  }
  return (
    <View style={styles.card}>
      <Pressable
        accessibilityRole={(behaviorFile !== undefined ? 'link' : 'text')}
        disabled={behaviorFile === undefined}
        onPress={() => {
          if (behaviorFile !== undefined) {
            openDocument(behaviorFile);
          }
        }}
      >
        <Text style={styles.cardTitle}>{feature.name}</Text>
      </Pressable>
      <View style={styles.inline}>
        <Text style={styles.muted}>{facts.join(' · ')}</Text>
        {(qaCount > 0 ? <LinkText label={t('featureList.qaLink', { count: qaCount })} onPress={() => showQa(feature.name)} /> : null)}
      </View>
      {(feature.badges.length > 0 ?
        (
          <View style={styles.inline}>
            {feature.badges.map((badge) => (
              <CommandButton
                key={badge.skill}
                command={commandForBadge(badge, feature, directory)}
                label={badge.skill}
              />
            ))}
          </View>
        ) :
        null
      )}
      <View style={styles.sectionRow}>
        <ChecklistCell feature={feature} sectionKey='tasks' label={t('featureList.tasks')} />
        <ChecklistCell feature={feature} sectionKey='checks' label={t('featureList.checks')} />
        <DecisionsCell feature={feature} />
      </View>
    </View>
  );
}

/** Props of {@link FeatureListView}. */
export interface FeatureListViewProps {
  /** The snapshot to draw. */
  snapshot: FeaturesSnapshot;
}

/** The 機能一覧 view: the registries, then one card per feature. */
export function FeatureListView({ snapshot }: FeatureListViewProps): ReactElement {
  const { t } = useTranslation(messages);
  const qaCounts = new Map(snapshot.qa.features.map((entry) => [entry.feature, entry.count]));
  return (
    <>
      {(snapshot.knowledge !== null ? <KnowledgeStrip knowledge={snapshot.knowledge} /> : null)}
      {(snapshot.features.length === 0 ?
        <Notice text={t('featureList.noFeatures')} /> :
        snapshot.features.map((feature) => (
          <FeatureCard key={feature.dir} feature={feature} qaCount={qaCounts.get(feature.name) ?? 0} />
        ))
      )}
    </>
  );
}
