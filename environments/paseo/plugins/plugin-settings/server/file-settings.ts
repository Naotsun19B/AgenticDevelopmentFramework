// The daemon side of the Provider Status, Command Buttons, Features, Folders and
// Workflow panels: reads and writes their files in the framework's user data
// area. The provider-status, command-buttons, features-panel, multi-root and
// workflow-routing plugins follow the files, so a save here applies there without
// a message between the plugins.

import type { PluginServerContext } from '@getpaseo/plugin/server';

import {
  type CommandButtonsSettingsAnswer,
  type FeaturesPanelSettingsAnswer,
  type FoldersSettingsAnswer,
  type ProviderStatusSettingsAnswer,
  type WorkflowRoutingAnswer,
  commandButtonsSettingsRead,
  commandButtonsSettingsSave,
  featuresPanelSettingsRead,
  featuresPanelSettingsSave,
  foldersSettingsRead,
  foldersSettingsSave,
  providerStatusSettingsRead,
  providerStatusSettingsSave,
  workflowRoutingRead,
  workflowRoutingSave,
} from '../shared/settings-contracts';
import { DEFAULT_COMMAND_BUTTONS_SETTINGS } from '../shared/vendored-modules/command-buttons-settings/settings';
import { DEFAULT_FEATURES_PANEL_SETTINGS } from '../shared/vendored-modules/features-panel-settings/settings';
import { DEFAULT_FOLDERS_SETTINGS } from '../shared/vendored-modules/folders-settings/settings';
import {
  commandButtonsSettingsPath,
  readCommandButtonsSettings,
  writeCommandButtonsSettings,
} from './vendored-modules/command-buttons-settings/store';
import {
  featuresPanelSettingsPath,
  readFeaturesPanelSettings,
  writeFeaturesPanelSettings,
} from './vendored-modules/features-panel-settings/store';
import {
  foldersSettingsPath,
  readFoldersSettings,
  writeFoldersSettings,
} from './vendored-modules/folders-settings/store';
import {
  readSettings,
  settingsPath,
  writeSettings,
} from './vendored-modules/provider-status-settings/settings-store';
import { readRouting, routingPath, writeRouting } from './vendored-modules/workflow-routing/store';

/** The words of a thrown value. */
function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error));
}

/** The provider status settings as the file holds them, with why a save failed. */
function providerStatusAnswer(reason: string | null): ProviderStatusSettingsAnswer {
  return { settings: readSettings(), reason, file: settingsPath() };
}

/**
 * The command buttons settings as the file holds them, with why a save failed.
 * A file that cannot be read answers the defaults the plugin uses meanwhile, and why.
 */
function commandButtonsAnswer(reason: string | null): CommandButtonsSettingsAnswer {
  try {
    return { settings: readCommandButtonsSettings(), reason, file: commandButtonsSettingsPath() };
  } catch (error: unknown) {
    return {
      settings: { ...DEFAULT_COMMAND_BUTTONS_SETTINGS },
      reason: reason ?? messageOf(error),
      file: commandButtonsSettingsPath(),
    };
  }
}

/**
 * The Features settings as the file holds them, with why a save failed. A file
 * that cannot be read answers the defaults the plugin uses meanwhile, and why.
 */
function featuresPanelAnswer(reason: string | null): FeaturesPanelSettingsAnswer {
  try {
    return { settings: readFeaturesPanelSettings(), reason, file: featuresPanelSettingsPath() };
  } catch (error: unknown) {
    return {
      settings: { ...DEFAULT_FEATURES_PANEL_SETTINGS },
      reason: reason ?? messageOf(error),
      file: featuresPanelSettingsPath(),
    };
  }
}

/**
 * The Folders settings as the file holds them, with why a save failed. A file that
 * cannot be read answers the defaults the plugin uses meanwhile, and why.
 */
function foldersAnswer(reason: string | null): FoldersSettingsAnswer {
  try {
    return { settings: readFoldersSettings(), reason, file: foldersSettingsPath() };
  } catch (error: unknown) {
    return {
      settings: { ...DEFAULT_FOLDERS_SETTINGS },
      reason: reason ?? messageOf(error),
      file: foldersSettingsPath(),
    };
  }
}

/** The workflow routing as the file holds it, or why it cannot be read, with why a save failed. */
function workflowRoutingAnswer(reason: string | null): WorkflowRoutingAnswer {
  try {
    return { routing: readRouting(), reason, file: routingPath() };
  } catch (error: unknown) {
    return { routing: null, reason: reason ?? messageOf(error), file: routingPath() };
  }
}

/** Serves the RPCs of the panels backed by a settings file. */
export function registerFileSettings(server: PluginServerContext): void {
  server.handle(providerStatusSettingsRead, () => providerStatusAnswer(null));
  server.handle(providerStatusSettingsSave, (settings) => {
    try {
      writeSettings(settings);
    } catch (error: unknown) {
      return providerStatusAnswer(messageOf(error));
    }

    return providerStatusAnswer(null);
  });

  server.handle(commandButtonsSettingsRead, () => commandButtonsAnswer(null));
  server.handle(commandButtonsSettingsSave, (settings) => {
    try {
      return { settings: writeCommandButtonsSettings(settings), reason: null, file: commandButtonsSettingsPath() };
    } catch (error: unknown) {
      return commandButtonsAnswer(messageOf(error));
    }
  });

  server.handle(featuresPanelSettingsRead, () => featuresPanelAnswer(null));
  server.handle(featuresPanelSettingsSave, (settings) => {
    try {
      return {
        settings: writeFeaturesPanelSettings(settings),
        reason: null,
        file: featuresPanelSettingsPath(),
      };
    } catch (error: unknown) {
      return featuresPanelAnswer(messageOf(error));
    }
  });

  server.handle(foldersSettingsRead, () => foldersAnswer(null));
  server.handle(foldersSettingsSave, (settings) => {
    try {
      return { settings: writeFoldersSettings(settings), reason: null, file: foldersSettingsPath() };
    } catch (error: unknown) {
      return foldersAnswer(messageOf(error));
    }
  });

  server.handle(workflowRoutingRead, () => workflowRoutingAnswer(null));
  server.handle(workflowRoutingSave, (routing) => {
    try {
      return { routing: writeRouting(routing), reason: null, file: routingPath() };
    } catch (error: unknown) {
      return workflowRoutingAnswer(messageOf(error));
    }
  });
}
