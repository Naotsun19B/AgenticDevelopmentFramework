import { hostname } from 'node:os';

import type { PluginServerContext } from '@getpaseo/plugin/server';

import { type ReleaseWatch, watchReleases } from './server/release-watch';
import { chosenProvider, providerChoices, startUpdateChat } from './server/update-chat';
import {
  clearState,
  isStalled,
  readDismissedOffer,
  readSettings,
  readState,
  requestCancel,
  writeDismissedOffer,
  writeProvider,
  writeState,
} from './server/update-state';
import {
  cancelUpdate,
  chooseProvider,
  dismissOffer,
  readUpdate,
  startUpdate,
  type UpdateStatus,
} from './shared/contracts';

/** Whether this daemon can run a checked update at all. */
function isSetUp(): boolean {
  return process.platform === 'win32' && readSettings() !== null;
}

async function statusWith(paseo: PluginServerContext['paseo'], releases: ReleaseWatch): Promise<UpdateStatus> {
  const state = readState();
  const isAvailable = isSetUp();
  const settings = readSettings();
  const newVersion = settings?.rehearsedOffer ?? releases.offeredVersion();
  const offer = (isAvailable && newVersion !== readDismissedOffer() ? newVersion : null);
  const choices = (offer === null ? [] : await providerChoices(paseo));
  return {
    isAvailable,
    deviceName: hostname(),
    state,
    offer,
    providers: choices.map(({ id, label }) => ({ id, label })),
    provider: chosenProvider(choices, settings?.provider ?? null)?.id ?? null,
    isStalled: isStalled(state),
  };
}

/** Serves the app. A start outlives the request that made it, so it uses the plugin's own client. */
export default function contribute(server: PluginServerContext): () => void {
  const releases = watchReleases(isSetUp);
  const currentStatus = (): Promise<UpdateStatus> => statusWith(server.paseo, releases);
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

    const agentId = await startUpdateChat(server.paseo, settings, version);
    writeState({ phase: 'preparing', version, agentId, message: '' });
  }

  server.handle(readUpdate, () => currentStatus());

  server.handle(startUpdate, async ({ version }) => {
    pendingStart ??= start(version).finally(() => { pendingStart = undefined; });
    await pendingStart;
    return currentStatus();
  });

  server.handle(chooseProvider, ({ provider }) => {
    if (!isSetUp()) {
      throw new Error('PASEO_UPDATER_NOT_SET_UP');
    }

    writeProvider(provider);
    return currentStatus();
  });

  server.handle(dismissOffer, ({ version }) => {
    writeDismissedOffer(version);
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

  return () => { releases.stop(); };
}
