// The Workflow panel of Plugin Settings: the model each workflow skill runs on,
// and the peers that take the work the skills hand over. The models are saved
// by the daemon side into the framework's user data area
// (config/workflow-routing.json), which the workflow-routing and
// command-buttons plugins read when a skill is about to run; the handovers are
// the peer pack's workflow uses, edited through its peer.py.

import { usePaseo, useRpc, useTranslation } from '@getpaseo/plugin/client';
import { Loading, SettingsSection, SettingsSelect } from '@getpaseo/plugin/client/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { Text, View } from 'react-native';

import {
  type WorkflowRoutingAnswer,
  workflowRoutingRead,
  workflowRoutingSave,
} from '../../shared/settings-contracts';
import { newChatProviders } from '../../shared/vendored-modules/provider-aliases/providers';
import {
  type StepTarget,
  WORKFLOW_STEPS,
  type WorkflowRouting,
  type WorkflowStep,
} from '../../shared/vendored-modules/workflow-routing/routing';
import type { PanelProps } from '../panel-props';
import { PeerRoutingPanel } from '../peer/routing-panel';
import { type Translate, messages } from './translations';

/** The query the routing is cached under. */
const ROUTING_QUERY_KEY = ['plugin-settings', 'workflow-routing'] as const;

/** The query the providers and their models are cached under. */
const PROVIDERS_QUERY_KEY = ['plugin-settings', 'workflow-providers'] as const;

/** The select's value of a step that keeps the chat's model. */
const KEEP_CURRENT = '';

/** The text size of the notes. */
const NOTE_FONT_SIZE = 12;

/** The text size of a part's heading. */
const PART_TITLE_FONT_SIZE = 15;

/** The phases in the order the workflow runs them, with the message key of each heading. */
const PHASES = [
  { phase: 'spec', titleKey: 'steps.phaseSpec' },
  { phase: 'plan', titleKey: 'steps.phasePlan' },
  { phase: 'build', titleKey: 'steps.phaseBuild' },
  { phase: 'wrap-up', titleKey: 'steps.phaseWrapUp' },
] as const;

/** One model a step can run on, as Paseo offers it. */
interface ModelChoice {
  // The provider's ID.
  provider: string;

  // The provider's name on screen.
  providerLabel: string;

  // The model's ID.
  model: string;

  // The model's name on screen.
  modelLabel: string;
}

/** The message of a failed call. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** The select's value of a target: the provider and the model, which a provider ID never contains a newline of. */
function choiceValueOf(target: Readonly<StepTarget>): string {
  return `${target.provider}\n${target.model}`;
}

/** The target a select's value names, or null for the value that keeps the chat's model. */
function targetOfChoiceValue(value: string): StepTarget | null {
  const separator = value.indexOf('\n');
  if (value === KEEP_CURRENT || separator < 0) {
    return null;
  }

  return { provider: value.slice(0, separator), model: value.slice(separator + 1) };
}

/** The select's options of one step: keep the chat's model, every offered model, and the saved one if not offered. */
function optionsOf(
  choices: readonly ModelChoice[],
  saved: StepTarget | null,
  t: Translate,
): { label: string; value: string }[] {
  const options = [
    { label: t('steps.keepCurrent'), value: KEEP_CURRENT },
    ...choices.map((choice) => ({
      label: t('steps.optionLabel', { provider: choice.providerLabel, model: choice.modelLabel }),
      value: choiceValueOf(choice),
    })),
  ];
  if (saved !== null && !options.some((option) => option.value === choiceValueOf(saved))) {
    options.push({
      label: t('steps.unavailable', { provider: saved.provider, model: saved.model }),
      value: choiceValueOf(saved),
    });
  }

  return options;
}

/** The routing with `skill` moved to `target`, or back to the chat's model when `target` is null. */
function withStepTarget(routing: Readonly<WorkflowRouting>, skill: string, target: StepTarget | null): WorkflowRouting {
  const steps = { ...routing.steps };
  if (target === null) {
    delete steps[skill];
  } else {
    steps[skill] = target;
  }

  return { steps };
}

/** Reads the models every enabled provider offers on the daemon's host. */
function useModelChoices(): { choices: readonly ModelChoice[]; error: string | null; isLoading: boolean } {
  const paseo = usePaseo();
  const providersQuery = useQuery({
    queryKey: PROVIDERS_QUERY_KEY,
    queryFn: async (): Promise<ModelChoice[]> => {
      const snapshot = await paseo.providers.snapshot();
      return newChatProviders(snapshot.entries).flatMap(({ provider, label, entry }) => (
        (entry.models ?? [])
          .filter((model) => model.isSelectable !== false && model.legacy !== true)
          .map((model) => ({
            provider,
            providerLabel: label,
            model: model.id,
            modelLabel: model.label,
          }))
      ));
    },
  });
  return {
    choices: providersQuery.data ?? [],
    error: (providersQuery.error === null ? null : messageOf(providersQuery.error)),
    isLoading: providersQuery.isLoading,
  };
}

