'use strict';

// VS Code has no hook for "double-clicked a file in the Explorer". The only
// place to intervene is the editor that opens as a result, so this registers a
// custom editor for *.html and, when it resolves, hands the file to the
// integrated browser and closes the placeholder tab it was given.
//
// The browser command is built into VS Code:
//   workbench.action.browser.openFile  ("Open in Integrated Browser")
// It is the same command as the Explorer context menu entry, and it accepts the
// file URI directly.
//
// The editor is registered with priority "default", so VS Code routes a
// double-click here without any setting in the user's settings.json. The plain
// text editor stays reachable through "Open With…", and a user who would rather
// have it by default sets "workbench.editorAssociations" to "default" for *.html.

const vscode = require('vscode');

const VIEW_TYPE = 'Naotsun.htmlIntegratedBrowser';
const OPEN_IN_BROWSER = 'workbench.action.browser.openFile';

const provider = {
    openCustomDocument(uri) {
        return { uri, dispose() {} };
    },

    async resolveCustomEditor(document, webviewPanel) {
        // Shown only for the instant before the panel is disposed, and if the
        // browser command is unavailable this is what the user is left with.
        webviewPanel.webview.options = { enableScripts: false };
        webviewPanel.webview.html =
            '<!DOCTYPE html><html><body style="font-family: sans-serif; padding: 1rem;">'
            + 'Opening in the integrated browser…</body></html>';

        try {
            await vscode.commands.executeCommand(OPEN_IN_BROWSER, document.uri);
        } catch (error) {
            vscode.window.showErrorMessage(
                `Could not open ${document.uri.fsPath} in the integrated browser: ${error.message}. `
                + 'Right-click the file and choose "Open With…" to use the text editor instead.'
            );
            return;
        }

        // The browser opened in its own tab; this placeholder has no further use.
        webviewPanel.dispose();
    },
};

function activate(context) {
    context.subscriptions.push(
        vscode.window.registerCustomEditorProvider(VIEW_TYPE, provider, {
            supportsMultipleEditorsPerDocument: false,
            webviewOptions: { retainContextWhenHidden: false },
        })
    );
}

function deactivate() {}

module.exports = { activate, deactivate };
