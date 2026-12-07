'use strict';

/** Checks for the Python command the extensions start pack scripts with.
 *
 * The deploy records the command that runs Python on this machine (python3 where
 * the system has no python) in <user data area>/dist/runtime.json. The shared
 * module that reads it is copied into each extension that starts Python; this
 * loads that copy from the generated layout and checks a record that is there,
 * one that is missing and ones that are broken, that the record is read again on
 * every call, and that the extensions take the command from it. Needs no npm install.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { extensionDir } = require('./generated_extensions');

// The extensions that start Python, each with the module copied in.
const PYTHON_EXTENSIONS = ['unreal-task-bar', 'code-style-diagnostics'];

// Where an extension holds its copy of the module.
const MODULE_PATH = path.join('vendored-modules', 'python-command', 'python-command.js');

const pythonCommandModule = require(path.join(extensionDir(PYTHON_EXTENSIONS[0]), MODULE_PATH));
const { DEFAULT_PYTHON_COMMAND, pythonCommand, runtimeRecordPath } = pythonCommandModule;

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

const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'adf-python-command-'));
const originalAdfHome = process.env.ADF_HOME;

/** A new, empty user data area. */
function newDataDirectory(name) {
	const dataDirectory = path.join(scratchRoot, name);
	fs.mkdirSync(dataDirectory, { recursive: true });
	return dataDirectory;
}

/** Writes the runtime record of a user data area with the given text. */
function writeRecord(dataDirectory, recordText) {
	const recordPath = runtimeRecordPath(dataDirectory);
	fs.mkdirSync(path.dirname(recordPath), { recursive: true });
	fs.writeFileSync(recordPath, recordText, 'utf8');
}

check('the record lies in dist/runtime.json of the user data area', () => {
	const dataDirectory = newDataDirectory('record-path');
	assert.strictEqual(runtimeRecordPath(dataDirectory), path.join(dataDirectory, 'dist', 'runtime.json'));
});

check('a recorded command is used', () => {
	const dataDirectory = newDataDirectory('recorded');
	writeRecord(dataDirectory, '{"python": "python3"}');
	assert.strictEqual(pythonCommand(dataDirectory), 'python3');
});

check('a recorded command with a byte order mark and surrounding spaces is used as the bare name', () => {
	const dataDirectory = newDataDirectory('recorded-with-bom');
	writeRecord(dataDirectory, '﻿{"python": " python3 "}');
	assert.strictEqual(pythonCommand(dataDirectory), 'python3');
});

check('a missing record gives python', () => {
	assert.strictEqual(DEFAULT_PYTHON_COMMAND, 'python');
	assert.strictEqual(pythonCommand(newDataDirectory('missing')), 'python');
});

const BROKEN_RECORDS = [
	['text that is not JSON', '{"python": '],
	['a JSON value that is not an object', '["python3"]'],
	['null', 'null'],
	['an object without the command', '{"node": "node"}'],
	['a command that is not a string', '{"python": 3}'],
	['an empty command', '{"python": ""}'],
	['a command of spaces only', '{"python": "   "}'],
];
BROKEN_RECORDS.forEach(([label, recordText], caseIndex) => {
	check(`a record with ${label} gives python`, () => {
		const dataDirectory = newDataDirectory(`broken-${caseIndex}`);
		writeRecord(dataDirectory, recordText);
		assert.strictEqual(pythonCommand(dataDirectory), 'python');
	});
});

check('a record that is a folder gives python', () => {
	const dataDirectory = newDataDirectory('record-is-folder');
	fs.mkdirSync(runtimeRecordPath(dataDirectory), { recursive: true });
	assert.strictEqual(pythonCommand(dataDirectory), 'python');
});

check('without a folder given, the record is read below ADF_HOME', () => {
	const dataDirectory = newDataDirectory('adf-home');
	writeRecord(dataDirectory, '{"python": "python3"}');
	process.env.ADF_HOME = dataDirectory;
	try {
		assert.strictEqual(pythonCommand(), 'python3');
	} finally {
		if (originalAdfHome === undefined) {
			delete process.env.ADF_HOME;
		} else {
			process.env.ADF_HOME = originalAdfHome;
		}
	}
});

check('the record is read again on every call, so a redeploy is picked up', () => {
	const dataDirectory = newDataDirectory('redeployed');
	writeRecord(dataDirectory, '{"python": "python3"}');
	assert.strictEqual(pythonCommand(dataDirectory), 'python3');
	writeRecord(dataDirectory, '{"python": "python"}');
	assert.strictEqual(pythonCommand(dataDirectory), 'python');
});

for (const extensionName of PYTHON_EXTENSIONS) {
	check(`${extensionName} holds the module and starts Python with it`, () => {
		const extensionRoot = extensionDir(extensionName);
		assert.ok(fs.existsSync(path.join(extensionRoot, MODULE_PATH)), 'the module is copied in');
		const source = fs.readFileSync(path.join(extensionRoot, 'extension.js'), 'utf8');
		assert.ok(source.includes("require('./vendored-modules/python-command/python-command')"), 'it is required');
		assert.ok(source.includes('pythonCommand()'), 'it is called');
		assert.ok(!/execFile\(\s*'python'/.test(source), 'no literal python is started');
	});
}

check('code-style-diagnostics leaves pythonPath empty by default, so the record decides', () => {
	const manifest = JSON.parse(
		fs.readFileSync(path.join(extensionDir('code-style-diagnostics'), 'package.json'), 'utf8'),
	);
	assert.strictEqual(manifest.contributes.configuration.properties['codeStyleDiagnostics.pythonPath'].default, '');
});

fs.rmSync(scratchRoot, { recursive: true, force: true });
console.log(`\nFAILURES: ${failures}`);
process.exit(failures === 0 ? 0 : 1);
