// The daemon side of the settings tab: reads and writes the model setting of the
// explanation and follow-up questions. The file is the framework's, not
// Paseo's: the question-assist Mod in Claude Code reads the same file, so the
// choice made here applies there too.

import type { PluginServerContext } from '@getpaseo/plugin/server';

import { modelSettingRead, modelSettingSave, type ModelSettingState } from '../shared/contracts';
import {
  readStoredModelSetting,
  writeStoredModelSetting,
  type StoredModelSetting,
} from './vendored-modules/question-background/model-setting-file';

/** The setting in the shape the settings screen takes. */
function toState(setting: Readonly<StoredModelSetting>): ModelSettingState {
  return {
    model: setting.model,
    isDefault: setting.isDefault,
    problem: setting.problem ?? null,
    file: setting.file,
  };
}

/** Serves the settings tab's two RPCs. */
export function registerModelSetting(server: PluginServerContext): void {
  server.handle(modelSettingRead, () => toState(readStoredModelSetting()));
  server.handle(modelSettingSave, ({ model }) => toState(writeStoredModelSetting(model)));
}
