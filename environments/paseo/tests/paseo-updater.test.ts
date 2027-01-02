import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { EN_MESSAGES } from '../plugins/paseo-updater/client/locales/en';
import { JA_MESSAGES } from '../plugins/paseo-updater/client/locales/ja';
import { interceptUpdateNotice, offeredVersion } from '../plugins/paseo-updater/client/update-notice';
import { createUpdateStore, offerToShow } from '../plugins/paseo-updater/client/update-store';
import { installableVersion, isNewer } from '../plugins/paseo-updater/server/release-watch';
import type * as UpdateChat from '../plugins/paseo-updater/server/update-chat';
import type { UpdateStatus } from '../plugins/paseo-updater/shared/contracts';

/** The tool that writes the plugins as the deploy generates them. */
const LAY_OUT_TOOL = fileURLToPath(new URL('../tools/lay_out_plugins.py', import.meta.url));

// The scratch folder holding the generated plugins.
let scratchRoot = '';

// This module imports what the deploy copies into vendored-modules, so the generated plugin is loaded.
let updateChat: typeof UpdateChat;

before(async () => {
  scratchRoot = mkdtempSync(path.join(tmpdir(), 'adf-paseo-updater-'));
  execFileSync(process.env.ADF_TEST_PYTHON || 'python', [LAY_OUT_TOOL, scratchRoot], { stdio: 'inherit' });
  const modulePath = path.join(scratchRoot, 'paseo-updater', 'server', 'update-chat.ts');
  updateChat = await import(pathToFileURL(modulePath).href);
});

after(() => {
  rmSync(scratchRoot, { recursive: true, force: true });
});

/** The little of the browser's event classes that the interception looks at. */
class FakeElement {
  private readonly buttonId: string;
  private readonly noticeText: string;

  constructor(buttonId: string, noticeText: string) {
    this.buttonId = buttonId;
    this.noticeText = noticeText;
  }

  closest(selector: string): { closest: () => { textContent: string } } | null {
    const notice = { textContent: this.noticeText };
    return (selector.includes(`"${this.buttonId}"`) ? { closest: () => notice } : null);
  }
}

class FakeEvent extends Event {
  isStopped = false;
  private readonly pressed: FakeElement;

  constructor(type: string, pressed: FakeElement) {
    super(type, { cancelable: true });
    this.pressed = pressed;
  }

  override get target(): EventTarget {
    return this.pressed as unknown as EventTarget;
  }

  override stopImmediatePropagation(): void {
    this.isStopped = true;
  }
}

class FakeKeyboardEvent extends FakeEvent {
  readonly key: string;
  readonly repeat: boolean;

  constructor(type: string, pressed: FakeElement, key: string, repeat = false) {
    super(type, pressed);
    this.key = key;
    this.repeat = repeat;
  }
}

Object.assign(globalThis, { Element: FakeElement, KeyboardEvent: FakeKeyboardEvent });

const INSTALL = 'update-callout-action-1';
const OFFER = 'Update availablev1.2.3 is ready to install.What\'s new';

/** A window whose listeners are called directly, since Node's event targets set `target` themselves. */
function fakeWindow() {
  const listeners = new Map<string, (event: Event) => void>();
  return {
    window: {
      addEventListener: (name: string, listener: (event: Event) => void) => { listeners.set(name, listener); },
      removeEventListener: (name: string) => { listeners.delete(name); },
    } as unknown as Window,
    dispatch(event: FakeEvent) {
      listeners.get(event.type)?.(event);
      return event;
    },
    listeners,
  };
}

test('a press of the install button is taken over as a whole and starts one update', () => {
  const { window, dispatch, listeners } = fakeWindow();
  const versions: string[] = [];
  const remove = interceptUpdateNotice(window, () => true, (version) => versions.push(version));
  const button = new FakeElement(INSTALL, OFFER);
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
    assert.ok(dispatch(new FakeEvent(type, button)).isStopped, type);
  }

  assert.deepEqual(versions, ['1.2.3']);
  assert.ok(dispatch(new FakeKeyboardEvent('keydown', button, 'Enter')).isStopped);
  assert.ok(dispatch(new FakeKeyboardEvent('keydown', button, 'Enter', true)).isStopped);
  assert.deepEqual(versions, ['1.2.3', '1.2.3']);
  remove();
  assert.equal(listeners.size, 0);
});

test('everything else reaches Paseo', () => {
  const { window, dispatch } = fakeWindow();
  let canTakeOver = true;
  interceptUpdateNotice(window, () => canTakeOver, () => assert.fail('nothing may start'));
  const button = new FakeElement(INSTALL, OFFER);
  assert.ok(!dispatch(new FakeKeyboardEvent('keydown', button, 'Tab')).isStopped);
  assert.ok(!dispatch(new FakeEvent('click', new FakeElement('update-callout-action-0', OFFER))).isStopped);
  assert.ok(!dispatch(new FakeEvent('click', new FakeElement(INSTALL, 'Update failed. Retry'))).isStopped);
  canTakeOver = false;
  assert.ok(!dispatch(new FakeEvent('click', button)).isStopped);
});

test('the offered version is read from the notice in any language', () => {
  assert.equal(offeredVersion('アップデートv0.24.0-nightly.3をインストールできます'), '0.24.0-nightly.3');
  assert.equal(offeredVersion('Actualización disponiblev0.23.3está listo'), '0.23.3');
  assert.equal(offeredVersion('Update availablev0.23.3 is ready.Updating stops agents.'), '0.23.3');
});

