'use strict';

/**
 * The extensions as the deploy generates them, laid out once per run in a
 * scratch folder.
 *
 * An extension in the sources is not complete: what it takes from a pack is
 * copied in when it is generated. A check that loads an extension loads it
 * from here.
 */

const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPOSITORY_ROOT = path.join(__dirname, '..', '..', '..');
const LAY_OUT_TOOL = path.join(__dirname, '..', 'tools', 'lay_out_extensions.py');

// The command that starts Python: the one tests/run_all.py runs on, else python.
const PYTHON = process.env.ADF_TEST_PYTHON || 'python';

let generatedRoot;

/** Folder of one generated extension. */
function extensionDir(name) {
	if (generatedRoot === undefined) {
		generatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'adf-vscode-extensions-'));
		childProcess.execFileSync(PYTHON, [LAY_OUT_TOOL, generatedRoot], { stdio: 'inherit' });
		process.on('exit', () => fs.rmSync(generatedRoot, { recursive: true, force: true }));
	}
	return path.join(generatedRoot, name);
}

module.exports = { PYTHON, REPOSITORY_ROOT, extensionDir };
