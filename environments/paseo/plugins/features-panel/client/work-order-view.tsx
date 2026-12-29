import { useRpc, useTranslation } from '@getpaseo/plugin/client';
import { useState } from 'react';
import type { ReactElement } from 'react';
import { Pressable, Text, View } from 'react-native';

import { stageApproval } from '../shared/contracts';
import type { Feature, WorkOrder, WorkOrderEntry, WorkOrderId, WorkOrderStage, WorkOrderStep } from '../shared/feature-model';
import { CommandButton, FoldHeader, LinkText, Notice, Pill, ProgressBar, useFold } from './common-parts';
import { workOrderText } from './feature-queries';
import { usePanelServices } from './panel-context';
import { messages } from './translations';

/** Props of {@link IdChips}. */
interface IdChipsProps {
  // The IDs in one group.
  ids: readonly WorkOrderId[];

  // Indicate prerequisite status independently of theme colors.
  isPrerequisite?: boolean;
}

/** One chip per ID: a closed ID reads as done, one no registry knows reads as an error. */
function IdChips({ ids, isPrerequisite }: IdChipsProps): ReactElement {
  const { openDocument } = usePanelServices();

  return (
    <>
      {ids.map(({ id, state, target }) => {
        const prefix = (state === 'closed' ? '✔ ' : (isPrerequisite ? (state === 'open' ? '☐ ' : '? ') : ''));
        const pill = (
          <Pill
            key={id}
            label={prefix + id}
            tone={(state === 'unknown' ? 'danger' : (state === 'closed' ? 'success' : 'accent'))}
          />
        );
        if (!target) {
          return pill;
        }

        return (
          <Pressable
            key={id}
            accessibilityRole='link'
            onPress={(event) => {
              event.stopPropagation();
              openDocument(target.file, target.line);
            }}
          >
            {pill}
          </Pressable>
        );
      })}
    </>
  );
}

/** Props of {@link OrderLine}. */
interface OrderLineProps {
  // The line to draw.
  entry: WorkOrderStep | WorkOrderEntry;

  // WorkOrder.md, opened when the line is pressed.
  file: string;

  // The tags after the text.
  tags?: ReactElement | null;
}

/** One line of the work order; pressing it opens WorkOrder.md in the reader. */
function OrderLine({ entry, file, tags }: OrderLineProps): ReactElement {
  const { styles, openDocument } = usePanelServices();
  const { t } = useTranslation(messages);
  const isChecked = 'checked' in entry && entry.checked;
  const hasCheckbox = 'checked' in entry;
  return (
    <Pressable onPress={() => openDocument(file, entry.line)} style={[styles.itemRow, { opacity: (isChecked ? 0.55 : 1) }]}>
      {(hasCheckbox ? <Text style={styles.text}>{(isChecked ? '✔' : '☐')}</Text> : null)}
      <View style={{ flex: 1, gap: 3 }}>
        <View style={styles.inline}>
          <IdChips ids={entry.ids} />
          {(entry.dependencies?.length ?
            <View style={styles.inline}>
              <Text style={styles.muted}>{t('workOrder.prerequisites')}</Text>
              <IdChips ids={entry.dependencies} isPrerequisite />
            </View> :
            null
          )}
          <Text style={[styles.text, { flexShrink: 1 }]}>{workOrderText(entry)}</Text>
        </View>
        {('note' in entry && entry.note ? <Text style={styles.muted}>{entry.note}</Text> : null)}
        {(tags ?? null)}
      </View>
    </Pressable>
  );
}

/** Props of {@link NextSteps}. */
interface NextStepsProps extends WorkOrderViewProps {
  // WorkOrder.md.
  file: string;
}

