'use strict';

/** Problems-panel diagnostics from the code-style plugin's check_style.py.
 *
 * Claude Code checks a file when Claude writes it, but nothing checks the code
 * a person types. A UEFN project has no commit hook either (Lore has none and
 * the editor commits on its own), so the editor is the one place a person's
 * Verse can be checked before it lands. This runs the same checker on open and
 * on save and shows what it reports; it never edits the file.
 *
 * Only files below a project that ran the code-style init skill are checked, and the
 * checker itself skips profiles the project did not select.
 */

const childProcess = require('child_process');
const path = require('path');
const vscode = require('vscode');

const { findStyleRoot, hasCheckedSuffix, interpretRun, resolveChecker } = require('./lib');
const { pythonCommand } = require('./vendored-modules/python-command/python-command');

// Upper bound for one checker run, in milliseconds.
const CHECK_TIMEOUT_MS = 30000;

/** Activates the diagnostics for the window. */
function activate(context) {
	const collection = vscode.languages.createDiagnosticCollection('code-style');
	const log = vscode.window.createOutputChannel('Code Style');

	// Latest run per file; a result that arrives after a newer run started is dropped.
	const generations = new Map();

	const configuration = () => vscode.workspace.getConfiguration('codeStyleDiagnostics');

	const check = (document, isExplicit) => {
		if (document.uri.scheme !== 'file') {
			return;
		}
		const filePath = document.uri.fsPath;
		if (!isExplicit && !hasCheckedSuffix(filePath, configuration().get('suffixes', ['.verse']))) {
			return;
		}
		const root = findStyleRoot(filePath);
		if (root === undefined) {
			if (isExplicit) {
				vscode.window.showInformationMessage('Code Style: no code-style cache above this file (run the code-style init skill).');
			}
			return;
		}

		const generation = (generations.get(filePath) || 0) + 1;
		generations.set(filePath, generation);

		const checker = resolveChecker(configuration().get('checkerPath', ''));
		// A Python the user set wins; empty (the default) takes the one the deploy recorded.
		const python = (configuration().get('pythonPath', '') || '').trim() || pythonCommand();
		const relative = path.relative(root, filePath);
		childProcess.execFile(
			python,
			[...checker, '--json', relative],
			{ cwd: root, timeout: CHECK_TIMEOUT_MS, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
			(error, stdout) => {
				if (generations.get(filePath) !== generation) {
					return;
				}
				if (error && typeof error.code !== 'number') {
					log.appendLine(`${relative}: check_style.py did not run: ${error.message}`);
					collection.delete(document.uri);
					return;
				}

				const exitCode = (error ? error.code : 0);
				const { diagnostics, note } = interpretRun(exitCode, stdout);
				if (note !== undefined) {
					log.appendLine(`${relative}: ${note}`);
				}
				collection.set(document.uri, diagnostics.map((record) => {
					const lineLength = (record.line < document.lineCount ? document.lineAt(record.line).text.length : 0);
					const range = new vscode.Range(
						record.line, Math.min(record.column, lineLength), record.line, Math.max(lineLength, record.column + 1),
					);
					const diagnostic = new vscode.Diagnostic(
						range,
						record.message,
						(record.isError ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning),
					);
					diagnostic.source = 'code-style';
					diagnostic.code = record.ruleId;
					return diagnostic;
				}));
			},
		);
	};

	context.subscriptions.push(
		collection,
		log,
		vscode.workspace.onDidSaveTextDocument((document) => check(document, false)),
		vscode.workspace.onDidOpenTextDocument((document) => {
			if (configuration().get('checkOnOpen', true)) {
				check(document, false);
			}
		}),
		vscode.workspace.onDidCloseTextDocument((document) => {
			generations.delete(document.uri.fsPath);
			collection.delete(document.uri);
		}),
		vscode.commands.registerCommand('codeStyleDiagnostics.checkFile', () => {
			const editor = vscode.window.activeTextEditor;
			if (editor) {
				check(editor.document, true);
			}
		}),
		vscode.commands.registerCommand('codeStyleDiagnostics.showLog', () => log.show()),
	);

	if (configuration().get('checkOnOpen', true)) {
		vscode.workspace.textDocuments.forEach((document) => check(document, false));
	}
}

function deactivate() {}

module.exports = { activate, deactivate };
