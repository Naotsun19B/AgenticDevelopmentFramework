import { hostname } from 'node:os';

import type { PluginServerContext } from '@getpaseo/plugin/server';

import { startUpdateChat } from './server/update-chat';
import {
  clearState,
  isStalled,
  readSettings,
  readState,
  requestCancel,
  writeState,
} from './server/update-state';
import { cancelUpdate, readUpdate, startUpdate, type UpdateStatus } from './shared/contracts';

function currentStatus(): UpdateStatus {
  const state = readState();
  return {
    isAvailable: process.platform === 'win32' && readSettings() !== null,
    deviceName: hostname(),
    state,
    isStalled: isStalled(state),
  };
}

/** Serves the app. A start outlives the request that made it, so it uses the plugin's own client. */
export default function contribute(server: PluginServerContext): () => void {
  // The start under way, shared by presses that arrive before its state is written.
  let pendingStart: Promise<void> | undefined;

  async function start(version: string): Promise<void> {
    const settings = readSettings();
    if (settings === null || process.platform !== 'win32') {
      throw new Error('PASEO_UPDATER_NOT_SET_UP');
    }

    const state = readState();
    const isUnderWay = state !== null && ['preparing', 'waiting', 'switching'].includes(state.phase);
    if (isUnderWay && !isStalled(state)) {
      return;
    }

    const agentId = (settings.isRehearsal ? null : await startUpdateChat(server.paseo, settings.repository, version));
    writeState({ phase: 'preparing', version, agentId, message: '' });
  }

  server.handle(readUpdate, () => currentStatus());

  server.handle(startUpdate, async ({ version }) => {
    pendingStart ??= start(version).finally(() => { pendingStart = undefined; });
    await pendingStart;
    return currentStatus();
  });

  server.handle(cancelUpdate, () => {
    const state = readState();
    if (state === null) {
      return currentStatus();
    }

    if (state.phase === 'switching' && !isStalled(state)) {
      throw new Error('PASEO_UPDATER_SWITCHING');
    }

    if (state.phase === 'waiting' && !isStalled(state)) {
      requestCancel();
    } else if (state.phase === 'preparing') {
      writeState({ ...state, phase: 'cancelled' });
    } else {
      clearState();
    }

    return currentStatus();
  });

  return () => {};
}
