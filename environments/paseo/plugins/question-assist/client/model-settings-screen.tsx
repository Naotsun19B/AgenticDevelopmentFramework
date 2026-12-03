// The plugin's tab under Settings > Plugins: which model writes the AI
// explanation and answers the follow-up questions. The choice is kept by the
// daemon side in the framework's user data area (config/question-assist.json),
// not in Paseo, so the question-assist Mod in Claude Code uses the same model;
// this tab only reads and writes that file. Every call reads the file again, so
// a change applies at once.

import type { PluginClientContext, PluginSurfaceProps } from '@getpaseo/plugin/client';
import {
  Loading,
  ScrollView,
  SettingsAction,
  SettingsInput,
  SettingsSection,
  SettingsSelect,
} from '@getpaseo/plugin/client/ui';
import { type ReactElement, useEffect, useState } from 'react';
import { Text, View } from 'react-native';

import { modelSettingRead, modelSettingSave, type ModelSettingState } from '../shared/contracts';
import {
  isModelAlias,
  MAX_MODEL_NAME_LENGTH,
  MODEL_ALIASES,
  modelLabel,
  normalizeModelName,
  type ModelAlias,
} from './vendored-modules/question-assist/model-setting';

/** The select's value for a full model ID typed by hand. */
const CUSTOM_CHOICE = 'custom';

/** What the select offers: one of the aliases, or a typed model ID. */
type ModelChoice = ModelAlias | typeof CUSTOM_CHOICE;

/** The select's options, aliases first. */
const CHOICE_OPTIONS: readonly { label: string; value: ModelChoice }[] = [
  ...MODEL_ALIASES.map((alias) => ({ label: `${modelLabel(alias)} (${alias})`, value: alias })),
  { label: 'Another model ID', value: CUSTOM_CHOICE },
];

/** The hint under the model select. */
const CHOICE_HINT = (
  'Used by the AI explanation and the questions you type about an AskUserQuestion, here and in the ' +
  'question-assist pane of Claude Code. An alias uses the newest model of that family.'
);

/** The hint under the model ID field. */
const MODEL_ID_HINT = (
  'A full model ID, such as claude-sonnet-4-5-20250929. A model the CLI does not know fails when it is ' +
  'called, with the reason shown there.'
);

/** What the save refuses a typed model ID for. */
const MODEL_ID_RULE = (
  'Enter a model ID of letters, digits and . _ : @ / [ ] -, starting with a letter or digit, ' +
  `within ${MAX_MODEL_NAME_LENGTH} characters.`
);

/** The message of a failed call. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** Makes the settings tab, which reads and saves the setting through `client`. */
export function modelSettingsScreenOf(client: PluginClientContext): (props: PluginSurfaceProps) => ReactElement {
  return function QuestionAssistSettingsScreen({ theme, layout }: PluginSurfaceProps): ReactElement {
    const [setting, setSetting] = useState<ModelSettingState | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [isSaving, setIsSaving] = useState(false);
    const [isCustomPicked, setIsCustomPicked] = useState(false);
    const [typedModel, setTypedModel] = useState('');

    useEffect(() => {
      let isCurrent = true;
      client.rpc(modelSettingRead, {}).then(
        (state) => {
          if (isCurrent) {
            setSetting(state);
            setTypedModel((isModelAlias(state.model) ? '' : state.model));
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

    const save = (model: string): void => {
      setIsSaving(true);
      setSaveError(null);
      client.rpc(modelSettingSave, { model }).then(
        (state) => {
          setSetting(state);
          setIsSaving(false);
        },
        (error: unknown) => {
          setSaveError(`Could not save: ${messageOf(error)}`);
          setIsSaving(false);
        },
      );
    };

    const saveTypedModel = (): void => {
      const model = normalizeModelName(typedModel);
      if (model === undefined) {
        setSaveError(MODEL_ID_RULE);
        return;
      }

      save(model);
    };

    const mutedText = { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 };
    const warningText = { color: theme.colors.statusWarning, fontSize: 12, lineHeight: 18 };
    const errorText = { color: theme.colors.statusDanger, fontSize: 13 };
    let body: ReactElement;
    if (loadError !== null) {
      body = <Text style={errorText}>{`Could not read the setting: ${loadError}`}</Text>;
    } else if (setting === null) {
      body = <Loading />;
    } else {
      const choice: ModelChoice = (
        isCustomPicked || !isModelAlias(setting.model) ?
        CUSTOM_CHOICE :
        setting.model
      );
      body = (
        <SettingsSection title='Model'>
          <SettingsSelect<ModelChoice>
            label='Model for explanations and follow-up questions'
            hint={CHOICE_HINT}
            error={(choice === CUSTOM_CHOICE ? null : saveError)}
            value={choice}
            options={CHOICE_OPTIONS}
            disabled={isSaving}
            onValueChange={(value) => {
              if (value === CUSTOM_CHOICE) {
                setIsCustomPicked(true);
                setSaveError(null);
                return;
              }

              setIsCustomPicked(false);
              save(value);
            }}
          />
          {(choice === CUSTOM_CHOICE ?
            (
              <>
                <SettingsInput
                  label='Model ID'
                  hint={MODEL_ID_HINT}
                  initialValue={typedModel}
                  placeholder='claude-sonnet-4-5-20250929'
                  disabled={isSaving}
                  onChangeText={setTypedModel}
                />
                <SettingsAction
                  label={`In use: ${modelLabel(setting.model)}`}
                  error={saveError}
                  actionLabel='Save'
                  disabled={isSaving}
                  onPress={saveTypedModel}
                />
              </>
            ) :
            null
          )}
          <View style={{ gap: 4 }}>
            {(setting.problem !== null ?
              (
                <Text style={warningText}>
                  {`The setting file could not be used: ${setting.problem} ` +
                    `${modelLabel(setting.model)} is used until it is fixed.`}
                </Text>
              ) :
              null
            )}
            <Text style={mutedText}>
              {`Saved to ${setting.file}. Each call reads it again, so a change applies at once.`}
            </Text>
          </View>
        </SettingsSection>
      );
    }

    return (
      <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
        <View style={{ padding: (layout.compact ? 16 : 24), gap: 16 }}>{body}</View>
      </ScrollView>
    );
  };
}
