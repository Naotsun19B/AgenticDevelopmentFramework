// Exercise the extension's readers against the real local files, with the
// vscode API stubbed out, and print what the status bar and the details panel
// would show.
//
// Status bar layout under test: one item per rate-limit window. Claude's windows
// take priorities from 100 down and Codex's from 96 down, in the order each
// reading reports them. Entries are found by the window they show, not by
// priority: Claude's usage API omits the 5h block while no 5h window is open,
// and the 7d entry then takes 100. Two earlier revisions of this file read
// fixed priorities and asserted one entry against another's expectations.
const fs = require('fs');
const Module = require('module');
const path = require('path');

const { REPOSITORY_ROOT, extensionDir } = require('./generated_extensions');
const EXT_DIR = extensionDir('ai-usage-status');
const EXT = path.join(EXT_DIR, 'extension.js');

// The logo font is a `local:` import: a file the user keeps outside the
// repository, which the laid-out extension never carries. Without it the
// extension labels its entries with the product names, so the expected marks
// follow whether this layout has the font.
const IMPORTS = JSON.parse(fs.readFileSync(
    path.join(REPOSITORY_ROOT, 'environments', 'vscode', 'extensions', 'ai-usage-status', 'imports.json'), 'utf8'));
const FONT_IMPORT = IMPORTS.imports.find((entry) => entry.to.endsWith('.woff'));
const HAS_FONT = fs.existsSync(path.join(EXT_DIR, FONT_IMPORT.to));
const CLAUDE_MARK = HAS_FONT ? '$(ai-usage-claude) ' : 'Claude ';
const CODEX_MARK = HAS_FONT ? '$(ai-usage-codex) ' : 'Codex ';

const settings = {
    refreshSeconds: 60,
    showClaude: true,
    showCodex: true,
    warnPercent: 80,
    stalenessMinutes: 30,
    attributionRows: 8,
};

const items = {};
const makeItem = (priority) => {
    const item = { priority, text: '', tooltip: '', shown: false };
    item.show = () => { item.shown = true; };
    item.hide = () => { item.shown = false; };
    items[priority] = item;
    return item;
};

const commands = {};
const panels = [];
let modalCount = 0;

const makePanel = (viewType, title, showOptions, options) => {
    const panel = {
        viewType, title, showOptions, options, viewColumn: 1, revealed: 0, disposed: false,
        webview: {
            html: '',
            onDidReceiveMessage: (fn) => { panel.onMessage = fn; return { dispose() {} }; },
        },
        onDidDispose: (fn) => { panel.onDispose = fn; return { dispose() {} }; },
        reveal: () => { panel.revealed += 1; },
        dispose: () => { panel.disposed = true; if (panel.onDispose) panel.onDispose(); },
    };
    panels.push(panel);
    return panel;
};

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
    if (request === 'vscode') return 'vscode';
    return originalResolve.call(this, request, ...args);
};
require.cache['vscode'] = {
    id: 'vscode', filename: 'vscode', loaded: true,
    exports: {
        StatusBarAlignment: { Right: 2, Left: 1 },
        ViewColumn: { Active: -1, Beside: -2 },
        ThemeColor: class { constructor(id) { this.id = id; } },
        window: {
            createStatusBarItem: (align, priority) => makeItem(priority),
            showInformationMessage: () => { modalCount += 1; },
            createWebviewPanel: makePanel,
        },
        commands: {
            registerCommand: (id, fn) => { commands[id] = fn; return { dispose() {} }; },
        },
        workspace: {
            getConfiguration: () => ({ get: (key, fallback) => (key in settings ? settings[key] : fallback) }),
            onDidChangeConfiguration: () => ({ dispose() {} }),
        },
    },
};

const ext = require(EXT);
const subscriptions = [];
ext.activate({ subscriptions });

let failures = 0;
const check = (label, condition, extra) => {
    console.log(`${condition ? 'OK ' : 'NG '} ${label}${extra ? '  ' + extra : ''}`);
    if (!condition) failures += 1;
};

// Checks that depend on a window the current reading does not report are listed
// rather than dropped, so a pass always says what it did not look at.
const skipped = [];
const skip = (label, reason) => {
    console.log(`SKIP ${label}  ${reason}`);
    skipped.push(label);
};

/** Wait until the panel has swapped its "Scanning transcripts…" placeholder for
 * the finished breakdown. */
