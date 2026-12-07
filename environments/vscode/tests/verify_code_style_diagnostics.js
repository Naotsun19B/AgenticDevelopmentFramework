'use strict';

/** Checks for the code-style diagnostics extension.
 *
 * Cross-checks the manifest against the implementation (declared vs registered
 * commands, declared vs read settings), then runs the real check_style.py on a
 * throwaway project and asserts the findings become diagnostics: an error and a
 * warning at the right zero-based positions, nothing for a clean file, nothing
 * outside a project that ran /code-style:init, and a note instead of a crash
 * when the checker cannot be found. Needs no npm install.
 */

const assert = require('assert');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { PYTHON, REPOSITORY_ROOT, extensionDir } = require('./generated_extensions');
const diagnosticsDir = extensionDir('code-style-diagnostics');
const lib = require(path.join(diagnosticsDir, 'lib.js'));

// The checker of this repository, so that the run does not depend on what is installed.
const SOURCE_CHECKER = path.join(REPOSITORY_ROOT, 'plugins', 'code-style', 'scripts', 'check_style.py');

let failures = 0;
function check(label, fn) {
	try {
		fn();
		console.log(`PASS  ${label}`);
	} catch (error) {
		failures += 1;
		console.log(`FAIL  ${label}: ${error.message}`);
	}
}

const manifest = JSON.parse(fs.readFileSync(path.join(diagnosticsDir, 'package.json'), 'utf8'));
const source = fs.readFileSync(path.join(diagnosticsDir, 'extension.js'), 'utf8');

check('every declared command is registered', () => {
	for (const command of manifest.contributes.commands) {
		assert.ok(source.includes(`registerCommand('${command.command}'`), command.command);
	}
});

check('every read setting is declared', () => {
	const declared = Object.keys(manifest.contributes.configuration.properties)
		.map((key) => key.replace('codeStyleDiagnostics.', ''));
	const read = [...source.matchAll(/get\('(\w+)'/g)].map((match) => match[1]);
	for (const key of read) {
		assert.ok(declared.includes(key), key);
	}
});

const project = fs.mkdtempSync(path.join(os.tmpdir(), 'code-style-diagnostics-'));
fs.mkdirSync(path.join(project, '.agents', 'code-style'), { recursive: true });
fs.mkdirSync(path.join(project, 'Content'), { recursive: true });
fs.writeFileSync(
	path.join(project, '.agents', 'code-style', 'cache-manifest.md'),
	'resolved-profiles:\n  - id: naotsun/common\n  - id: naotsun/verse\n',
);
const badFile = path.join(project, 'Content', 'bad.verse');
const goodFile = path.join(project, 'Content', 'good.verse');
fs.writeFileSync(badFile, 'thing := class:\n    X:int=1\n    var health:int = 0\n');
fs.writeFileSync(goodFile, 'thing := class:\n    X:int = 1\n');

function runChecker(filePath, checker) {
	const result = childProcess.spawnSync(
		PYTHON, [...lib.resolveChecker(checker || SOURCE_CHECKER), '--json', path.relative(project, filePath)],
		{ cwd: project, encoding: 'utf8' },
	);
	return lib.interpretRun(result.status, result.stdout);
}

check('the style root is the directory holding the cache', () => {
	assert.strictEqual(lib.findStyleRoot(badFile), project);
	assert.strictEqual(lib.findStyleRoot(path.join(os.tmpdir(), 'nowhere', 'a.verse')), undefined);
});

check('a project whose cache is still in the legacy folder is found too', () => {
	const legacyProject = fs.mkdtempSync(path.join(os.tmpdir(), 'code-style-diagnostics-legacy-'));
	fs.mkdirSync(path.join(legacyProject, '.claude', 'code-style'), { recursive: true });
	fs.writeFileSync(path.join(legacyProject, '.claude', 'code-style', 'cache-manifest.md'), 'resolved-profiles:\n');
	try {
		assert.strictEqual(lib.findStyleRoot(path.join(legacyProject, 'Content', 'a.verse')), legacyProject);
	} finally {
		fs.rmSync(legacyProject, { recursive: true, force: true });
	}
});

check('only configured endings are checked', () => {
	assert.ok(lib.hasCheckedSuffix(badFile, ['.verse']));
	assert.ok(!lib.hasCheckedSuffix('Source/A.cpp', ['.verse']));
});

check('findings become diagnostics at zero-based positions', () => {
	const { diagnostics, note } = runChecker(badFile);
	assert.strictEqual(note, undefined);
	const assign = diagnostics.find((record) => record.ruleId === 'VERSE-ASSIGN-SPACE');
	assert.ok(assign, 'VERSE-ASSIGN-SPACE');
	assert.deepStrictEqual([assign.line, assign.column, assign.isError], [1, 9, true]);
	const name = diagnostics.find((record) => record.ruleId === 'VERSE-NAME-CASE');
	assert.ok(name && !name.isError, 'VERSE-NAME-CASE as a warning');
	assert.ok(assign.message.includes('naotsun/verse'), 'message names the profile');
});

check('without a configured path the installed checker runs through the launcher', () => {
	const launched = lib.resolveChecker('');
	assert.strictEqual(path.basename(launched[0]), 'adf_launch.py');
	assert.deepStrictEqual(launched.slice(1), ['code-style', 'scripts/check_style.py']);
	assert.deepStrictEqual(lib.resolveChecker('custom.py'), ['custom.py']);
});

check('a clean file has no diagnostics', () => {
	assert.deepStrictEqual(runChecker(goodFile).diagnostics, []);
});

check('a missing checker is a note, not a crash', () => {
	const { diagnostics, note } = runChecker(goodFile, path.join(project, 'missing.py'));
	assert.deepStrictEqual(diagnostics, []);
	assert.ok(note !== undefined);
});

fs.rmSync(project, { recursive: true, force: true });
console.log(`\nFAILURES: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
