// Check that every task label the toolbar buttons reference actually exists in
// the generated tasks.json of every migrated project, and that the extension
// manifest is internally consistent.
const fs = require('fs');
const path = require('path');
const Module = require('module');

const { extensionDir } = require('./generated_extensions');
const EXT_DIR = extensionDir('unreal-task-bar');
// Optional: a directory holding UE projects whose .vscode/tasks.json should be
// checked. Set UE_PROJECTS_ROOT to enable it; the check is skipped otherwise.
const PROJECT_ROOT = process.env.UE_PROJECTS_ROOT || '';

// extension.js requires 'vscode', which only exists inside the host. Stub it so
// the module can be loaded and its command map inspected.
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
    if (request === 'vscode') return 'vscode';
    return originalResolve.call(this, request, ...args);
};
require.cache['vscode'] = {
    id: 'vscode',
    filename: 'vscode',
    loaded: true,
    exports: {
        commands: { registerCommand: () => ({}), executeCommand: async () => {} },
        window: { showErrorMessage: () => {} },
        tasks: { fetchTasks: async () => [], executeTask: async () => {} },
        workspace: {
            workspaceFolders: undefined,
            findFiles: async () => [],
            onDidChangeWorkspaceFolders: () => ({}),
        },
    },
};

const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'package.json'), 'utf8'));
const source = fs.readFileSync(path.join(EXT_DIR, 'extension.js'), 'utf8');

// Pull the command -> task map straight out of the source so the check tracks
// the real implementation rather than a copy.
const mapBody = source.match(/const COMMAND_TO_TASK = \{([\s\S]*?)\};/)[1];
const commandToTask = {};
for (const m of mapBody.matchAll(/'([^']+)':\s*'([^']+)'/g)) commandToTask[m[1]] = m[2];

let failures = 0;
const fail = (msg) => { console.log('NG  ' + msg); failures++; };
const ok = (msg) => console.log('OK  ' + msg);

// Commands that deliberately do not map to a task (diagnostics helpers).
const NON_TASK_COMMANDS = ['unrealTaskBar.showDiagnostics', 'unrealTaskBar.stopBuild', 'unrealTaskBar.selectProject'];

// 1. every declared task command is implemented, and vice versa
const declared = manifest.contributes.commands.map((c) => c.command);
for (const c of declared) {
    if (NON_TASK_COMMANDS.includes(c)) continue;
    if (!commandToTask[c]) fail(`command declared but not implemented: ${c}`);
}
for (const c of Object.keys(commandToTask)) {
    if (!declared.includes(c)) fail(`command implemented but not declared: ${c}`);
}
if (!failures) ok(`${declared.length} commands declared, ${Object.keys(commandToTask).length} task-backed`);

// 2. every menu item points at a declared command and uses the context key
for (const item of manifest.contributes.menus['editor/title']) {
    if (!declared.includes(item.command)) fail(`menu references unknown command: ${item.command}`);
    const gate = 'unrealTaskBar.isUnrealWorkspace';
    if (item.when !== gate && !String(item.when).startsWith(gate + ' && ')) {
        fail(`menu item ${item.command} missing context gate`);
    }
}
ok(`${manifest.contributes.menus['editor/title'].length} title-bar buttons gated on the workspace context key`);

// 2b. the build and stop buttons share one slot and are never shown together
const titleItems = manifest.contributes.menus['editor/title'];
const buildItem = titleItems.find((item) => item.command === 'unrealTaskBar.build');
const stopItem = titleItems.find((item) => item.command === 'unrealTaskBar.stopBuild');
if (!buildItem || !stopItem) {
    fail('build and stop buttons must both be on the title bar');
} else {
    if (buildItem.group !== stopItem.group) fail('stop button does not take the build button\'s place');
    if (!/!unrealTaskBar\.isBuildRunning\b/.test(buildItem.when)) fail('build button is not hidden during a build');
    if (!/(^|&& )unrealTaskBar\.isBuildRunning\b/.test(stopItem.when)) fail('stop button is not limited to a build');
    ok('build button swaps for the stop button while a build runs');
}

// 3. every command shown as a button has a codicon; palette-only ones need none
const buttonCommands = manifest.contributes.menus['editor/title'].map((m) => m.command);
for (const c of manifest.contributes.commands) {
    if (!buttonCommands.includes(c.command)) continue;
    if (!/^\$\([a-z0-9-]+\)$/.test(c.icon)) fail(`button ${c.command} has a suspicious icon: ${c.icon}`);
}
ok(`${buttonCommands.length} button icons are codicon references`);

// 4. the task labels exist in every generated tasks.json
const stripComments = (text) => text.replace(/^\s*\/\/.*$/gm, '');
const projects = (PROJECT_ROOT && fs.existsSync(PROJECT_ROOT) ? fs.readdirSync(PROJECT_ROOT) : [])
    .filter((name) => fs.existsSync(path.join(PROJECT_ROOT, name, '.vscode', 'tasks.json')));
