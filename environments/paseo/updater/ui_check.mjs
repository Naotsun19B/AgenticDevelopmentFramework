// Starts the prepared Paseo desktop app next to the running one and checks what no command can tell:
// that the window draws, and that the paseo-updater plugin takes over the update notice.
//
// Usage: node ui_check.mjs <Paseo.exe> <state file> <settings file>
//
// The caller points PASEO_HOME, ADF_HOME and PASEO_ELECTRON_USER_DATA_DIR at the prepared copies. The
// settings file must set `isRehearsal`, so that a press records a start without creating a chat.
// Before the window asks for updates, the app's own handlers are replaced by stand-ins: the check
// offers a made-up version, and an installation is counted instead of carried out.
//
// The last line printed is a JSON list of {"name", "isPassed", "detail"}.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';

/** The version the made-up notice offers. */
const OFFERED_VERSION = '99.0.0';

/** How long a debugger may take to answer one command. */
const ANSWER_LIMIT_MS = 10000;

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

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Connects to a debugger of the app and returns functions to send it commands. */
async function connect(port, isWanted) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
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

  return { send, evaluate };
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

/** The middle of the install button, once nothing covers it; null before that. */
const BUTTON_POSITION = `(() => {
  const button = document.querySelector('${INSTALL_BUTTON}');
  if (!button) { return null; }
  const box = button.getBoundingClientRect();
  const position = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  return button.contains(document.elementFromPoint(position.x, position.y)) ? position : null;
})()`;

/** What lies over the install button, for the report of a failure. */
const BUTTON_COVER = `(() => {
  const button = document.querySelector('${INSTALL_BUTTON}');
  if (!button) { return 'there is no install button; the page says: ' + document.body.innerText.slice(0, 300); }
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

async function pressInstall(page, kind) {
  const position = await until('an uncovered install button', async () => {
    await page.evaluate(SKIP_SETUP);
    return page.evaluate(BUTTON_POSITION);
  }, 15000).catch(async (error) => {
    throw new Error(`${error.message}; ${await page.evaluate(BUTTON_COVER)}`);
  });
  if (kind === 'mouse') {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', { type, ...position, button: 'left', clickCount: 1 });
    }
  } else {
    await page.evaluate(`document.querySelector('${INSTALL_BUTTON}').focus()`);
    const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...key });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  }

  await sleep(1500);
}

/** The version whose start the plugin recorded, or null. */
function recordedStart() {
  if (!existsSync(statePath)) {
    return null;
  }

  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  return (state.phase === 'preparing' ? state.version : null);
}

async function check(mainPort, pagePort) {
  const main = await until('the main process debugger', () => connect(mainPort, () => true), 30000);
  await until('the update handlers', () => main.evaluate(
    `(${replaceUpdateHandlers})(${JSON.stringify(OFFERED_VERSION)})`, { includeCommandLineAPI: true },
  ), 30000);
  // A new window is empty at first and would lose the connection when it goes to the app's own page.
  const page = await until('the window', () => connect(
    pagePort, (target) => target.type === 'page' && !['', 'about:blank'].includes(target.url),
  ), 60000);
  await until('the page', () => page.evaluate(`document.readyState === 'complete'`), 30000);
  const installs = () => main.evaluate('globalThis.recordedInstalls');

  // A new installation asks about every plugin, in dialogs that cover the window.
  await page.evaluate(`localStorage.setItem('${APPROVAL_BYPASS}', 'true')`);
  // A window that asked before the handlers were replaced has the real answer, so it starts over.
  await page.send('Page.reload');
  const offer = await until('the notice', () => page.evaluate(
    `document.querySelector('[data-testid="update-callout"]')?.textContent`,
  ), 60000);
  report('the update notice appears', offer.includes(OFFERED_VERSION), offer);
  // Long enough for the plugins to load and for paseo-updater to learn whether it may take over.
  await sleep(6000);

  for (const kind of ['mouse', 'keyboard']) {
    rmSync(statePath, { force: true });
    const installsBefore = await installs();
    await pressInstall(page, kind);
    const isTakenOver = await until('a recorded start', recordedStart, 8000).catch(() => null);
    report(
      `a ${kind} press starts the checked update`,
      isTakenOver === OFFERED_VERSION && (await installs()) === installsBefore,
      `recorded start: ${isTakenOver}, installations: ${(await installs()) - installsBefore}`,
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
    await page.send('Page.reload');
    await until('the notice', () => page.evaluate(BUTTON_POSITION), 60000);
    await sleep(6000);
    const installsBefore = await installs();
    await pressInstall(page, 'mouse');
    report(
      'without settings the press reaches Paseo',
      (await installs()) === installsBefore + 1 && recordedStart() === null,
      `recorded start: ${recordedStart()}, installations: ${(await installs()) - installsBefore}`,
    );
  } finally {
    renameSync(hiddenSettingsPath, settingsPath);
  }
}

const [mainPort, pagePort] = [await freePort(), await freePort()];
const environment = { ...process.env, PASEO_DISABLE_SINGLE_INSTANCE_LOCK: '1' };
delete environment.ELECTRON_RUN_AS_NODE;
const child = spawn(application, [
  `--inspect=127.0.0.1:${mainPort}`, `--remote-debugging-port=${pagePort}`,
], { env: environment, stdio: 'ignore' });
child.on('error', (error) => report('the application starts', false, error.message));
try {
  await check(mainPort, pagePort);
} catch (error) {
  report('the check runs to its end', false, error.message);
} finally {
  rmSync(statePath, { force: true });
  spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
}

console.log(JSON.stringify(results));
process.exitCode = (results.length > 0 && results.every((result) => result.isPassed) ? 0 : 1);
