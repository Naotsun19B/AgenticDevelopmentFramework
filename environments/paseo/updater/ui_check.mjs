// Starts the prepared Paseo desktop app next to the running one and checks what no command can tell:
// that the window draws, that both update notices, the plugin's own and Paseo's, start a chat, that each
// AI can be chosen for it, and that Paseo's notice stays away when its updates are turned off.
//
// Usage: node ui_check.mjs <Paseo.exe> <state file> <settings file>
//
// The caller points PASEO_HOME, ADF_HOME and PASEO_ELECTRON_USER_DATA_DIR at the prepared copies. The
// settings file must set `isRehearsal`, so that the chat of a start only answers, and offer 99.0.0.
// Before the window asks for updates, the app's own handlers are replaced by stand-ins: the check
// offers a made-up version, and an installation is counted instead of carried out.
//
// The last line printed is a JSON list of {"name", "isPassed", "detail"}.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** The version the made-up notice offers. */
const OFFERED_VERSION = '99.0.0';

/** How long a debugger may take to answer one command. */
const ANSWER_LIMIT_MS = 10000;

const OFFER_BUTTON = '[data-testid="paseo-updater-offer-start"]';
const PROVIDER_BUTTON = '[data-testid="paseo-updater-offer-provider"]';
const PROVIDER_ITEMS = '[data-testid^="paseo-updater-provider-"]';
const PASEO_NOTICE = '[data-testid="update-callout"]';
const INSTALL_BUTTON = '[data-testid="update-callout-action-1"]';

/** Where the app remembers that plugins may run without asking for each of them. */
const APPROVAL_BYPASS = '@paseo:plugin-execution-approval-bypass';

const UPDATE_ROW = '[data-testid="paseo-updater-row"]';

const [application, statePath, settingsPath] = process.argv.slice(2);
const results = [];

function report(name, isPassed, detail) {
  results.push({ name, isPassed, detail: String(detail) });
  console.log(`${(isPassed ? 'ok  ' : 'FAIL')} ${name}: ${detail}`);
}

function sleep(durationMs) {
  return new Promise((resolve) => { setTimeout(resolve, durationMs); });
}

/** Repeats `probe` until it returns something truthy, and throws with its last error when it never does. */
async function until(label, probe, limitMs) {
  const deadline = Date.now() + limitMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) {
        console.log(`     ${label} (${((limitMs - deadline + Date.now()) / 1000).toFixed(1)} s)`);
        return value;
      }
    } catch (error) {
      lastError = error;
    }

    await sleep(200);
  }

  throw new Error(`${label} did not happen within ${limitMs / 1000} s ${lastError ?? ''}`);
}

