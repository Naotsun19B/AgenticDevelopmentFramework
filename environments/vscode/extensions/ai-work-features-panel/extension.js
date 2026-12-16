'use strict';

const path = require('path');
const vscode = require('vscode');
const parser = require('./vendored-modules/parser');
const { featureDisplayName } = require('./vendored-modules/feature-names/display');
const qaReader = require('./vendored-modules/qa-reader');
const manifest = require('./package.json');

const CONTEXT_KEY = 'aiWorkFeaturesPanel.hasFeatures';
const VIEW_TYPE = 'aiWorkFeaturesPanel.panel';
// The custom editor contributed by the local html-integrated-browser extension.
const HTML_VIEWER = 'Naotsun.htmlIntegratedBrowser';

let output;
// Every live Features panel. More than one can exist: a tab restored after a
// window reload is only revived once it is shown, so the open command can create
// a second panel next to a restored one that has not been revived yet. Tracking a
// single panel let the later one silently take over the updates of the other.
const panels = new Set();
// The panel the open command reveals: the one most recently focused.
let lastActive;
let refreshTimer;

function log(message) {
    if (output) {
        output.appendLine(message);
    }
}

function workspaceRoots() {
    return (vscode.workspace.workspaceFolders || []).map((folder) => folder.uri.fsPath);
}

async function refreshContext() {
    const roots = workspaceRoots().filter(parser.hasFeaturesDir);
    log('refreshContext: ' + roots.length + ' folder(s) with .ai-work/Features');
    await vscode.commands.executeCommand('setContext', CONTEXT_KEY, roots.length > 0);
}

function collect() {
    const folders = vscode.workspace.workspaceFolders || [];
    const roots = [];
    // Q&A can outlive the feature directory. Include names from both sources.
    const labels = new Map();
    function addLabel(name) {
        const label = featureDisplayName(name);
        if (label !== name) {
            labels.set(name, label);
        }
    }

    folders.forEach((folder) => {
        const root = folder.uri.fsPath;
        try {
            parser.workflowRoot(root);
        } catch (error) {
            vscode.window.showErrorMessage('Features Panel: ' + root + ': ' + error.message);
            return;
        }
        if (!parser.hasFeaturesDir(root)) {
            return;
        }
        let features = [];
        let knowledge = null;
        try {
            features = parser.readFeatures(root);
        } catch (error) {
            log('readFeatures failed for ' + root + ': ' + error.message);
        }
        try {
            knowledge = parser.readKnowledge(root);
        } catch (error) {
            log('readKnowledge failed for ' + root + ': ' + error.message);
        }
        let qa = { present: false, records: [], open: 0 };
        try {
            qa = qaReader.readQaLog(root);
        } catch (error) {
            log('readQaLog failed for ' + root + ': ' + error.message);
        }
        let workOrder = { present: false };
        try {
            workOrder = parser.readWorkOrder(root);
        } catch (error) {
            log('readWorkOrder failed for ' + root + ': ' + error.message);
        }
        features.forEach((feature) => addLabel(feature.name));
        for (const record of qa.records) {
            addLabel(record.feature);
            record.references.forEach((reference) => addLabel(reference.id));
        }
        roots.push({ name: folder.name, root: root, features: features, knowledge: knowledge, qa: qa, workOrder: workOrder });
    });
    return { roots: roots, labels: Object.fromEntries(labels), generatedAt: Date.now() };
}

function nonce() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let text = '';
    for (let i = 0; i < 32; i += 1) {
        text += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return text;
}