/** Keyed by revision so a document change cancels any outstanding confirmation. */
function ApprovalControls({ order }: Pick<WorkOrderViewProps, 'order'>): ReactElement | null {
  const { directory, styles } = usePanelServices();
  const { t } = useTranslation(messages);
  const save = useRpc(stageApproval);
  const [action, setAction] = useState<'advance' | 'restore' | 'saving' | 'failed' | null>(null);
  const revision = order.revision;
  if (!revision || (!order.advanceTo && !order.hasApproval) || action === 'saving') {
    return null;
  }

  if (action === 'failed') {
    return <Notice text={t('workOrder.failed')} />;
  }

  if (action === null) {
    return (
      <View style={styles.inline}>
        {order.advanceTo && <LinkText label={t('workOrder.advance')} onPress={() => setAction('advance')} />}
        {order.hasApproval && <LinkText label={t('workOrder.restore')} onPress={() => setAction('restore')} />}
      </View>
    );
  }

  const shouldAdvance = action === 'advance';
  const confirm = (): void => {
    setAction('saving');
    void save({ directory, revision, shouldAdvance }).catch(() => setAction('failed'));
  };
  return (
    <View style={{ gap: 8 }}>
      <Text style={styles.text}>
        {(shouldAdvance ? t('workOrder.confirmAdvance', { stage: order.advanceTo ?? '' }) : t('workOrder.confirmRestore'))}
      </Text>
      <View style={styles.inline}>
        <LinkText label={(shouldAdvance ? t('workOrder.approve') : t('workOrder.restore'))} onPress={confirm} />
        <LinkText label={t('workOrder.cancel')} onPress={() => setAction(null)} />
      </View>
    </View>
  );
}

/** The next moves across stages, each with the command that takes it up. */
function NextSteps({ order, features, file }: NextStepsProps): ReactElement {
  const { styles } = usePanelServices();
  const { t } = useTranslation(messages);
  const steps = (order.stages ?? []).flatMap((stage) => stage.steps.filter((step) => step.isNext));
  return (
    <View style={styles.card}>
      <View style={styles.inline}>
        <Text style={styles.cardTitle}>{t('workOrder.nextStep')}</Text>
        {(order.currentStage ? <Text style={styles.muted}>{order.currentStage}</Text> : null)}
      </View>
      <ApprovalControls key={order.revision} order={order} />
      {(steps.length === 0 ?
        <Notice text={t('workOrder.allStagesDone')} /> :
        steps.map((step) => (
          <OrderLine
            key={`${step.line}`}
            entry={step}
            file={file}
            tags={(
              <View style={styles.inline}>
                {(step.parallel ? <Pill label={t('workOrder.parallel')} /> : null)}
                {(step.feature ?
                  <>
                    <Pill label={t('workOrder.inProgress')} tone='accent' />
                    {features.find((feature) => feature.name === step.feature)?.badges.map((badge) => (
                      <CommandButton key={badge.skill} command={badge.command} label={badge.skill} />
                    ))}
                  </> :
                  (
                    step.command ?
                    <CommandButton command={step.command} /> :
                    <Text style={styles.muted}>{t('workOrder.checkByHand')}</Text>
                  )
                )}
              </View>
            )}
          />
        ))
      )}
    </View>
  );
}

/** Props of {@link StageCard}. */
interface StageCardProps {
  // The stage to draw.
  stage: WorkOrderStage;

  // True when this stage supplies the next steps.
  isCurrent: boolean;

  // WorkOrder.md.
  file: string;

  // The workspace directory, to keep folding keys apart between workspaces.
  directory: string;
}

