'use strict';

/** The parts of the extension that do not need VS Code, kept apart so tests can load them. */

const fs = require('fs');
const os = require('os');
const path = require('path');

// Written by the code-style init skill. Its presence marks the project root the checker
// reads its profile selection from. Earlier versions wrote it to the legacy place, which
// still counts for a project not set up again since; the new place is looked at first.
const MANIFEST_RELATIVE_PATHS = [
	path.join('.agents', 'code-style', 'cache-manifest.md'),
	path.join('.claude', 'code-style', 'cache-manifest.md'), // legacy
];

// The launcher that runs a script of an installed pack, and the checker as the launcher addresses it.
const LAUNCHER = path.join(process.env.ADF_HOME || path.join(os.homedir(), '.adf'), 'bin', 'adf_launch.py');
const DEFAULT_CHECKER = [LAUNCHER, 'code-style', 'scripts/check_style.py'];

/** Nearest directory from the file upward that holds a code-style cache, or undefined. */
function findStyleRoot(filePath) {
	let directory = path.dirname(filePath);
	for (;;) {
		if (MANIFEST_RELATIVE_PATHS.some((relativePath) => fs.existsSync(path.join(directory, relativePath)))) {
			return directory;
		}
		const parent = path.dirname(directory);
		if (parent === directory) {
			return undefined;
		}
		directory = parent;
	}
}

/** Whether the file name ends with one of the configured endings. */
function hasCheckedSuffix(filePath, suffixes) {
	return suffixes.some((suffix) => filePath.endsWith(suffix));
}

/** The arguments that start the checker: the configured script, or the installed pack's one through the launcher. */
function resolveChecker(configuredPath) {
	return (configuredPath ? [configuredPath] : DEFAULT_CHECKER);
}

/**
 * Turns one check_style.py run into plain diagnostic records.
 *
 * Exit 0 and 1 carry findings. Exit 2 means the run measured nothing - for a
 * file of a profile the project did not select, that is the expected answer and
 * not an error - so it yields no diagnostics and a note for the log.
 */
function interpretRun(exitCode, stdout) {
	if (exitCode !== 0 && exitCode !== 1) {
		return { diagnostics: [], note: `check_style.py exited with ${exitCode}` };
	}

	let payload;
	try {
		payload = JSON.parse(stdout);
	} catch {
		return { diagnostics: [], note: 'check_style.py printed no JSON' };
	}

	const findings = (Array.isArray(payload.findings) ? payload.findings : []);
	const diagnostics = findings.map((finding) => ({
		line: Math.max(0, Number(finding.line) - 1),
		column: Math.max(0, Number(finding.column) - 1),
		isError: finding.severity === 'error',
		ruleId: String(finding.ruleId),
		message: `${finding.message} (${finding.profile} §${finding.section})`,
	}));
	return { diagnostics, note: undefined };
}

module.exports = {
	DEFAULT_CHECKER,
	findStyleRoot,
	hasCheckedSuffix,
	interpretRun,
	resolveChecker,
};