function panelHtml(webview, extensionPath) {
    const media = (name) => webview.asWebviewUri(vscode.Uri.file(path.join(extensionPath, 'media', name)));
    const token = nonce();
    return [
        '<!DOCTYPE html>',
        '<html lang="ja">',
        '<head>',
        '<meta charset="utf-8">',
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\';' +
            ' style-src ' + webview.cspSource + ';' +
            ' script-src \'nonce-' + token + '\';">',
        '<link rel="stylesheet" href="' + media('panel.css') + '">',
        '<title>Features</title>',
        '</head>',
        '<body>',
        '<div class="head">',
        '  <span class="title">Features</span>',
        '  <span class="path">v' + manifest.version + '</span>',
        '  <span class="path" id="subtitle"></span>',
        '  <span class="spacer"></span>',
        '  <button id="reload" title="Reload">⟳ Reload</button>',
        '</div>',
        '<div id="content"></div>',
        '<script nonce="' + token + '" src="' + media('panel.js') + '"></script>',
        '</body>',
        '</html>',
    ].join('\n');
}

// Sends fresh data to one panel, or to every panel when none is given.
function post(target) {
    const targets = target ? [target] : Array.from(panels);
    if (targets.length === 0) {
        return;
    }
    const payload = collect();
    targets.forEach((each) => {
        each.webview.postMessage({ type: 'data', payload: payload });
    });
}

function scheduleRefresh() {
    if (panels.size === 0) {
        return;
    }
    if (refreshTimer) {
        clearTimeout(refreshTimer);
    }
    // The workflow skills rewrite several documents in a row; coalesce the bursts.
    refreshTimer = setTimeout(() => {
        refreshTimer = undefined;
        post();
    }, 400);
}

// Open documents in the editor group the panel itself lives in, so panel and
// documents share one tab stack instead of splitting the editor area.
function targetColumn(source) {
    return source && typeof source.viewColumn === 'number'
        ? source.viewColumn
        : vscode.ViewColumn.Active;
}

async function openDocument(source, file, line) {
    const uri = vscode.Uri.file(file);
    const editor = await vscode.window.showTextDocument(uri, {
        viewColumn: targetColumn(source),
        preview: true,
    });
    if (typeof line === 'number' && line >= 0) {
        const position = new vscode.Position(line, 0);
        editor.selection = new vscode.Selection(position, position);
        editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
    }
}

async function openBehavior(source, file, isHtml) {
    const uri = vscode.Uri.file(file);
    if (!isHtml) {
        // The click focused the panel's group, so the in-place preview opens there.
        await vscode.commands.executeCommand('markdown.showPreview', uri);
        return;
    }
    try {
        // Prefer the integrated browser so the generated Behavior.html renders
        // instead of opening as text.
        await vscode.commands.executeCommand('vscode.openWith', uri, HTML_VIEWER, targetColumn(source));
    } catch (error) {
        log('openWith ' + HTML_VIEWER + ' failed: ' + error.message);
        await vscode.commands.executeCommand('vscode.open', uri, targetColumn(source));
    }
}

function panelOptions(context) {
    return {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.file(path.join(context.extensionPath, 'media'))],
    };
}