/** Connects to a debugger of the app and returns functions to send it commands. */
async function connect(port, isWanted) {
  // Without a limit, a port that accepts and never answers would hold the check for minutes.
  const signal = AbortSignal.timeout(ANSWER_LIMIT_MS);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`, { signal })).json();
  const target = targets.find(isWanted);
  if (target === undefined) {
    return null;
  }

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  const pending = new Map();
  let lastId = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };

  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      lastId += 1;
      // A process that is busy or going away may never answer.
      const timer = setTimeout(() => reject(new Error(`${method} was not answered`)), ANSWER_LIMIT_MS);
      pending.set(lastId, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      socket.send(JSON.stringify({ id: lastId, method, params }));
    });
  }

  async function evaluate(expression, options = {}) {
    const { error, result } = await send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, ...options,
    });
    if (error || result.exceptionDetails) {
      throw new Error(JSON.stringify(error ?? result.exceptionDetails).slice(0, 500));
    }

    return result.result.value;
  }

  return { send, evaluate, close: () => socket.close() };
}

/** Runs in the app's main process. Returns an empty text until the app has registered its handlers. */
function replaceUpdateHandlers(version) {
  const { ipcMain } = process.mainModule.require('electron');
  const original = ipcMain._invokeHandlers.get('paseo:invoke');
  if (original === undefined) {
    return '';
  }

  globalThis.recordedInstalls = 0;
  ipcMain.removeHandler('paseo:invoke');
  ipcMain.handle('paseo:invoke', (event, command, options) => {
    if (command === 'check_app_update') {
      return { hasUpdate: true, readyToInstall: true, currentVersion: '0.0.0', latestVersion: version };
    }

    if (command === 'install_app_update') {
      globalThis.recordedInstalls += 1;
      return { installed: false, version, message: 'Recorded by the check.' };
    }

    return original(event, command, options);
  });
  return 'replaced';
}

/** Runs in the app's main process. Tells what its windows are doing, for the report of a failure. */
function describeWindows() {
  const { BrowserWindow } = process.mainModule.require('electron');
  return JSON.stringify(BrowserWindow.getAllWindows().map((window) => ({
    url: window.webContents.getURL(),
    isVisible: window.isVisible(),
    isLoading: window.webContents.isLoading(),
    isCrashed: window.webContents.isCrashed(),
  })));
}

/** The middle of a button, once nothing covers it; null before that. */
const buttonPosition = (selector) => `(() => {
  const button = document.querySelector('${selector}');
  if (!button) { return null; }
  const box = button.getBoundingClientRect();
  const position = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  return button.contains(document.elementFromPoint(position.x, position.y)) ? position : null;
})()`;

/** What lies over a button, for the report of a failure. */
const buttonCover = (selector) => `(() => {
  const button = document.querySelector('${selector}');
  if (!button) { return 'there is no such button; the page says: ' + document.body.innerText.slice(0, 300); }
  const box = button.getBoundingClientRect();
  const cover = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  return 'the button at ' + JSON.stringify(box) + ' is under ' + (cover?.outerHTML.slice(0, 200) ?? 'nothing') +
    ' beside: ' + (cover?.parentElement?.innerText.slice(0, 300) ?? '');
})()`;

/** Leaves the first-run setup, which covers the window of a new installation. */
const SKIP_SETUP = `(() => {
  const label = [...document.querySelectorAll('div')].filter((item) => item.textContent.trim() === 'Skip setup').pop();
  label?.click();
})()`;

async function press(page, kind, selector) {
  const position = await until('an uncovered button', async () => {
    await page.evaluate(SKIP_SETUP);
    return page.evaluate(buttonPosition(selector));
  }, 15000).catch(async (error) => {
    throw new Error(`${error.message}; ${await page.evaluate(buttonCover(selector))}`);
  });
  if (kind === 'mouse') {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', { type, ...position, button: 'left', clickCount: 1 });
    }
  } else {
    await page.evaluate(`document.querySelector('${selector}').focus()`);
    const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...key });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  }

  await sleep(1500);
}

/** The start the plugin recorded, or null. It is recorded once its chat exists. */
function recordedStart() {
  if (!existsSync(statePath)) {
    return null;
  }

  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  return (state.phase === 'preparing' ? { version: state.version, agentId: state.agentId } : null);
}

/** The provider that runs a chat, such as `codex-custom`, or an empty text when there is no such chat. */
function providerOf(agentId) {
  const command = join(dirname(application), 'resources', 'bin', 'paseo.cmd');
  const { stdout } = spawnSync(
    `"${command}" ls -g -a --background --json --home "${process.env.PASEO_HOME}"`, { shell: true, encoding: 'utf8' },
  );
  const chats = JSON.parse(stdout.slice(stdout.indexOf('[')));
  return chats.find((chat) => chat.id === agentId)?.provider.split('/')[0] ?? '';
}

async function check(mainPort, pagePort) {
  const main = await until('the main process debugger', () => connect(mainPort, () => true), 30000);
  await until('the update handlers', () => main.evaluate(
    `(${replaceUpdateHandlers})(${JSON.stringify(OFFERED_VERSION)})`, { includeCommandLineAPI: true },
  ), 30000);
  // A new window is empty at first and would lose the connection when it goes to the app's own page.
  const openPage = async () => {
    const opened = await until('the window', () => connect(
      pagePort, (target) => target.type === 'page' && !['', 'about:blank'].includes(target.url),
    ), 60000).catch(async (error) => {
      const windows = await main.evaluate(`(${describeWindows})()`, { includeCommandLineAPI: true });
      throw new Error(`${error.message}; windows: ${windows}`);
    });
    await until('the page', () => opened.evaluate(`document.readyState === 'complete'`), 30000);
    return opened;
  };
  // A command that meets a reload is never answered and blocks those after it, so each reload gets
  // a connection of its own once the old page is gone.
  const reload = async (oldPage) => {
    await oldPage.send('Page.reload');
    oldPage.close();
    await sleep(1000);
    return openPage();
  };
  let page = await openPage();
  // The app keeps its settings in memory, so they are changed through the app.
  const setUpdateMode = (mode) => until(`updates set to ${mode}`, () => page.evaluate(
    `window.paseoDesktop.invoke('patch_desktop_settings', { updates: { mode: '${mode}' } }).then(() => true)`,
  ), 30000);
  const installs = () => main.evaluate('globalThis.recordedInstalls');

  // A new installation asks about every plugin, in dialogs that cover the window. The page may
  // still reload itself at this point, which takes the command with it.
  await until('the approval setting', () => page.evaluate(
    `(localStorage.setItem('${APPROVAL_BYPASS}', 'true'), true)`,
  ), 30000);
  // A window that asked before the handlers were replaced has the real answer, so it starts over.
  await setUpdateMode('off');
  page = await reload(page);
  await until("the plugin's notice", () => page.evaluate(buttonPosition(OFFER_BUTTON)), 60000);
  await sleep(3000);
  const hasPaseoNotice = await page.evaluate(`document.querySelector('${PASEO_NOTICE}') !== null`);
  report("with updates off only the plugin's notice appears", !hasPaseoNotice, `Paseo's notice: ${hasPaseoNotice}`);

  // Every AI in use has to be able to prepare an update, so each is chosen once.
  await press(page, 'mouse', PROVIDER_BUTTON);
  const providerIds = await page.evaluate(
    `[...document.querySelectorAll('${PROVIDER_ITEMS}')].map((item) => item.dataset.testid)`,
  );
  for (const [index, testId] of providerIds.entries()) {
    rmSync(statePath, { force: true });
    if (index > 0) {
      await press(page, 'mouse', PROVIDER_BUTTON);
    }

    await press(page, 'mouse', `[data-testid="${testId}"]`);
    await press(page, 'mouse', OFFER_BUTTON);
    const start = await until('a started chat', recordedStart, 30000).catch(() => null);
    const wanted = testId.replace('paseo-updater-provider-', '');
    const actual = (start === null ? '' : providerOf(start.agentId));
    report(
      `${wanted} can be chosen and starts the checked update`,
      actual === wanted || actual.startsWith(`${wanted}-custom`),
      `recorded start: ${JSON.stringify(start)}, provider: ${actual}`,
    );
  }

  report('there is an AI to choose', providerIds.length > 0, providerIds.length);
  rmSync(statePath, { force: true });
  await setUpdateMode('notify');
  page = await reload(page);
  const offer = await until('the notice', () => page.evaluate(
    `document.querySelector('${PASEO_NOTICE}')?.textContent`,
  ), 60000);
  report('the update notice appears', offer.includes(OFFERED_VERSION), offer);
  // Long enough for the plugins to load and for paseo-updater to learn whether it may take over.
  await sleep(6000);

  for (const [notice, kind, selector] of [
    ["the plugin's notice", 'mouse', OFFER_BUTTON],
    ["Paseo's notice", 'mouse', INSTALL_BUTTON],
    ["Paseo's notice", 'keyboard', INSTALL_BUTTON],
  ]) {
    rmSync(statePath, { force: true });
    const installsBefore = await installs();
    await press(page, kind, selector);
    const start = await until('a started chat', recordedStart, 30000).catch(() => null);
    report(
      `a ${kind} press on ${notice} starts the checked update`,
      start?.version === OFFERED_VERSION && !!start.agentId && (await installs()) === installsBefore,
      `recorded start: ${JSON.stringify(start)}, installations: ${(await installs()) - installsBefore}`,
    );
  }

  const row = await until('the sidebar row', () => page.evaluate(
    `document.querySelector('${UPDATE_ROW}')?.textContent`,
  ), 10000).catch(() => '');
  report('the sidebar shows the update', row.includes(OFFERED_VERSION), row);

  // Without its settings the plugin must leave the button alone. This also proves that the presses
  // above would have reached Paseo.
  const hiddenSettingsPath = `${settingsPath}.hidden`;
  renameSync(settingsPath, hiddenSettingsPath);
  try {
    rmSync(statePath, { force: true });
    page = await reload(page);
    await until('the notice', () => page.evaluate(buttonPosition(INSTALL_BUTTON)), 60000);
    await sleep(6000);
    const installsBefore = await installs();
    await press(page, 'mouse', INSTALL_BUTTON);
    report(
      'without settings the press reaches Paseo',
      (await installs()) === installsBefore + 1 && recordedStart() === null,
      `recorded start: ${JSON.stringify(recordedStart())}, installations: ${(await installs()) - installsBefore}`,
    );
  } finally {
    renameSync(hiddenSettingsPath, settingsPath);
  }
}

const environment = { ...process.env, PASEO_DISABLE_SINGLE_INSTANCE_LOCK: '1' };
delete environment.ELECTRON_RUN_AS_NODE;
const child = spawn(application, [
  '--inspect=127.0.0.1:0', '--remote-debugging-port=0',
], { env: environment, stdio: ['ignore', 'ignore', 'pipe'] });
// The app takes free ports by itself and tells them. Ports picked ahead of time could be taken by then.
let messages = '';
child.stderr.on('data', (chunk) => { messages += chunk; });
const toldPort = (name) => until(`the port of the ${name}`, () => (
  Number(new RegExp(`${name} listening on ws://127\\.0\\.0\\.1:(\\d+)/`).exec(messages)?.[1])
), 60000);
child.on('error', (error) => report('the application starts', false, error.message));
try {
  await check(await toldPort('Debugger'), await toldPort('DevTools'));
} catch (error) {
  report('the check runs to its end', false, error.message);
} finally {
  rmSync(statePath, { force: true });
  spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
}

console.log(JSON.stringify(results));
process.exitCode = (results.length > 0 && results.every((result) => result.isPassed) ? 0 : 1);