/** One stage: its progress, and its lines when unfolded. A finished stage starts folded. */
function StageCard({ stage, isCurrent, file, directory }: StageCardProps): ReactElement {
  const { styles } = usePanelServices();
  const { t } = useTranslation(messages);
  const isDone = stage.total > 0 && stage.ticked >= stage.total;
  const foldKey = `${directory}|order|${stage.title}`;
  const isOpen = useFold(foldKey, !isDone);
  return (
    <View style={styles.card}>
      <FoldHeader foldKey={foldKey} isOpenByDefault={!isDone}>
        <Text style={[styles.heading, { flexShrink: 1 }]}>{stage.title || t('workOrder.untitledStage')}</Text>
        {(isCurrent ? <Pill label={t('workOrder.current')} tone='warning' /> : null)}
        <Text style={styles.identifier}>{`${stage.ticked}/${stage.total}`}</Text>
      </FoldHeader>
      <ProgressBar percent={(stage.total > 0 ? Math.round((stage.ticked / stage.total) * 100) : 0)} />
      {(isOpen ?
        stage.steps.map((step) => (
          <OrderLine
            key={`${step.line}`}
            entry={step}
            file={file}
            tags={(
              !step.checked && (step.parallel || step.feature) ?
              (
                <View style={styles.inline}>
                  {(step.parallel ? <Pill label={t('workOrder.parallel')} /> : null)}
                  {(step.feature ? <Pill label={t('workOrder.inProgress')} tone='accent' /> : null)}
                </View>
              ) :
              null
            )}
          />
        )) :
        null
      )}
      {(isOpen && stage.condition ? <Text style={styles.muted}>{t('workOrder.toMoveOn', { condition: stage.condition })}</Text> : null)}
    </View>
  );
}

/** Props of {@link AsideCard}. */
interface AsideCardProps {
  // The block's title.
  title: string;

  // Its lines.
  entries: readonly WorkOrderEntry[];

  // Shown when there are no lines.
  emptyText: string;

  // WorkOrder.md.
  file: string;
}

/** 未配置 or 順序の外: lines that sit outside the stages. */
function AsideCard({ title, entries, emptyText, file }: AsideCardProps): ReactElement {
  const { styles } = usePanelServices();
  return (
    <View style={styles.card}>
      <View style={styles.inline}>
        <Text style={styles.heading}>{title}</Text>
        <Text style={styles.identifier}>{`${entries.length}`}</Text>
      </View>
      {(entries.length === 0 ?
        <Notice text={emptyText} /> :
        entries.map((entry) => <OrderLine key={`${entry.line}`} entry={entry} file={file} />)
      )}
    </View>
  );
}

/** Props of {@link WorkOrderView}. */
export interface WorkOrderViewProps {
  /** Live skill commands for steps already in progress. */
  features: readonly Feature[];

  /** The work order to draw. */
  order: WorkOrder;
}

/**
 * The 作業順 view can record approval for an early start. Reordering
 * stays with /workflow:plan-work-order, which the footer copies.
 */
export function WorkOrderView({ order, features }: WorkOrderViewProps): ReactElement {
  const { styles, directory, openDocument } = usePanelServices();
  const { t } = useTranslation(messages);
  const file = order.file;
  if (!order.present || file === undefined) {
    return <Notice text={t('workOrder.missing')} />;
  }

  const stages = order.stages ?? [];
  const outside = order.outside ?? [];
  return (
    <>
      <NextSteps order={order} features={features} file={file} />
      {(stages.length === 0 ? <Notice text={t('workOrder.noStages')} /> : null)}
      {stages.map((stage) => (
        <StageCard
          key={`${stage.line}`}
          stage={stage}
          isCurrent={stage.steps.some((step) => step.isNext)}
          file={file}
          directory={directory}
        />
      ))}
      <AsideCard
        title={t('workOrder.unplaced')}
        entries={order.unplaced ?? []}
        emptyText={t('workOrder.everyItemPlaced')}
        file={file}
      />
      {(outside.length > 0 ? <AsideCard title={t('workOrder.outsideOrder')} entries={outside} emptyText='' file={file} /> : null)}
      <View style={styles.inline}>
        <LinkText label={t('workOrder.openWorkOrder')} onPress={() => openDocument(file)} />
        <Text style={styles.muted}>{t('workOrder.reorderWith')}</Text>
        <CommandButton command='/workflow:plan-work-order' />
      </View>
    </>
  );
}
