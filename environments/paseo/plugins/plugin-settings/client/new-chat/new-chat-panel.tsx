// The New Chat panel of Plugin Settings: the permission mode and effort a new
// chat starts with, for each provider enabled and usable in Paseo. The daemon side saves
// the choices into the framework's user data area
// (config/new-chat-defaults.json), which the new-chat-defaults plugin and the
// other plugins that start chats read at each start.

import { usePaseo, useRpc, useTranslation } from '@getpaseo/plugin/client';
import { Loading, SettingsSection, SettingsSelect } from '@getpaseo/plugin/client/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { Text, View } from 'react-native';

import {
  type NewChatDefaultsAnswer,
  newChatDefaultSave,
  newChatDefaultsRead,
} from '../../shared/settings-contracts';
import type { NewChatDefault } from '../../shared/vendored-modules/new-chat-defaults/settings';
import type { PanelProps } from '../panel-props';
import { type Translate, messages } from './translations';

/** The query the providers with their modes and efforts are cached under. */
const PROVIDERS_QUERY_KEY = ['plugin-settings', 'new-chat-providers'] as const;

/** The query the choices are cached under, followed by the providers asked about. */
const DEFAULTS_QUERY_KEY = ['plugin-settings', 'new-chat-defaults'] as const;

/** The select's value that leaves the setting to Paseo; no mode or effort has an empty ID. */
const LEAVE_TO_PASEO = '';

/** The text size of the notes. */
const NOTE_FONT_SIZE = 12;

/** A mode or an effort a provider offers. */
interface Choice {
  // The provider's ID of it.
  id: string;

  // Its name on screen.
  label: string;
}

/** One provider and what its new chats can start with. */
interface ProviderChoices {
  // The provider's ID.
  provider: string;

  // The provider's name on screen.
  label: string;

  // The permission modes it offers.
  modes: readonly Choice[];

  // The efforts any of its models offers.
  efforts: readonly Choice[];
}

/** The message of a failed call. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/**
 * The efforts any of the models offers, each once. The models' lists differ, so
 * the longest comes first: its order is the one the others are added to.
 */
function effortsOf(models: readonly { thinkingOptions?: readonly Choice[] }[]): Choice[] {
  const lists = models.map((model) => model.thinkingOptions ?? []);
  lists.sort((first, second) => second.length - first.length);

  const efforts = new Map<string, Choice>();
  for (const { id, label } of lists.flat()) {
    if (!efforts.has(id)) {
      efforts.set(id, { id, label });
    }
  }

  return [...efforts.values()];
}

/** The select's options: leave it to Paseo, every offered choice, and the saved one if it is not offered. */
function optionsOf(
  choices: readonly Choice[],
  savedId: string | null,
  t: Translate,
): { label: string; value: string }[] {
  const options = [
    { label: t('settings.leaveToPaseo'), value: LEAVE_TO_PASEO },
    ...choices.map((choice) => ({ label: choice.label, value: choice.id })),
  ];
  if (savedId !== null && !choices.some((choice) => choice.id === savedId)) {
    options.push({ label: t('settings.unlistedOption', { id: savedId }), value: savedId });
  }

  return options;
}

/** The ID a select's value names, or null for the value that leaves the setting to Paseo. */
function idOfValue(value: string): string | null {
  return (value === LEAVE_TO_PASEO ? null : value);
}

/** One provider's section: the mode and the effort of its new chats. */
function ProviderSection({ choices, saved, isDisabled, onChange }: {
  // The provider and what it offers.
  choices: ProviderChoices;

  // The choice in effect.
  saved: NewChatDefault;

  // Whether the selects ignore presses.
  isDisabled: boolean;

  // Saves the provider's new choice.
  onChange: (choice: NewChatDefault) => void;
}): ReactElement {
  const { t } = useTranslation(messages);
  return (
    <SettingsSection title={choices.label}>
      <SettingsSelect<string>
        label={t('settings.modeLabel')}
        value={saved.modeId ?? LEAVE_TO_PASEO}
        options={optionsOf(choices.modes, saved.modeId, t)}
        disabled={isDisabled}
        onValueChange={(value) => onChange({ ...saved, modeId: idOfValue(value) })}
      />
      <SettingsSelect<string>
        label={t('settings.effortLabel')}
        hint={t('settings.effortHint')}
        value={saved.thinkingOptionId ?? LEAVE_TO_PASEO}
        options={optionsOf(choices.efforts, saved.thinkingOptionId, t)}
        disabled={isDisabled}
        onValueChange={(value) => onChange({ ...saved, thinkingOptionId: idOfValue(value) })}
      />
    </SettingsSection>
  );
}