test('a second press while the first is being carried out is ignored', async () => {
  const status: UpdateStatus = {
    isAvailable: true,
    deviceName: 'pc',
    state: null,
    offer: null,
    providers: [],
    provider: null,
    isStalled: false,
  };
  let startCount = 0;
  const store = createUpdateStore({
    read: async () => status,
    start: async () => {
      startCount += 1;
      return status;
    },
    cancel: async () => { throw new Error('PASEO_UPDATER_SWITCHING'); },
    dismiss: async () => status,
    choose: async () => status,
  });
  await Promise.all([store.start('1.2.3'), store.start('1.2.3')]);
  assert.equal(startCount, 1);
  await store.cancel();
  assert.equal(store.getSnapshot().failure, 'PASEO_UPDATER_SWITCHING');
  store.stop();
});

test('only a newer stable release with all its Windows files is offered', () => {
  assert.ok(isNewer('0.24.0', '0.23.3'));
  assert.ok(isNewer('0.23.10', '0.23.9'));
  assert.ok(isNewer('0.24.0', '0.24.0-nightly.3'));
  assert.ok(!isNewer('0.23.3', '0.23.3'));
  assert.ok(!isNewer('0.23.9', '0.24.0-nightly.1'));
  const names = ['Paseo-Setup-1.2.3-x64.exe', 'Paseo-Setup-1.2.3-x64.zip', 'SHA256SUMS-desktop-windows.txt'];
  const assets = names.map((name) => ({ name }));
  assert.equal(installableVersion({ tag_name: 'v1.2.3', assets }), '1.2.3');
  assert.equal(installableVersion({ tag_name: 'v1.2.3', assets: assets.slice(1) }), null);
  assert.equal(installableVersion({ tag_name: 'v1.2.3-nightly.1', assets }), null);
  assert.equal(installableVersion({}), null);
});

test('the offer gives way to an update that is under way or has failed', () => {
  const show = (phase: string | null, version = '1.2.3'): string | null => offerToShow({
    status: {
      isAvailable: true,
      deviceName: 'pc',
      state: (phase === null ? null : { phase, version, agentId: null, message: '', updatedAt: '' }),
      offer: '1.2.3',
      providers: [],
      provider: null,
      isStalled: false,
    } as UpdateStatus,
    failure: null,
    isBusy: false,
    isStarting: false,
  });
  assert.equal(show(null), '1.2.3');
  for (const phase of ['preparing', 'waiting', 'switching', 'done', 'failed', 'cancelled']) {
    assert.equal(show(phase), null, phase);
  }

  assert.equal(show('preparing', '1.2.2'), null);
  assert.equal(show('done', '1.2.2'), '1.2.3');
});

test('an update starts with the chosen AI, whichever integration runs it', async () => {
  const created: { config: { provider: string } }[] = [];
  const entries = [
    { provider: 'claude', label: 'Claude', enabled: true, status: 'ready' },
    { provider: 'codex', label: 'Codex', enabled: false, status: 'ready' },
    { provider: 'codex-custom', label: 'Codex (Custom)', enabled: true, status: 'ready' },
    { provider: 'copilot', label: 'Copilot', enabled: true, status: 'error' },
  ];
  const paseo = {
    providers: {
      snapshot: async () => ({ entries }),
      listModels: async (provider: string) => ({ models: [{ id: `${provider}-model`, isDefault: true }] }),
    },
    workspaces: {
      list: async () => ({ entries: [], pageInfo: {} }),
      create: async () => ({ id: 'workspace' }),
      ref: () => ({
        agents: {
          create: async (request: { config: { provider: string } }) => {
            created.push(request);
            return { id: 'agent' };
          },
        },
      }),
    },
  } as unknown as Parameters<typeof UpdateChat.startUpdateChat>[0];
  const choices = await updateChat.providerChoices(paseo);
  assert.deepEqual(choices.map(({ id, providerId }) => [id, providerId]), [
    ['claude', 'claude'], ['codex', 'codex-custom'],
  ]);

  const settings = { repository: scratchRoot, isRehearsal: false, rehearsedOffer: null };
  // An AI that is gone gives way to the first one available, and nobody has chosen one at first.
  for (const provider of ['codex', 'codex-custom', 'claude', 'copilot', null]) {
    await updateChat.startUpdateChat(paseo, { ...settings, provider }, '1.2.3');
  }

  assert.deepEqual(created.map(({ config }) => config.provider), [
    'codex-custom/codex-custom-model',
    'codex-custom/codex-custom-model',
    'claude/claude-model',
    'claude/claude-model',
    'claude/claude-model',
  ]);
  entries.length = 0;
  await assert.rejects(updateChat.startUpdateChat(paseo, { ...settings, provider: 'claude' }, '1.2.3'), /NO_PROVIDER/);
});

test('the updater translates every label and keeps the interpolated values', () => {
  const placeholders = (message: string): string[] => (message.match(/\{\{\w+\}\}/g) ?? []).sort();
  const keys = Object.keys(EN_MESSAGES) as (keyof typeof EN_MESSAGES)[];
  assert.deepEqual(Object.keys(JA_MESSAGES).sort(), [...keys].sort());
  for (const key of keys) {
    assert.ok(JA_MESSAGES[key].trim(), key);
    assert.deepEqual(placeholders(JA_MESSAGES[key]), placeholders(EN_MESSAGES[key]), key);
  }
});