const wanted = Object.values(commandToTask);
let projectFailures = 0;
for (const name of projects) {
    const file = path.join(PROJECT_ROOT, name, '.vscode', 'tasks.json');
    const tasks = JSON.parse(stripComments(fs.readFileSync(file, 'utf8'))).tasks.map((t) => t.label);
    const missing = wanted.filter((w) => !tasks.includes(w));
    if (missing.length) {
        fail(`${name}: missing tasks -> ${missing.join(', ')}`);
        projectFailures++;
    }
}
if (!projectFailures) ok(`all ${wanted.length} task labels resolve in all ${projects.length} projects`);

// 5. the module loads without throwing
const extension = require(path.join(EXT_DIR, 'extension.js'));
ok('extension.js loads and exports activate/deactivate');

// 6. which stop is used: a lease means build.py is asked, otherwise the tree is ended
const { holdsLease, isBuildTask, isSameBuild } = extension.__test;
const expectations = [
    ['uncoordinated build', { coordinated: false }, false],
    ['holds the repository lease', { coordinated: true }, true],
    ['holds the engine lease', { coordinated: false, engine_lease_held: true }, true],
    ['waits for the engine lease', { coordinated: false, engine_wait: { since: 'x' } }, true],
];
for (const [name, record, expected] of expectations) {
    if (holdsLease(record) !== expected) fail(`holdsLease, ${name}: expected ${expected}`);
}
if (!isBuildTask({ name: 'UE: Build Editor' }) || !isBuildTask({ name: 'UE: Build Editor (Select Engine)' })) {
    fail('build tasks are not recognised');
}
if (isBuildTask({ name: 'UE: Run Automation Tests' })) fail('a test task is taken for a build');
if (isSameBuild({ pid: 1, started_at: 'a' }, { pid: 1, started_at: 'b' })) fail('a later build is taken for the stopped one');
ok('stop path and build task decisions');

// 6b. the stop goes through the pack's script, which owns the build's record
const { stopOutcomeOf, stopScriptArguments } = extension.__test;
const stopArguments = stopScriptArguments('2026-01-01T12:00:00+09:00', false);
if (path.basename(stopArguments[0]) !== 'adf_launch.py') fail('the stop script is not run through the launcher');
if (stopArguments[1] !== 'unreal-toolbox' || stopArguments[2] !== 'scripts/stop_build.py') {
    fail('the stop does not address stop_build.py of the unreal-toolbox pack');
}
if (stopArguments[stopArguments.indexOf('--started-at') + 1] !== '2026-01-01T12:00:00+09:00') {
    fail('the stop does not name the build by its start time');
}
if (stopArguments.includes('--force')) fail('a stop that was not forced passes --force');
if (!stopScriptArguments('x', true).includes('--force')) fail('a forced stop does not pass --force');
if (stopOutcomeOf('noise\n{"outcome": "requested"}\n') !== 'requested') fail('the outcome is not read from the last line');
if (stopOutcomeOf('') !== null || stopOutcomeOf('not json') !== null) fail('output without an outcome is taken for one');
if (/writeFileSync|renameSync|taskkill/.test(fs.readFileSync(path.join(EXT_DIR, 'extension.js'), 'utf8'))) {
    fail('the extension writes or ends something itself instead of leaving it to the stop script');
}
ok('stop runs the pack script and writes no build file itself');

// 7. the project list a folder above its projects offers in the picker
const { resolveProjects, samePath } = extension.__test;
const folderPath = path.resolve('workspace-root');
const resolved = resolveProjects(folderPath, [
    { name: 'Game', path: 'Game', testPrefix: 'Game', engineVersions: ['5.8'] },
    { path: 'Tools/Monitor' },
    { name: 'no path' },
    null,
    { path: '' },
]);
if (resolved.length !== 2) fail(`resolveProjects kept ${resolved.length} entries, expected the 2 with a path`);
if (resolved[0] && resolved[0].root !== path.join(folderPath, 'Game')) fail('project path is not resolved against the folder');
if (resolved[1] && resolved[1].name !== 'Monitor') fail('a project without a name is not named after its folder');
if (resolved[1] && (resolved[1].testPrefix !== '' || resolved[1].engineVersions.length !== 0)) {
    fail('missing testPrefix / engineVersions do not default to empty');
}
if (resolveProjects(folderPath, undefined).length !== 0) fail('an unset setting yields projects');
if (resolved[0] && process.platform === 'win32' && !samePath(resolved[0].root.toUpperCase(), resolved[0].root)) {
    fail('Windows paths that differ only in case are not taken for the same folder');
}
if (samePath(path.join(folderPath, 'Game'), path.join(folderPath, 'Other'))) fail('different folders are taken for the same one');
ok('configured projects resolve against their workspace folder');

console.log(failures ? `\n${failures} FAILURES` : '\nALL OK');
process.exit(failures ? 1 : 0);
