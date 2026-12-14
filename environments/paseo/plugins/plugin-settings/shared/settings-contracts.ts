// The RPCs of the panels whose settings live in a file of the framework's user
// data area: Provider Status (config/provider-status.json), Command Buttons
// (config/command-buttons.json), Features (config/features-panel.json), Folders
// (config/folders.json), New Chat (config/new-chat-defaults.json) and Workflow
// (config/workflow-routing.json).
// The daemon side reads and writes the files; the plugins that act on the
// settings follow the files themselves.

import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

import type { CommandButtonsSettings } from './vendored-modules/command-buttons-settings/settings';
import {
  DOCUMENT_OPENINGS,
  type FeaturesPanelSettings,
} from './vendored-modules/features-panel-settings/settings';
import type { FoldersSettings } from './vendored-modules/folders-settings/settings';
import type { NewChatDefault } from './vendored-modules/new-chat-defaults/settings';
import type { ProviderStatusSettings } from './vendored-modules/provider-status-settings/settings';
import type { WorkflowRouting } from './vendored-modules/workflow-routing/routing';

/** The provider status settings as they cross the wire. */
const PROVIDER_STATUS_SETTINGS = z.object({
  showClaudeFableWeekly: z.boolean(),
  showCopilotInline: z.boolean().optional(),
  updates: z.record(z.string(), z.object({
    shouldNotify: z.boolean(),
    shouldAutoUpdate: z.boolean(),
  })).optional(),
});

/** What a read or a save of the provider status settings answers. */
export interface ProviderStatusSettingsAnswer {
  /** The settings in effect: as saved, or as the file holds when a save failed. */
  settings: ProviderStatusSettings;

  /** Why the save failed; null when it succeeded or the call was a read. */
  reason: string | null;

  /** The settings file's absolute path. */
  file: string;
}

/** The provider status answer as it crosses the wire. */
const PROVIDER_STATUS_ANSWER = z.object({
  settings: PROVIDER_STATUS_SETTINGS,
  reason: z.string().nullable(),
  file: z.string(),
});

/** Reads the provider status settings. */
export const providerStatusSettingsRead = defineRpc({
  name: 'plugin-settings.provider-status.read',
  input: z.object({}),
  output: PROVIDER_STATUS_ANSWER,
});

/** Saves the provider status settings, keeping the file's other keys. */
export const providerStatusSettingsSave = defineRpc({
  name: 'plugin-settings.provider-status.save',
  input: PROVIDER_STATUS_SETTINGS,
  output: PROVIDER_STATUS_ANSWER,
});

/** The command buttons settings as they cross the wire; the daemon checks the range itself. */
const COMMAND_BUTTONS_SETTINGS = z.object({
  confirmSeconds: z.number().int(),
});

/** What a read or a save of the command buttons settings answers. */
export interface CommandButtonsSettingsAnswer {
  /** The settings in effect: as saved, or as the file holds when a save failed. */
  settings: CommandButtonsSettings;

  /** Why the read or the save failed; null when it succeeded. */
  reason: string | null;

  /** The settings file's absolute path. */
  file: string;
}

/** The command buttons answer as it crosses the wire. */
const COMMAND_BUTTONS_ANSWER = z.object({
  settings: COMMAND_BUTTONS_SETTINGS,
  reason: z.string().nullable(),
  file: z.string(),
});

/** Reads the command buttons settings. */
export const commandButtonsSettingsRead = defineRpc({
  name: 'plugin-settings.command-buttons.read',
  input: z.object({}),
  output: COMMAND_BUTTONS_ANSWER,
});

/** Saves the command buttons settings, keeping the file's other keys. */
export const commandButtonsSettingsSave = defineRpc({
  name: 'plugin-settings.command-buttons.save',
  input: COMMAND_BUTTONS_SETTINGS,
  output: COMMAND_BUTTONS_ANSWER,
});

/** The Features settings as they cross the wire. */
const FEATURES_PANEL_SETTINGS = z.object({
  documentOpening: z.enum(DOCUMENT_OPENINGS),
});

/** What a read or a save of the Features settings answers. */
export interface FeaturesPanelSettingsAnswer {
  /** The settings in effect: as saved, or as the file holds when a save failed. */
  settings: FeaturesPanelSettings;

  /** Why the read or the save failed; null when it succeeded. */
  reason: string | null;

  /** The settings file's absolute path. */
  file: string;
}

/** The Features answer as it crosses the wire. */
const FEATURES_PANEL_ANSWER = z.object({
  settings: FEATURES_PANEL_SETTINGS,
  reason: z.string().nullable(),
  file: z.string(),
});

/** Reads the Features settings. */
export const featuresPanelSettingsRead = defineRpc({
  name: 'plugin-settings.features-panel.read',
  input: z.object({}),
  output: FEATURES_PANEL_ANSWER,
});