function adoptPanel(created, context) {
    panels.add(created);
    lastActive = created;
    // A panel restored after a window reload comes back without its options.
    created.webview.options = panelOptions(context);
    created.webview.html = panelHtml(created.webview, context.extensionPath);

    // Each handler answers the panel it belongs to, never a shared reference.
    created.webview.onDidReceiveMessage(async (message) => {
        try {
            if (message.type === 'ready' || message.type === 'refresh') {
                post(created);
            } else if (message.type === 'stageApproval') {
                const { root, revision, advance } = message;
                if (!vscode.workspace.isTrusted || !workspaceRoots().includes(root)) {
                    throw new Error('Stage approval requires a trusted workspace.');
                }
                const order = parser.readWorkOrder(root);
                if (!order.present || revision !== order.revision) {
                    post(created);
                    throw new Error('Work order changed. Review the new stage before approving.');
                }
                const action = advance ? 'Approve early start' : 'Revoke approval';
                const prompt = advance ?
                    'Make “' + order.advanceTo + '” current and leave earlier steps open?' :
                    'Return to the first unfinished stage?';
                const choice = await vscode.window.showWarningMessage(prompt, { modal: true, detail: order.file }, action);
                if (choice === action) {
                    if (vscode.workspace.textDocuments.some((doc) => doc.uri.fsPath === order.file && doc.isDirty)) {
                        throw new Error('Save your work order edits first.');
                    }
                    parser.setStageApproval(root, revision, advance);
                    post(created);
                }
            } else if (message.type === 'openBehavior') {
                await openBehavior(created, message.file, message.isHtml);
            } else if (message.type === 'openDocument') {
                await openDocument(created, message.file, message.line);
            } else if (message.type === 'copyCommand') {
                await vscode.env.clipboard.writeText(message.text);
                vscode.window.setStatusBarMessage('Copied: ' + message.text, 4000);
            }
        } catch (error) {
            log('message ' + message.type + ' failed: ' + error.message);
            vscode.window.showErrorMessage('Features Panel: ' + error.message);
        }
    }, undefined, context.subscriptions);

    created.onDidChangeViewState((event) => {
        if (event.webviewPanel.active) {
            lastActive = created;
        }
    }, undefined, context.subscriptions);

    // Closing one panel must leave the others registered.
    created.onDidDispose(() => {
        panels.delete(created);
        if (lastActive === created) {
            lastActive = Array.from(panels).pop();
        }
    }, undefined, context.subscriptions);
}

function createPanel(context) {
    adoptPanel(
        vscode.window.createWebviewPanel(VIEW_TYPE, 'Features', vscode.ViewColumn.Active, panelOptions(context)),
        context
    );
}

function activate(context) {
    output = vscode.window.createOutputChannel('AI Work Features Panel');
    context.subscriptions.push(output);

    context.subscriptions.push(
        vscode.commands.registerCommand('aiWorkFeaturesPanel.open', () => {
            if (lastActive) {
                lastActive.reveal(lastActive.viewColumn);
                post(lastActive);
                return;
            }
            createPanel(context);
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('aiWorkFeaturesPanel.refresh', () => {
            post();
        })
    );

    if (vscode.window.registerWebviewPanelSerializer) {
        context.subscriptions.push(
            vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, {
                deserializeWebviewPanel: async (restored) => {
                    adoptPanel(restored, context);
                },
            })
        );
    }

    // Features drives the grid; Knowledge/ADRs drive the header strip.
    const watcher = vscode.workspace.createFileSystemWatcher(`**/{${parser.WORKFLOW_ROOTS.join(',')}}/**`);
    watcher.onDidChange(scheduleRefresh, undefined, context.subscriptions);
    watcher.onDidCreate(() => {
        refreshContext();
        scheduleRefresh();
    }, undefined, context.subscriptions);
    watcher.onDidDelete(() => {
        refreshContext();
        scheduleRefresh();
    }, undefined, context.subscriptions);
    context.subscriptions.push(watcher);

    // The question-assist log, behind each feature's Q&A count, lives outside .ai-work
    // (in .agents, and in the legacy .claude for logs written before the move).
    const logRoots = qaReader.QA_LOG_DIRS.map((dir) => dir.split(path.sep).join('/'));
    const qaWatcher = vscode.workspace.createFileSystemWatcher(`**/{${logRoots.join(',')}}/*.jsonl`);
    qaWatcher.onDidChange(scheduleRefresh, undefined, context.subscriptions);
    qaWatcher.onDidCreate(scheduleRefresh, undefined, context.subscriptions);
    qaWatcher.onDidDelete(scheduleRefresh, undefined, context.subscriptions);
    context.subscriptions.push(qaWatcher);

    context.subscriptions.push(
        vscode.workspace.onDidChangeWorkspaceFolders(() => {
            refreshContext();
            scheduleRefresh();
        })
    );

    refreshContext();
}

function deactivate() {
    if (refreshTimer) {
        clearTimeout(refreshTimer);
    }
}

module.exports = { activate: activate, deactivate: deactivate };
