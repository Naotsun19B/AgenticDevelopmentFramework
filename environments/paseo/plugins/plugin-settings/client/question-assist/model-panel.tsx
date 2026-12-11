// The Question Assist panel of Plugin Settings: which model writes the AI
// explanation and answers the follow-up questions, picked from every model
// Paseo offers, Claude's or another provider's. The choice is kept by the
// daemon side in the framework's user data area (config/question-assist.json),
// not in Paseo, so the question-assist Mod in Claude Code and the
// question-assist plugin use the same model (the Mod, which can only call
// Claude, uses Haiku for another provider's model); this panel only reads and
// writes that file. Every call reads the file again, so a change applies at once.

import { usePaseo, useRpc, useTranslation } from '@getpaseo/plugin/client';
import { Loading, SettingsSection, SettingsSelect } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import { type ReactElement, useEffect, useState } from 'react';
import { Text, View } from 'react-native';

import { modelSettingRead, modelSettingSave, type ModelSettingState } from '../../shared/question-assist-contracts';
import type { PanelProps } from '../panel-props';
import { type Translate, messages } from './translations';
import { DEFAULT_PROVIDER, isModelAlias, modelLabel } from '../vendored-modules/question-assist/model-setting';

/** The query the providers and their models are cached under. */
const PROVIDERS_QUERY_KEY = ['plugin-settings', 'question-assist-providers'] as const;

/** One model the explanation can run on, as Paseo offers it. */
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

/** The select's value of a provider and a model, which a provider ID never contains a newline of. */
function choiceValueOf(provider: string, model: string): string {
  return `${provider}\n${model}`;
}

/** The provider and the model a select's value names, or null when it names none. */
function choiceOfValue(value: string): { provider: string; model: string } | null {
  const separator = value.indexOf('\n');
  if (separator < 0) {
    return null;
  }

  return { provider: value.slice(0, separator), model: value.slice(separator + 1) };
}

/**
 * The select's options: every offered model, and the saved one when Paseo does
 * not offer it, so the select always shows what is in use. A Claude alias such
 * as the default `haiku` is never offered but is a choice the CLI resolves, so
 * it is named like an offered model; any other saved model is marked as not
 * offered.
 */
function optionsOf(
  choices: readonly ModelChoice[],
  setting: Readonly<ModelSettingState>,
  t: Translate,
): { label: string; value: string }[] {
  const options = choices.map((choice) => ({
    label: t('settings.optionLabel', { provider: choice.providerLabel, model: choice.modelLabel }),
    value: choiceValueOf(choice.provider, choice.model),
  }));
  const savedValue = choiceValueOf(setting.provider, setting.model);
  if (!options.some((option) => option.value === savedValue)) {
    const providerLabel = (
      choices.find((choice) => choice.provider === setting.provider)?.providerLabel ??
      setting.provider
    );
    const isClaudeAlias = (setting.provider === DEFAULT_PROVIDER && isModelAlias(setting.model));
    const labelKey = (isClaudeAlias ? 'settings.optionLabel' : 'settings.unlistedOption');
    options.push({
      label: t(labelKey, { provider: providerLabel, model: modelLabel(setting.model) }),
      value: savedValue,
    });
  }

  return options;
}

/** Reads the models every enabled provider offers on the daemon's host. */
function useModelChoices(): { choices: readonly ModelChoice[]; error: string | null; isLoading: boolean } {
  const paseo = usePaseo();
  const providersQuery = useQuery({
    queryKey: PROVIDERS_QUERY_KEY,
    queryFn: async (): Promise<ModelChoice[]> => {
      const snapshot = await paseo.providers.snapshot();
      return snapshot.entries.flatMap((entry) => (
        entry.enabled === false || entry.status === 'unavailable' ?
        [] :
        (entry.models ?? [])
          .filter((model) => model.isSelectable !== false && model.legacy !== true)
          .map((model) => ({
            provider: entry.provider,
            providerLabel: entry.label ?? entry.provider,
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

/** The panel: the model of the AI explanation and the follow-up questions. */
export function QuestionAssistPanel({ theme }: PanelProps): ReactElement {
  const { t } = useTranslation(messages);
  const readSetting = useRpc(modelSettingRead);
  const saveSetting = useRpc(modelSettingSave);
  const models = useModelChoices();
  const [setting, setSetting] = useState<ModelSettingState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let isCurrent = true;
    readSetting({}).then(
      (state) => {
        if (isCurrent) {
          setSetting(state);
        }
      },
      (error: unknown) => {
        if (isCurrent) {
          setLoadError(messageOf(error));
        }
      },
    );
    return () => {
      isCurrent = false;
    };
  }, []);

  const save = (value: string): void => {
    const choice = choiceOfValue(value);
    if (choice === null) {
      return;
    }

    setIsSaving(true);
    setSaveError(null);
    saveSetting(choice).then(
      (state) => {
        setSetting(state);
        setIsSaving(false);
      },
      (error: unknown) => {
        setSaveError(t('settings.saveFailed', { error: messageOf(error) }));
        setIsSaving(false);
      },
    );
  };

  const mutedText = { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 };
  const warningText = { color: theme.colors.statusWarning, fontSize: 12, lineHeight: 18 };
  const errorText = { color: theme.colors.statusDanger, fontSize: 13 };
  if (loadError !== null) {
    return <Text style={errorText}>{t('settings.readFailed', { error: loadError })}</Text>;
  }

  if (setting === null || models.isLoading) {
    return <Loading />;
  }

  return (
    <SettingsSection title={t('settings.sectionTitle')}>
      <SettingsSelect<string>
        label={t('settings.modelLabel')}
        hint={t('settings.modelChoiceHint')}
        error={saveError}
        value={choiceValueOf(setting.provider, setting.model)}
        options={optionsOf(models.choices, setting, t)}
        disabled={isSaving}
        onValueChange={save}
      />
      <View style={{ gap: 4 }}>
        {(models.error !== null ?
          <Text style={warningText}>{t('settings.providersFailed', { error: models.error })}</Text> :
          null
        )}
        {(setting.problem !== null ?
          (
            <Text style={warningText}>
              {t('settings.fileProblem', { problem: setting.problem, model: modelLabel(setting.model) })}
            </Text>
          ) :
          null
        )}
        <Text style={mutedText}>
          {t('settings.savedTo', { file: setting.file })}
        </Text>
      </View>
    </SettingsSection>
  );
}