/** One step's row: the skill and the model it runs on. */
function StepRow({ step, routing, choices, isDisabled, onChange }: {
  // The step of the row.
  step: WorkflowStep;

  // The routing in effect.
  routing: WorkflowRouting;

  // Every model Paseo offers.
  choices: readonly ModelChoice[];

  // Whether the select ignores presses.
  isDisabled: boolean;

  // Saves the step's new target, or null to keep the chat's model.
  onChange: (target: StepTarget | null) => void;
}): ReactElement {
  const { t } = useTranslation(messages);
  const saved = routing.steps[step.skill] ?? null;
  return (
    <SettingsSelect<string>
      label={`/workflow:${step.skill}`}
      value={(saved === null ? KEEP_CURRENT : choiceValueOf(saved))}
      options={optionsOf(choices, saved, t)}
      disabled={isDisabled}
      onValueChange={(value) => onChange(targetOfChoiceValue(value))}
    />
  );
}

/** The model of each step, grouped by phase. */
function StepModels({ theme }: PanelProps): ReactElement {
  const { t } = useTranslation(messages);
  const readRouting = useRpc(workflowRoutingRead);
  const saveRouting = useRpc(workflowRoutingSave);
  const queryClient = useQueryClient();
  const routingQuery = useQuery({ queryKey: ROUTING_QUERY_KEY, queryFn: () => readRouting({}) });
  const models = useModelChoices();
  const [isSaving, setIsSaving] = useState(false);

  // Why the last save failed; null when it succeeded.
  const [saveFailure, setSaveFailure] = useState<string | null>(null);

  const mutedText = { color: theme.colors.foregroundMuted, fontSize: NOTE_FONT_SIZE };
  const dangerText = { color: theme.colors.statusDanger, fontSize: NOTE_FONT_SIZE };
  const answer = routingQuery.data;
  if (answer === undefined || models.isLoading) {
    return (
      routingQuery.error === null ?
      <Loading /> :
      <Text style={dangerText}>{t('steps.readFailed', { reason: messageOf(routingQuery.error) })}</Text>
    );
  }

  const routing = answer.routing;
  const save = (skill: string, target: StepTarget | null): void => {
    if (routing === null) {
      return;
    }

    setIsSaving(true);
    setSaveFailure(null);
    saveRouting(withStepTarget(routing, skill, target)).then(
      (saved: WorkflowRoutingAnswer) => {
        queryClient.setQueryData(ROUTING_QUERY_KEY, saved);
        setSaveFailure(saved.reason);
        setIsSaving(false);
      },
      (error: unknown) => {
        setSaveFailure(messageOf(error));
        setIsSaving(false);
      },
    );
  };

  return (
    <View style={{ gap: 12 }}>
      <Text style={mutedText}>{t('steps.intro')}</Text>
      {(models.error === null ? null : <Text style={dangerText}>{t('steps.providersFailed', { reason: models.error })}</Text>)}
      {(
        routing === null ?
        <Text style={dangerText}>{t('steps.readFailed', { reason: answer.reason ?? '' })}</Text> :
        PHASES.map(({ phase, titleKey }) => (
          <SettingsSection key={phase} title={t(titleKey)}>
            {WORKFLOW_STEPS.filter((step) => step.phase === phase).map((step) => (
              <StepRow
                key={step.skill}
                step={step}
                routing={routing}
                choices={models.choices}
                isDisabled={isSaving}
                onChange={(target) => save(step.skill, target)}
              />
            ))}
          </SettingsSection>
        ))
      )}
      {(saveFailure === null ? null : <Text style={dangerText}>{t('steps.saveFailed', { reason: saveFailure })}</Text>)}
      <Text style={mutedText} selectable={true}>{t('steps.savedTo', { file: answer.file })}</Text>
    </View>
  );
}

/** A heading over one part of the panel, which holds settings sections of its own. */
function PartHeading({ title, theme }: { title: string; theme: PanelProps['theme'] }): ReactElement {
  return (
    <Text style={{ color: theme.colors.foreground, fontSize: PART_TITLE_FONT_SIZE, fontWeight: '600' }}>{title}</Text>
  );
}

/** The panel: the model of each step, then the peers that take what the steps hand over. */
export function WorkflowPanel(props: PanelProps): ReactElement {
  const { t } = useTranslation(messages);
  const mutedText = { color: props.theme.colors.foregroundMuted, fontSize: NOTE_FONT_SIZE };
  return (
    <View style={{ gap: 24 }}>
      <View style={{ gap: 12 }}>
        <PartHeading title={t('steps.sectionTitle')} theme={props.theme} />
        <StepModels {...props} />
      </View>
      <View style={{ gap: 12 }}>
        <PartHeading title={t('delegation.sectionTitle')} theme={props.theme} />
        <Text style={mutedText}>{t('delegation.intro')}</Text>
        <PeerRoutingPanel {...props} isUseShown={(useName) => useName.startsWith('workflow-')} showsPeers={false} />
      </View>
    </View>
  );
}