const settled = async (panel, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (!panel.webview.html.includes('Scanning transcripts')) {
            return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return false;
};

// One item per window, logo and reading together: VS Code tints an item as a
// whole, so keeping them in one item is what trades an uncoloured logo for the
// gap a second item would introduce.
// Highest priority first, which is the order the row reads from the right.
const shownItems = Object.values(items)
    .filter((item) => item.shown && item.command)
    .sort((left, right) => right.priority - left.priority);
const windowsOf = (provider) => shownItems
    .filter((item) => item.command.arguments[0].provider === provider);
const findWindow = (provider, label) => windowsOf(provider)
    .find((item) => item.command.arguments[0].label === label);

const claude5h = findWindow('claude', '5h');
const claude7d = findWindow('claude', '7d');
const claudeFirst = windowsOf('claude')[0];
const codexFirst = windowsOf('codex')[0];
const NO_5H = 'the current reading reports no 5h window (the usage API omits it while none is open)';

console.log('--- status bar text ---');
for (const item of shownItems) {
    const target = item.command.arguments[0];
    console.log(`  ${target.provider} ${target.label || '(no window)'} @${item.priority}: ${item.text}`);
}
console.log();

check('claude 7d item visible', Boolean(claude7d));
check('codex item visible', Boolean(codexFirst));
if (!claude7d || !codexFirst) {
    // Every check below reads one of these entries.
    console.log('\nstopping: the status bar has no reading to check');
    process.exit(1);
}
check('claude is not the unavailable placeholder',
    Boolean(claudeFirst) && !claudeFirst.text.includes('--'), claudeFirst && claudeFirst.text);
// Without the 5h block the reading is 7d alone, and it must take Claude's first
// slot rather than leave a gap or a leftover 5h entry behind.
check('claude windows fill the slots from 100 down',
    windowsOf('claude').every((item, index) => item.priority === 100 - index),
    windowsOf('claude').map((item) => item.priority).join(', '));
if (claude5h) {
    check('claude 5h shows a percentage', /5h ● \d+%/.test(claude5h.text), claude5h.text);
} else {
    skip('claude 5h shows a percentage', NO_5H);
}
check('claude 7d shows a percentage', /7d ● \d+%/.test(claude7d.text), claude7d.text);
check('codex shows a window percentage', /\d+%/.test(codexFirst.text), codexFirst.text);

// Every window carries its tool's logo, not just the first one: the windows are
// independent status bar items, so a bare "7d ● 78%" would be unattributed once
// VS Code reorders or wraps the row.
console.log(`  logo font: ${HAS_FONT ? 'present' : 'absent'} at ${FONT_IMPORT.to}, expecting "${CLAUDE_MARK.trim()}"`);
for (const item of windowsOf('claude')) {
    check(`claude ${item.command.arguments[0].label} carries the Claude mark`,
        item.text.startsWith(CLAUDE_MARK), item.text);
}
check('codex carries the OpenAI mark', codexFirst.text.startsWith(CODEX_MARK), codexFirst.text);
check('no generic codicon is left behind',
    !shownItems.some((item) => /\$\((sparkle|robot)\)/.test(item.text)));

// Logo and reading share one item, so one colour covers both.
check('the entry takes the usage ramp',
    typeof claudeFirst.color === 'string' && /^#[0-9a-f]{6}$/.test(claudeFirst.color), String(claudeFirst.color));
check('each window is a single item',
    Object.keys(items).every((priority) => Number.isInteger(Number(priority))),
    Object.keys(items).join(', '));

// The icon ids must exist in package.json, or VS Code renders the literal text.
const manifest = require(path.join(EXT_DIR, 'package.json'));
const iconIds = Object.keys((manifest.contributes || {}).icons || {});
check('package.json contributes both icons',
    iconIds.includes('ai-usage-claude') && iconIds.includes('ai-usage-codex'), iconIds.join(', '));
const fontPaths = iconIds.map((id) => manifest.contributes.icons[id].default.fontPath);
check('both icons point at the imported font',
    fontPaths.every((fontPath) => fontPath === `./${FONT_IMPORT.to}`), fontPaths.join(', '));
if (!HAS_FONT) {
    skip('logo rendering', 'the laid-out extension does not carry the local logo font; checked the product-name labels');
}

const countOf = (text, pattern) => (text.match(pattern) || []).length;
for (const item of windowsOf('claude')) {
    check(`claude ${item.command.arguments[0].label} carries its reset time`,
        countOf(item.text, /→/g) === countOf(item.text, /%/g), item.text);
}
check('claude reset times read as a clock',
    /→(\d+\/\d+ )?\d{2}:\d{2}/.test(claudeFirst.text), claudeFirst.text);
check('claude tooltip names its source file',
    claudeFirst.tooltip.includes('claude.json'),
    claudeFirst.tooltip.split('\n').pop());
check('no reset time reads as "unknown"', !claudeFirst.tooltip.includes('resets unknown'));

// Each entry must open the panel on its own window rather than share one command.
check('codex item is tagged as codex', codexFirst.command.arguments[0].provider === 'codex');

/** Checks that hold whichever window opened the panel first. */
const checkFirstOpen = () => {
    check('a webview panel was created', panels.length === 1);
    check('the panel does not block the window', modalCount === 0);
    check('scripts are enabled for the refresh button', panels[0].options.enableScripts === true);
    check('the panel keeps focus where it was', panels[0].showOptions.preserveFocus === true);
    check('limits render before the scan finishes',
        panels[0].webview.html.includes('resets'));
};

async function main() {
    const showDetails = commands['aiUsageStatus.showDetails'];
    check('showDetails command is registered', typeof showDetails === 'function');

    console.log('\n--- details panel: 5h ---');
    if (claude5h) {
        const started = Date.now();
        showDetails(claude5h.command.arguments[0]);
        checkFirstOpen();

        const done5h = await settled(panels[0], 180000);
        check('5h breakdown finished', done5h, `${((Date.now() - started) / 1000).toFixed(1)}s`);
        const html5h = panels[0].webview.html;
        check('5h panel titles its window', panels[0].title.includes('5h'), panels[0].title);
        check('5h panel scopes the breakdown to 5h', html5h.includes('Last 5h'));
        check('5h panel highlights the clicked row', html5h.includes('class="row active"'));
        check('panel carries the attribution heading',
            html5h.includes('contributing to your limits usage'));
        // A 5h window can legitimately be empty, but it must never fall through to
        // the "no window" branch - that would mean the label never became a duration.
        check('5h resolved its window', !html5h.includes('No window selected'));
        console.log('  5h groups:',
            ([...html5h.matchAll(/<div class="grouphead"><span>([^<]+)<\/span>/g)]
                .map((match) => match[1]).join(', ')) || '(none)');
        console.log('  5h requests:', (html5h.match(/(\d+) requests/) || ['(none)'])[0]);
    } else {
        skip('details panel: 5h', NO_5H);
    }

    console.log('\n--- details panel: 7d ---');
    showDetails(claude7d.command.arguments[0]);
    if (claude5h) {
        check('the same panel is reused', panels.length === 1);
        check('the reused panel is revealed', panels[0].revealed >= 1);
    } else {
        checkFirstOpen();
        skip('the same panel is reused for a second window', NO_5H);
    }
    const done7d = await settled(panels[0], 300000);
    check('7d breakdown finished', done7d);
    const html7d = panels[0].webview.html;
    check('7d panel titles its window', panels[0].title.includes('7d'), panels[0].title);
    check('7d panel scopes the breakdown to 7d', html7d.includes('Last 7d'));
    check('7d panel is not the 5h panel', !html7d.includes('Last 5h'));
    check('7d panel highlights the clicked row', html7d.includes('class="row active"'));
    check('7d panel carries the attribution heading',
        html7d.includes('contributing to your limits usage'));
    check('7d resolved its window', !html7d.includes('No window selected'));

    // The breakdown itself: whatever groups appear must carry sane shares.
    // Ranking is per group - reading the four groups as one sequence would call
    // every group boundary an ordering violation.
    const parseGroups = (html) => html.split('<div class="group">').slice(1).map((chunk) => ({
        title: (chunk.match(/<span>([^<]+)<\/span>/) || [])[1],
        shares: [...chunk.matchAll(/class="apct">(\d+)%/g)].map((match) => Number(match[1])),
    }));
    const groups = parseGroups(html7d);
    for (const group of groups) {
        console.log(`  ${group.title}: ${group.shares.join(', ')}`);
    }
    const allShares = groups.flatMap((group) => group.shares);
    check('the breakdown listed something', allShares.length > 0);
    check('every listed share is between 1 and 100',
        allShares.every((pct) => pct >= 1 && pct <= 100));
    check('each group is ordered high to low',
        groups.every((group) => group.shares
            .every((pct, index) => index === 0 || pct <= group.shares[index - 1])));
    check('7d reports its request count', /\d+ requests/.test(html7d));

    console.log('\n--- details panel: codex ---');
    showDetails(codexFirst.command.arguments[0]);
    const htmlCodex = panels[0].webview.html;
    check('codex panel says attribution is Claude-only',
        htmlCodex.includes('Codex transcripts carry no equivalent tag'));
    check('still one panel for every click', panels.length === 1);
    check('no modal was ever shown', modalCount === 0);

    ext.deactivate();
    const skipNote = skipped.length ? ` (${skipped.length} skipped: ${skipped.join('; ')})` : '';
    console.log(failures ? `\n${failures} FAILURES${skipNote}` : `\nALL OK${skipNote}`);
    process.exit(failures ? 1 : 0);
}

main();