/** Saves the Features settings, keeping the file's other keys. */
export const featuresPanelSettingsSave = defineRpc({
  name: 'plugin-settings.features-panel.save',
  input: FEATURES_PANEL_SETTINGS,
  output: FEATURES_PANEL_ANSWER,
});

/** The Folders settings as they cross the wire; the daemon checks the ranges itself. */
const FOLDERS_SETTINGS = z.object({
  markSize: z.number().int(),
  markOverhang: z.number().int(),
});

/** What a read or a save of the Folders settings answers. */
export interface FoldersSettingsAnswer {
  /** The settings in effect: as saved, or as the file holds when a save failed. */
  settings: FoldersSettings;

  /** Why the read or the save failed; null when it succeeded. */
  reason: string | null;

  /** The settings file's absolute path. */
  file: string;
}

/** The Folders answer as it crosses the wire. */
const FOLDERS_ANSWER = z.object({
  settings: FOLDERS_SETTINGS,
  reason: z.string().nullable(),
  file: z.string(),
});

/** Reads the Folders settings. */
export const foldersSettingsRead = defineRpc({
  name: 'plugin-settings.folders.read',
  input: z.object({}),
  output: FOLDERS_ANSWER,
});

/** Saves the Folders settings, keeping the file's other keys. */
export const foldersSettingsSave = defineRpc({
  name: 'plugin-settings.folders.save',
  input: FOLDERS_SETTINGS,
  output: FOLDERS_ANSWER,
});

/** One provider's new-chat choice as it crosses the wire. */
const NEW_CHAT_DEFAULT = z.object({
  modeId: z.string().min(1).max(128).nullable(),
  thinkingOptionId: z.string().min(1).max(128).nullable(),
});

/** What a read or a save of the new-chat choices answers. */
export interface NewChatDefaultsAnswer {
  /** The choice in effect for each provider asked about; null when the file cannot be read. */
  defaults: Record<string, NewChatDefault> | null;

  /** Why the read or the save failed; null when it succeeded. */
  reason: string | null;

  /** The settings file's absolute path. */
  file: string;
}

/** The new-chat answer as it crosses the wire. */
const NEW_CHAT_DEFAULTS_ANSWER = z.object({
  defaults: z.record(z.string(), NEW_CHAT_DEFAULT).nullable(),
  reason: z.string().nullable(),
  file: z.string(),
});

/** The providers a call asks about: the ones the panel shows. */
const SHOWN_PROVIDERS = z.array(z.string().min(1).max(128));

/** Reads the mode and effort a new chat of each provider starts with. */
export const newChatDefaultsRead = defineRpc({
  name: 'plugin-settings.new-chat-defaults.read',
  input: z.object({ providers: SHOWN_PROVIDERS }),
  output: NEW_CHAT_DEFAULTS_ANSWER,
});

/** Saves one provider's choice, keeping the other providers and the file's other keys. */
export const newChatDefaultSave = defineRpc({
  name: 'plugin-settings.new-chat-defaults.save',
  input: z.object({
    providers: SHOWN_PROVIDERS,
    provider: z.string().min(1).max(128),
    choice: NEW_CHAT_DEFAULT,
  }),
  output: NEW_CHAT_DEFAULTS_ANSWER,
});

/** One step's target as it crosses the wire. */
const STEP_TARGET = z.object({
  provider: z.string().min(1).max(128),
  model: z.string().min(1).max(128),
});

/** The workflow routing as it crosses the wire. */
const WORKFLOW_ROUTING = z.object({
  steps: z.record(z.string(), STEP_TARGET),
});

/** What a read or a save of the workflow routing answers. */
export interface WorkflowRoutingAnswer {
  /** The routing in effect: as saved, or as the file holds when a save failed; null when the file cannot be read. */
  routing: WorkflowRouting | null;

  /** Why the read or the save failed; null when it succeeded. */
  reason: string | null;

  /** The routing file's absolute path. */
  file: string;
}

/** The workflow routing answer as it crosses the wire. */
const WORKFLOW_ROUTING_ANSWER = z.object({
  routing: WORKFLOW_ROUTING.nullable(),
  reason: z.string().nullable(),
  file: z.string(),
});

/** Reads the model each workflow skill runs on. */
export const workflowRoutingRead = defineRpc({
  name: 'plugin-settings.workflow-routing.read',
  input: z.object({}),
  output: WORKFLOW_ROUTING_ANSWER,
});

/** Replaces the model each workflow skill runs on, keeping the file's other keys. */
export const workflowRoutingSave = defineRpc({
  name: 'plugin-settings.workflow-routing.save',
  input: WORKFLOW_ROUTING,
  output: WORKFLOW_ROUTING_ANSWER,
});