/** The panel: the mode and effort of each usable provider's new chats. */
export function NewChatPanel({ theme }: PanelProps): ReactElement {
  const { t } = useTranslation(messages);
  const paseo = usePaseo();
  const readDefaults = useRpc(newChatDefaultsRead);
  const saveDefault = useRpc(newChatDefaultSave);
  const queryClient = useQueryClient();
  const providersQuery = useQuery({
    queryKey: PROVIDERS_QUERY_KEY,
    queryFn: async (): Promise<ProviderChoices[]> => {
      const snapshot = await paseo.providers.snapshot();

      // A provider whose CLI is not installed still counts as enabled, and only its status tells. One that
      // is loading or failed for now is kept, so its section does not come and go.
      return snapshot.entries
        .filter((entry) => entry.enabled !== false && entry.status !== 'unavailable')
        .map((entry) => ({
          provider: entry.provider,
          label: entry.label ?? entry.provider,
          modes: (entry.modes ?? []).map(({ id, label }) => ({ id, label })),
          efforts: effortsOf((entry.models ?? []).filter((model) => model.isSelectable !== false)),
        }));
    },
  });
  const providers = (providersQuery.data ?? []).map((choices) => choices.provider);
  const defaultsQueryKey = [...DEFAULTS_QUERY_KEY, providers];
  const defaultsQuery = useQuery({
    queryKey: defaultsQueryKey,
    queryFn: () => readDefaults({ providers }),
    enabled: providersQuery.data !== undefined,
  });
  const [isSaving, setIsSaving] = useState(false);

  // Why the last save failed; null when it succeeded.
  const [saveFailure, setSaveFailure] = useState<string | null>(null);

  const mutedText = { color: theme.colors.foregroundMuted, fontSize: NOTE_FONT_SIZE };
  const dangerText = { color: theme.colors.statusDanger, fontSize: NOTE_FONT_SIZE };
  if (providersQuery.data === undefined && providersQuery.error !== null) {
    return <Text style={dangerText}>{t('settings.providersFailed', { error: messageOf(providersQuery.error) })}</Text>;
  }

  const answer = defaultsQuery.data;
  if (providersQuery.data === undefined || answer === undefined) {
    return (
      defaultsQuery.error === null ?
      <Loading /> :
      <Text style={dangerText}>{t('settings.readFailed', { error: messageOf(defaultsQuery.error) })}</Text>
    );
  }

  const save = (provider: string, choice: NewChatDefault): void => {
    setIsSaving(true);
    setSaveFailure(null);
    saveDefault({ providers, provider, choice }).then(
      (saved: NewChatDefaultsAnswer) => {
        queryClient.setQueryData(defaultsQueryKey, saved);
        setSaveFailure(saved.reason);
        setIsSaving(false);
      },
      (error: unknown) => {
        setSaveFailure(messageOf(error));
        setIsSaving(false);
      },
    );
  };

  const { defaults } = answer;
  return (
    <View style={{ gap: 16 }}>
      <Text style={mutedText}>{t('settings.intro')}</Text>
      {(providers.length === 0 ? <Text style={mutedText}>{t('settings.noProviders')}</Text> : null)}
      {(
        defaults === null ?
        <Text style={dangerText}>{t('settings.readFailed', { error: answer.reason ?? '' })}</Text> :
        providersQuery.data.map((choices) => {
          const saved = defaults[choices.provider];
          return (
            saved === undefined ?
            null :
            <ProviderSection
              key={choices.provider}
              choices={choices}
              saved={saved}
              isDisabled={isSaving}
              onChange={(choice) => save(choices.provider, choice)}
            />
          );
        })
      )}
      {(saveFailure === null ? null : <Text style={dangerText}>{t('settings.saveFailed', { error: saveFailure })}</Text>)}
      <Text style={mutedText} selectable={true}>{t('settings.savedTo', { file: answer.file })}</Text>
    </View>
  );
}
