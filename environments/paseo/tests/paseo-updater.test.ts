import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EN_MESSAGES } from '../plugins/paseo-updater/client/locales/en';
import { JA_MESSAGES } from '../plugins/paseo-updater/client/locales/ja';
import { interceptUpdateNotice, offeredVersion } from '../plugins/paseo-updater/client/update-notice';
import { createUpdateStore } from '../plugins/paseo-updater/client/update-store';
import type { UpdateStatus } from '../plugins/paseo-updater/shared/contracts';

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
  const status: UpdateStatus = { isAvailable: true, deviceName: 'pc', state: null, isStalled: false };
  let startCount = 0;
  const store = createUpdateStore({
    read: async () => status,
    start: async () => {
      startCount += 1;
      return status;
    },
    cancel: async () => { throw new Error('PASEO_UPDATER_SWITCHING'); },
  });
  await Promise.all([store.start('1.2.3'), store.start('1.2.3')]);
  assert.equal(startCount, 1);
  await store.cancel();
  assert.equal(store.getSnapshot().failure, 'PASEO_UPDATER_SWITCHING');
  store.stop();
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
