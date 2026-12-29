'use strict';

// Reads workflow documents in both layouts and turns them
// into the summary the Features views render. It lives here, next to the skills
// that define the document format, so a format change and its reader change
// together.
//
// Consumers copy this file into their own build at deploy time instead of
// requiring it from here: vscode-toolbox vendors it as the Features panel
// extension's parser.js, and paseo-toolbox as the Features Paseo plugin's server
// module. Keep it plain CommonJS on Node built-ins only (no vscode, no DOM), so
// every consumer and the tests can load it under plain node.

const fs = require('fs');
const { createHash, randomUUID } = require('crypto');
const path = require('path');

// Current generation first, legacy second. The first name that exists wins.
const TASK_FILES = ['Tasks.md', 'ImplPlan.md'];
const CHECK_FILES = ['Checks.md', 'TestPlan.md'];
const DECISION_FILES = ['Decisions.md'];
// Behavior.html is generated from Behavior.md by workflow's render_behavior_html.py.
const BEHAVIOR_FILES = ['Behavior.html', 'Behavior.md'];
// A Direct-route feature (workflow lib/routes.md) keeps everything in one file:
// its "## 作業" section reads as Tasks, "## 確認" as Checks, and the
// "### DEC-" entries under "## 判断" as Decisions.
const NOTES_FILE = 'Notes.md';
const NOTES_TASK_SECTION = '作業';
const NOTES_CHECK_SECTION = '確認';
// A Lite-route feature marks its Architecture.md with "**ルート**: Lite".
const ROUTE_LINE = /^\s*(?:\*\*)?(?:ルート|Route)(?:\*\*)?\s*[:：]\s*(Full|Lite|Direct)\b/i;

const CHECKBOX = /^(\s*)- \[([ xX])\]\s*(.*)$/;
const HEADING = /^(#{2,4})\s+(.*?)\s*#*$/;
// "T-101: ..." / "C-405: ..." / "タスク1: ..." — the id is the label before the colon.
const ITEM_ID = /^([A-Za-z][A-Za-z0-9]*-\d+|タスク\d+|テスト[\d-]+)\s*[:：]\s*(.*)$/;
// round-model.md writes entries as "### DEC-012: <title>" with plain
// "- ステータス: 決定" fields; older files may use "## DEC-" and bold keys,
// so both spellings are accepted.
const DECISION_HEADING = /^#{2,3}\s+(DEC-\d+)\s*[:：]?\s*(.*)$/;
const DECISION_STATUS = /^[-*]\s*(?:\*\*)?(?:ステータス|Status)(?:\*\*)?\s*[:：]\s*(.*)$/;
// A held item carries a "> ⏸ 保留: <reason>（DEC-NNN）" line under the task, or
// "結果: 保留 → DEC-NNN" under the check. Both are round-model.md conventions.
const HELD_MARK = /(⏸|保留|Pending|On hold)/i;
// "結果: 対象外 → DEC-NNN（理由）" — agreed with the user not to run this item.
// Unlike 保留 it is settled, so it is terminal and stays off the attention view.
// Older files spell it "**対象外（2026-08-25 ユーザー決定）**", hence the loose match.
const SKIPPED_MARK = /(対象外|Out of scope|Skipped)/i;
// TestPlan.md has no checkboxes; its items are "#### テスト1-1: ..." headings.
const LEGACY_ITEM_HEADING = /^#{3,5}\s+((?:テスト|Test)[\d\-.]+)\s*[:：]?\s*(.*)$/;

function readLines(file) {
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
}


// Resolve real spellings even on case-insensitive filesystems. Never merge two trees.
const WORKFLOW_ROOTS = ['.agents/workflow', '.ai-work'];

function workflowRoot(workspace) {
    const roots = WORKFLOW_ROOTS.map((name) => path.join(workspace, name)).filter(fs.existsSync);
    if (roots.length > 1 && fs.realpathSync(roots[0]) !== fs.realpathSync(roots[1])) {
        throw new Error('Conflicting workflow roots: .agents/workflow and .ai-work');
    }
    return roots[0] || path.join(workspace, WORKFLOW_ROOTS[0]);
}

function documentPath(directory, ...parts) {
    return parts.reduce((parent, name) => {
        const modern = name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
        const names = fs.existsSync(parent) ? fs.readdirSync(parent) : [];
        const matches = names.filter((entry) => entry === modern || entry === name);
        if (matches.length > 1) {
            throw new Error('Conflicting workflow names in ' + parent + ': ' + matches.join(', '));
        }
        return path.join(parent, matches[0] || name);
    }, directory);
}

function workflowPath(workspace, ...parts) {
    return documentPath(workflowRoot(workspace), ...parts);
}

// The status token is the only source of state. The checkbox is a human-readable cross-check.
const STATUS = {
    tasks: { todo: 'todo', 'in-progress': 'todo', done: 'done', 'on-hold': 'held', skipped: 'skipped' },
    checks: { 'not-run': 'todo', 'in-progress': 'todo', passed: 'done', failed: 'fail',
        'awaiting-manual': 'manual', 'on-hold': 'held', skipped: 'skipped', 'out-of-environment': 'skipped' },
    decisions: { decided: 'done', 'on-hold': 'held', superseded: 'done' },
};

function documentVersion(lines, kind) {
    if (lines[0] !== '---') {
        return 1;
    }
    const end = lines.indexOf('---', 1);
    const header = lines.slice(1, end < 0 ? undefined : end);
    if (!header.some((line) => /^\s*(?:schema-version|document-type)\s*:/.test(line))) {
        return 1;
    }
    if (end < 0 || header.filter((line) => /^schema-version\s*:/.test(line)).length !== 1 ||
        !header.includes('schema-version: 2') || header.filter((line) => /^document-type\s*:/.test(line)).length !== 1 ||
        !header.includes('document-type: ' + kind)) {
        throw new Error('Invalid or unsupported schema-version / document-type for ' + kind);
    }
    const flags = exampleLineFlags(lines);
    lines.forEach((line, index) => {
        if (index <= end || flags[index]) {
            lines[index] = '';
        }
    });
    if (kind === 'notes' && (!lines.includes('## 作業') || !lines.includes('## 確認'))) {
        throw new Error('Missing notes section: 作業 / 確認');
    }
    return 2;
}

function strictStatus(lines, index, end, kind, id, ids, done) {
    const error = (reason) => new Error('Line ' + (index + 1) + ' (' + kind + '): ' + reason);
    if (!id || ids.has(id)) {
        throw error('missing or duplicate ID ' + id);
    }
    ids.add(id);
    const prefix = kind === 'decisions' ? '- status: ' : '  - status: ';
    const field = lines[index + 1] || '';
    const token = field.slice(prefix.length);
    if (!field.startsWith(prefix) || !Object.hasOwn(STATUS[kind], token)) {
        throw error('expected ' + prefix + Object.keys(STATUS[kind]).join(' | '));
    }
    for (let i = index + 2; i < end && !/^#{1,6}\s/.test(lines[i]); i += 1) {
        if (/^\s*-\s+status\s*:/i.test(lines[i])) {
            throw error('duplicate status');
        }
    }
    if (done !== undefined && done !== (STATUS[kind][token] === 'done')) {
        throw error('checkbox disagrees with ' + token);
    }
    return token;
}

function firstExisting(dir, names) {
    for (const name of names) {
        const candidate = documentPath(dir, name);
        if (fs.existsSync(candidate)) {
            return { name: path.basename(candidate), file: candidate };
        }
    }
    return null;
}

function stripMarkdown(text) {
    return text
        .replace(/`([^`]*)`/g, '$1')
        .replace(/\*\*([^*]*)\*\*/g, '$1')
        .replace(/\*([^*]*)\*/g, '$1')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .trim();
}

// The trailing lines of one checkbox item: everything up to the next checkbox at
// the same level or the next heading. That block is where the hold marker and the
// "結果:" line of Checks.md live.
//
// Returns 'skipped' | 'held' | 'fail' | 'manual' | '' (round-model.md result conventions):
//   結果: 対象外 → DEC-NNN（理由）   → skipped
//   結果: 保留 → DEC-NNN            → held   (also "> ⏸ 保留:" under a task)
//   結果: Fail → DEC-NNN で修正中    → fail
//   結果: 手動確認待ち（...）        → manual
function blockState(lines, from, to) {
    let state = '';
    for (let i = from; i < to; i += 1) {
        const line = lines[i];
        const isResult = /(結果|Result)\s*[:：]/.test(line);
        const isQuote = /^\s*>/.test(line);
        if (!isResult && !isQuote) {
            continue;
        }
        // Only the documented shapes count, so that a task merely *mentioning*
        // 保留 or Fail in its description is not miscounted.
        //
        // 対象外 is tested before 保留: a skipped item often explains what was
        // held or deferred alongside it, and mistaking one for the other flips
        // the meaning (settled vs still open).
        if (SKIPPED_MARK.test(line)) {
            return 'skipped';
        }
        if (HELD_MARK.test(line)) {
            return 'held';
        }
        if (isResult && /(手動確認待ち|Awaiting manual)/i.test(line)) {
            state = state || 'manual';
        } else if (isResult && /\bFail\b/i.test(line)) {
            state = state || 'fail';
        }
    }
    return state;
}

/**
 * The Markdown written under an item: from `from` up to `to` (exclusive) or the
 * first heading of `maxLevel` or shallower, outside code fences. Hosts without an
 * editor unfold this in place of opening the file at the item's line.
 */
function blockDetail(lines, from, to, maxLevel) {
    const body = [];
    let inFence = false;
    for (let index = from; index < to; index += 1) {
        const line = lines[index];
        if (/^\s*(```|~~~)/.test(line)) {
            inFence = !inFence;
        }
        const heading = inFence ? null : /^(#{1,6})\s/.exec(line);
        if (heading && heading[1].length <= maxLevel) {
            break;
        }
        // The round markers are notes to the skills, not text for a reader.
        if (!/^\s*<!--.*-->\s*$/.test(line)) {
            body.push(line);
        }
    }
    const filled = body.filter((line) => line.trim() !== '');
    if (filled.length === 0) {
        return '';
    }
    const indent = Math.min.apply(null, filled.map((line) => /^\s*/.exec(line)[0].length));
    return body.map((line) => line.slice(indent)).join('\n').trim();
}

/**
 * Parse a checkbox-driven document (Tasks.md / Checks.md / ImplPlan.md).
 *
 * Only checkboxes at the shallowest indent found in the file are counted, so a
 * nested sub-checklist never inflates the totals.
 */
function parseChecklist(file) {
    const lines = readLines(file);
    const kind = /^(checks|test-?plan)\./i.test(path.basename(file)) ? 'checks' : 'tasks';
    return parseChecklistLines(lines, documentVersion(lines, kind), kind);
}

function parseChecklistLines(lines, version, kind) {
    const ids = new Set();
    const raw = [];
    let minIndent = null;

    lines.forEach((line, index) => {
        const match = CHECKBOX.exec(line);
        if (version === 2 && /^[-*+]\s+\[/.test(line) && !match) {
            throw new Error('Line ' + (index + 1) + ': invalid checkbox');
        }
        if (!match) {
            return;
        }
        const indent = match[1].replace(/\t/g, '    ').length;
        if (minIndent === null || indent < minIndent) {
            minIndent = indent;
        }
        raw.push({ index: index, indent: indent, done: match[2].toLowerCase() === 'x', body: match[3] });
    });

    const groups = [];
    if (version === 2 && raw.length && !lines.slice(0, raw[0].index).some((line) => HEADING.test(line))) {
        groups.push({ title: 'Items', line: -1, total: 0, inScope: 0, done: 0, held: 0, skipped: 0, items: [] });
    }
    let current = null;
    const groupByLine = new Map();

    lines.forEach((line, index) => {
        const match = HEADING.exec(line);
        if (!match) {
            return;
        }
        current = { title: stripMarkdown(match[2]), line: index, total: 0, inScope: 0, done: 0, held: 0, skipped: 0, items: [] };
        groups.push(current);
        groupByLine.set(index, current);
    });

    function groupFor(lineIndex) {
        let found = null;
        for (const group of groups) {
            if (group.line < lineIndex) {
                found = group;
            } else {
                break;
            }
        }
        return found;
    }

    // Markers one round appends to the *other* round's plan, asking for it to be
    // re-planned. Each file carries only its own spelling and the consumer differs
    // (behavior-doc.md 「要追補マーカー仕様」/「要実装マーカー仕様」):
    //   Checks.md  <!-- 要追補: --> appended by implement, consumed by plan-checks
    //   Tasks.md   <!-- 要実装: --> appended by test,      consumed by plan-tasks
    // Both mean the same thing here — this plan is missing work that was already
    // requested — so one count serves both files.
    const stale = lines.filter((line) => /<!--\s*(要追補|要実装)[:：]/.test(line)).length;

    const items = raw.filter((entry) => entry.indent === minIndent);
    if (version === 2 && items.some((entry) => entry.indent !== 0)) {
        throw new Error('Top-level items must start at column 1');
    }
    let total = 0;
    // Everything still in scope: `total` minus the items ruled 対象外. Progress is
    // reported against this rather than against `total`, because round-model.md
    // makes 対象外 a settled decision - the checkbox deliberately stays `- [ ]`
    // since the item was never done, so counting it as done would claim a pass
    // that never happened, while leaving it in the denominator would strand the
    // ratio one short of full forever. 保留 and 手動確認待ち stay in the
    // denominator on purpose: those are still owed to the user.
    let inScope = 0;
    let done = 0;
    let held = 0;
    let skipped = 0;
    let fail = 0;
    let manual = 0;
    const gates = { total: 0, done: 0 };

    items.forEach((entry, ordinal) => {
        const nextIndex = ordinal + 1 < items.length ? items[ordinal + 1].index : lines.length;
        const idMatch = version === 2 ? /^([TCG]-\d+)[:：]\s*(.+)$/.exec(entry.body) : ITEM_ID.exec(entry.body);
        if (version === 2 && idMatch && (kind === 'checks') !== idMatch[1].startsWith('C-')) {
            throw new Error('Line ' + (entry.index + 1) + ': unexpected item ID ' + idMatch[1]);
        }
        const item = {
            id: idMatch ? idMatch[1] : '',
            text: stripMarkdown(idMatch ? idMatch[2] : entry.body),
            line: entry.index,
            state: 'todo',
            detail: blockDetail(lines, entry.index + 1, nextIndex, 6),
        };
        if (version === 2) {
            item.status = strictStatus(lines, entry.index, nextIndex, kind, item.id, ids, entry.done);
        }
        if (entry.done) {
            item.state = 'done';
            done += 1;
        } else {
            const state = version === 2 ? STATUS[kind][item.status] : blockState(lines, entry.index + 1, nextIndex);
            if (state === 'skipped') {
                item.state = 'skipped';
                skipped += 1;
            } else if (state === 'held') {
                item.state = 'held';
                held += 1;
            } else if (state === 'fail') {
                item.state = 'fail';
                fail += 1;
            } else if (state === 'manual') {
                item.state = 'manual';
                manual += 1;
            }
        }
        total += 1;
        inScope += item.state === 'skipped' ? 0 : 1;
        // Phase gates (G-###) are the lead's self-check items in Tasks.md.
        if (/^G-\d+$/.test(item.id)) {
            gates.total += 1;
            gates.done += entry.done ? 1 : 0;
        }

        const group = groupFor(entry.index);
        if (group) {
            group.total += 1;
            group.done += entry.done ? 1 : 0;
            group.held += item.state === 'held' ? 1 : 0;
            // Counted per group as well, so a phase made mostly of 対象外 items
            // can be told apart from one that is genuinely unfinished, and so a
            // phase whose remainder is all 対象外 reads as finished.
            group.skipped += item.state === 'skipped' ? 1 : 0;
            group.inScope += item.state === 'skipped' ? 0 : 1;
            group.items.push(item);
        }
    });

    const populated = groups.filter((group) => group.total > 0);

    // Legacy TestPlan.md drives its items with headings instead of checkboxes.
    // There is no progress to report, but the item count is still worth showing.
    if (total === 0 && version !== 2) {
        const headingItems = [];
        lines.forEach((line, index) => {
            const match = LEGACY_ITEM_HEADING.exec(line);
            if (match) {
                headingItems.push({
                    id: match[1],
                    text: stripMarkdown(match[2]),
                    line: index,
                    state: 'unknown',
                    detail: blockDetail(lines, index + 1, lines.length, /^#+/.exec(line)[0].length),
                });
            }
        });
        if (headingItems.length > 0) {
            return {
                kind: 'countOnly',
                total: headingItems.length,
                // Legacy documents have no result lines, so nothing can be 対象外
                // and everything counted is in scope.
                inScope: headingItems.length,
                done: 0,
                held: 0,
                skipped: 0,
                groups: [{
                    title: 'Items', line: 0, total: headingItems.length, inScope: headingItems.length,
                    done: 0, held: 0, skipped: 0, items: headingItems,
                }],
            };
        }
    }

    return {
        kind: 'checklist', total: total, inScope: inScope, done: done, held: held, skipped: skipped,
        fail: fail, manual: manual, gates: gates, stale: stale, groups: populated,
    };
}

/** Parse Decisions.md into DEC entries plus the "needs a human" count. */
function parseDecisions(file) {
    const lines = readLines(file);
    return parseDecisionLines(lines, documentVersion(lines, 'decisions'));
}

function parseDecisionLines(lines, version) {
    const ids = new Set();
    const entries = [];
    let current = null;

    lines.forEach((line, index) => {
        const heading = DECISION_HEADING.exec(line);
        if (version === 2 && /^#{2,3}\s+DEC\b/.test(line) && !heading) {
            throw new Error('Line ' + (index + 1) + ': invalid decision ID');
        }
        if (heading) {
            current = { id: heading[1], title: stripMarkdown(heading[2]), status: '', held: false, line: index };
            if (version === 2) {
                current.status = strictStatus(lines, index, lines.length, 'decisions', current.id, ids);
                current.held = current.status === 'on-hold';
            }
            entries.push(current);
            return;
        }
        if (!current || current.status) {
            return;
        }
        const status = DECISION_STATUS.exec(line);
        if (status) {
            current.status = stripMarkdown(status[1]);
            // round-model.md: status 保留 is exactly the set that goes into the
            // "人間確認バッチ" at the end of a round.
            current.held = /保留|Pending|On hold/i.test(current.status);
        }
    });

    entries.forEach((entry) => {
        entry.detail = blockDetail(lines, entry.line + 1, lines.length, /^#+/.exec(lines[entry.line])[0].length);
    });

    return {
        total: entries.length,
        held: entries.filter((entry) => entry.held).length,
        entries: entries,
    };
}

function statSafe(file) {
    try {
        return fs.statSync(file).mtimeMs;
    } catch (error) {
        return 0;
    }
}

function readSection(dir, names, parse) {
    const found = firstExisting(dir, names);
    if (!found) {
        return { present: false };
    }
    try {
        const parsed = parse(found.file);
        parsed.present = true;
        parsed.source = found.name;
        parsed.file = found.file;
        parsed.legacy = names.slice(1).some((name) => documentPath(dir, name) === found.file);
        parsed.mtime = statSafe(found.file);
        return parsed;
    } catch (error) {
        return { present: false, error: String(error && error.message ? error.message : error), source: found.name };
    }
}

/**
 * Every workflow skill whose call condition the feature currently satisfies —
 * several at once are normal. target tells the panel what the argument is: the
 * project root plus the feature name ('root') or the feature directory ('dir').
 *
 * Conditions (agreed 2026-08-25):
 *   finalize-draft  Architecture.md がまだ無い
 *   plan-tasks      設計済みで Tasks.md が無い / Tasks.md に要実装マーカーが残っている
 *   plan-checks     設計済みで Checks.md が無い / Checks.md に要追補マーカーが残っている
 *   implement       Tasks.md に未解決の項目（todo / fail）が残っている
 *   test            Checks.md に未解決の項目（todo / fail）が残っている
 *   make-report     Tasks / Checks の全項目が終端状態（✔ done / ⏸ held / 👤 manual / ⊘ skipped）
 *                   かつ、どちらにも未処理のマーカーが残っていない
 */
function computeBadges(featureDir, tasks, checks, route) {
    const has = (name) => fs.existsSync(documentPath(featureDir, name));
    const architecture = has('Architecture.md') || has('Design.md');
    const isList = (s) => s.present && s.kind === 'checklist';
    // done / held / manual / skipped are terminal; todo and fail still need a
    // round. 対象外 counts as terminal because it is a settled decision, not an
    // unfinished item — leaving it out would block make-report forever. It is
    // already absent from inScope, so only held and manual are subtracted here.
    const unresolvedCount = (s) => s.inScope - s.done - s.held - s.manual;
    const unresolved = (s) => isList(s) && unresolvedCount(s) > 0;
    const settled = (s) => isList(s) && s.total > 0 && unresolvedCount(s) <= 0;

    // Direct: quick-fix implements and tests in one round, so it is the only
    // skill until both sections of Notes.md are settled.
    if (route === 'direct') {
        if (unresolved(tasks) || unresolved(checks)) {
            return [{ skill: 'quick-fix', target: 'root' }];
        }
        return settled(tasks) && settled(checks) ? [{ skill: 'make-report', target: 'root' }] : [];
    }

    // Lite: discuss-draft writes Architecture.md and Tasks.md together, and
    // implement writes Checks.md at the end of its round, so plan-checks is
    // never the next step and a missing Checks.md still points at implement.
    if (route === 'lite') {
        const lite = [];
        if (!tasks.present) {
            lite.push({ skill: 'plan-tasks', target: 'dir' });
        }
        if (unresolved(tasks) || (settled(tasks) && !checks.present)) {
            lite.push({ skill: 'implement', target: 'root' });
        }
        if (unresolved(checks)) {
            lite.push({ skill: 'test', target: 'root' });
        }
        if (settled(tasks) && settled(checks)) {
            lite.push({ skill: 'make-report', target: 'root' });
        }
        return lite;
    }

    const badges = [];
    if (!architecture) {
        badges.push({ skill: 'finalize-draft', target: 'root' });
    }
    if (architecture && (!tasks.present || (isList(tasks) && tasks.stale > 0))) {
        badges.push({ skill: 'plan-tasks', target: 'dir' });
    }
    if (architecture && (!checks.present || (isList(checks) && checks.stale > 0))) {
        badges.push({ skill: 'plan-checks', target: 'dir' });
    }
    if (unresolved(tasks)) {
        badges.push({ skill: 'implement', target: 'root' });
    }
    if (unresolved(checks)) {
        badges.push({ skill: 'test', target: 'root' });
    }
    // A pending marker on either plan means work was already requested but never
    // planned, so the feature is not ready to be closed out (make-report/SKILL.md
    // Step 2b refuses on the same condition).
    if (settled(tasks) && settled(checks) && !(tasks.stale > 0) && !(checks.stale > 0)) {
        badges.push({ skill: 'make-report', target: 'root' });
    }
    return badges;
}

// DecisionsTbd.md entries are "## D-123 <title>" sections and Backlog.md
// entries are "## B-123 <title>" sections, both carrying a P0-P3 priority in
// the heading; ADR files are named YYYY-MM-DD-<slug>.md so a lexicographic
// sort is chronological.
const TBD_HEADING = /^##\s+(D-\d+)\b/;
const BACKLOG_HEADING = /^##\s+(B-\d+)\b/;

/** Count the open entries of one registry ledger by priority. */
function readLedger(file, heading) {
    if (!fs.existsSync(file)) {
        return { present: false };
    }
    const counts = { total: 0, p0: 0, p1: 0, p2: 0, p3: 0 };
    let inEntry = false;
    readLines(file).forEach((line) => {
        if (heading.test(line)) {
            counts.total += 1;
            // The priority usually sits in the heading itself:
            // "## D-106 <title>（P2・問い合わせ）".
            const inHeading = /\bP([0-3])\b/.exec(line);
            if (inHeading) {
                counts['p' + inHeading[1]] += 1;
                inEntry = false;
            } else {
                inEntry = true;
            }
            return;
        }
        if (/^#{1,2}\s/.test(line)) {
            inEntry = false;
            return;
        }
        // Fallback: a "- 優先度: P1" field line inside the section body.
        if (inEntry && /(優先度|Priority)/.test(line)) {
            const priority = /\bP([0-3])\b/.exec(line);
            if (priority) {
                counts['p' + priority[1]] += 1;
                inEntry = false;
            }
        }
    });
    return {
        present: true, file: file, mtime: statSafe(file),
        total: counts.total, p0: counts.p0, p1: counts.p1, p2: counts.p2, p3: counts.p3,
    };
}

/** Read the persistent Knowledge layer of one workspace root. */
function readKnowledge(workspaceRoot) {
    const knowledgeDir = workflowPath(workspaceRoot, 'Knowledge');
    const tbd = readLedger(documentPath(knowledgeDir, 'DecisionsTbd.md'), TBD_HEADING);
    const backlog = readLedger(documentPath(knowledgeDir, 'Backlog.md'), BACKLOG_HEADING);

    const adrDir = workflowPath(workspaceRoot, 'ADRs');
    let adr = { present: false, count: 0 };
    try {
        const names = fs.readdirSync(adrDir)
            .filter((name) => name.toLowerCase().endsWith('.md'))
            .sort();
        if (names.length > 0) {
            const latest = names[names.length - 1];
            adr = {
                present: true, count: names.length,
                latestName: latest.replace(/\.md$/i, ''),
                latestFile: path.join(adrDir, latest),
            };
        }
    } catch (error) {
        // no ADRs directory yet
    }
    return { tbd: tbd, backlog: backlog, adr: adr };
}

// ---- WorkOrder.md: the order the open D-### / B-### entries are taken up in ----
// The rules mirror workflow's scripts/work_order.py, which audits the file: three
// level-2 sections recognised by name (a leading "1." is allowed), stages as
// level-3 headings of the order section, and a line owning the IDs it starts with
// ("B-128 / B-123 <name>" is a bundle taken up as one feature). Lines inside HTML
// comments and fenced code are examples and are skipped.

const WORK_ORDER_SECTIONS = [['order', '作業順'], ['unplaced', '未配置'], ['outside', '順序の外']];
const WORK_ORDER_SECTION_HEADING = /^##\s+(?:\d+\.\s*)?(.+?)\s*$/;
const WORK_ORDER_STAGE_HEADING = /^###\s+(.+?)\s*$/;
const ADVANCE_MARK = '（先行着手承認済み）';
const WORK_ORDER_CHECKBOX = /^- \[([ xX])\] (.*)$/;
const WORK_ORDER_BULLET = /^- (.*)$/;
const WORK_ORDER_ROW = /^\|([^|]*)\|/;
const WORK_ORDER_LEADING_IDS = /^\s*(?:~~)?([DB]-\d{3}(?:\s*[/+]\s*[DB]-\d{3})*)(?!\d)/;
const WORK_ORDER_CONDITION = /^次へ進む条件\s*[:：]\s*(.*)$/;
// Marks a step that does not wait for the steps above it in its stage.
const WORK_ORDER_PARALLEL = '並行可';
const REGISTRY_HEADING = /^##\s+([DB]-\d{3})\s+(.*?)\s*$/;
// The ledger heading ends in its priority, "（P1）" or "（P2・問い合わせ）".
const REGISTRY_PRIORITY_SUFFIX = /（P[0-3][^）]*）\s*$/;
// An archive heading left behind by a migration, not a closure.
const REGISTRY_TOMBSTONE = /（移管・[DB]-\d{3}）\s*$/;

/** For each line, whether it sits inside an HTML comment or a fenced code block. */
function exampleLineFlags(lines) {
    const flags = [];
    let isInComment = false;
    let isInFence = false;
    lines.forEach((line) => {
        flags.push(isInComment || isInFence);
        if (!isInComment && /^\s*(```|~~~)/.test(line)) {
            isInFence = !isInFence;
        }
        if (isInFence) {
            return;
        }
        let position = 0;
        for (;;) {
            if (isInComment) {
                const end = line.indexOf('-->', position);
                if (end < 0) {
                    break;
                }
                isInComment = false;
                position = end + 3;
            } else {
                const start = line.indexOf('<!--', position);
                if (start < 0) {
                    break;
                }
                isInComment = true;
                position = start + 4;
            }
        }
    });
    return flags;
}

/** Registry headings and their zero-based navigation targets, excluding examples. */
function registryHeadings(file) {
    if (!fs.existsSync(file)) {
        return [];
    }
    const lines = readLines(file);
    const flags = exampleLineFlags(lines);
    const headings = [];
    lines.forEach((line, index) => {
        const match = flags[index] ? null : REGISTRY_HEADING.exec(line);
        if (match) {
            headings.push({ id: match[1], title: match[2], target: { file, line: index } });
        }
    });
    return headings;
}

/** Which IDs are open (with their titles) and which are closed, across both registries. */
function registryState(workspaceRoot) {
    const knowledgeDir = workflowPath(workspaceRoot, 'Knowledge');
    const open = new Map();
    const closed = new Map();
    ['DecisionsTbd.md', 'Backlog.md'].forEach((name) => {
        registryHeadings(documentPath(knowledgeDir, name)).forEach((heading) => {
            open.set(heading.id, heading);
        });
    });
    ['DecisionsArchive.md', 'BacklogArchive.md'].forEach((name) => {
        registryHeadings(documentPath(knowledgeDir, 'Archives', name)).forEach((heading) => {
            if (!REGISTRY_TOMBSTONE.test(heading.title)) {
                closed.set(heading.id, heading);
            }
        });
    });
    return { open: open, closed: closed };
}

/** The feature directory implementing `id`, named "<ID>-<name>", if there is one. */
function featureDirectoryOf(workspaceRoot, id) {
    try {
        const names = fs.readdirSync(workflowPath(workspaceRoot, 'Features'));
        return names.sort().find((name) => name.toUpperCase().startsWith(id + '-')) || null;
    } catch (error) {
        return null;
    }
}

/**
 * The command that takes up a step, from its IDs still open: decide for the first
 * one when it is a D-### (decide settles one entry per run), otherwise
 * discuss-draft with every open ID joined as "B-003 / B-002", the way a bundled
 * WorkOrder.md line writes them. Null for a step with no open ID, which is done by hand.
 */
function workOrderCommand(openIds) {
    if (openIds.length === 0) {
        return null;
    }
    const first = openIds[0];
    if (first.startsWith('D-')) {
        return '/workflow:decide ' + first;
    }
    return '/workflow:discuss-draft ' + openIds.join(' / ');
}

// A migrated document never infers prerequisites from its prose or handling notes.
const ORDER_PREREQUISITES_VERSION = '<!-- work-order: prerequisites-v1 -->';
const ORDER_PREREQUISITES = /（前提: ([DB]-\d{3}(?: \/ [DB]-\d{3})*)）/g;

// In legacy documents a marked list or a timing/decision clause denotes prerequisites. Other IDs
// in the explanation can refer to examples, follow-up work or editing history.
const ORDER_ID_LIST = /[DB]-\d{3}\b(?:\s*(?:[/+／,、，・]|と|および)\s*[DB]-\d{3}\b)*/;
const ORDER_DEPENDENCY = new RegExp(
    '(?:前提条件|前提|依存先|依存)\\s*(?:[:：]|の|は)\\s*(' + ORDER_ID_LIST.source + ')' +
    '|\\b(' + ORDER_ID_LIST.source + ')(?=\\s*(?:の決定|(?:の)?(?:コミット|完了|実装|承認|マージ)?(?:の)?後|に依存|が前提))',
    'g'
);
const ORDER_ID_ONLY_NOTE = new RegExp(
    '[（(]\\s*(?:前提条件|前提|依存先|依存)\\s*[:：]\\s*' + ORDER_ID_LIST.source + '\\s*[）)]', 'g'
);

/** Keep prerequisites separate from the IDs that determine commands and progress. */
function orderDescription(rawText, ownedIds, describeId, hasExplicitPrerequisites, note = '') {
    const text = stripMarkdown(rawText);
    const dependencies = new Set();
    const matches = hasExplicitPrerequisites
        ? rawText.matchAll(ORDER_PREREQUISITES)
        : (text + '\n' + note).matchAll(ORDER_DEPENDENCY);
    for (const match of matches) {
        for (const id of (match[1] || match[2]).match(/[DB]-\d{3}/g)) {
            if (!ownedIds.includes(id)) {
                dependencies.add(id);
            }
        }
    }
    return {
        ids: ownedIds.map(describeId),
        dependencies: Array.from(dependencies, describeId),
        text: hasExplicitPrerequisites
            ? stripMarkdown(rawText.replace(ORDER_PREREQUISITES, ''))
            : text.replace(ORDER_ID_ONLY_NOTE, '').trim(),
    };
}

/** Read .ai-work/Knowledge/WorkOrder.md into stages, parked entries and the steps to take up next. */
function readWorkOrder(workspaceRoot) {
    const file = workflowPath(workspaceRoot, 'Knowledge', 'WorkOrder.md');
    if (!fs.existsSync(file)) {
        return { present: false };
    }
    const source = fs.readFileSync(file, 'utf8');
    const revision = createHash('sha256').update(source).digest('hex');
    const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/);
    const flags = exampleLineFlags(lines);
    const registry = registryState(workspaceRoot);
    const hasExplicitPrerequisites = lines.some((line, index) =>
        !flags[index] && line.trim() === ORDER_PREREQUISITES_VERSION
    );
    const describeId = (id) => ({
        id: id,
        state: registry.open.has(id) ? 'open' : registry.closed.has(id) ? 'closed' : 'unknown',
        title: registry.open.get(id)?.title.replace(REGISTRY_PRIORITY_SUFFIX, '').trim() || '',
        target: (registry.open.get(id) || registry.closed.get(id))?.target,
    });

    const stages = [];
    const unplaced = [];
    const outside = [];
    let section = null;
    let stage = null;

    lines.forEach((line, index) => {
        if (flags[index]) {
            return;
        }
        const sectionMatch = WORK_ORDER_SECTION_HEADING.exec(line);
        if (sectionMatch) {
            const known = WORK_ORDER_SECTIONS.find((entry) => sectionMatch[1].startsWith(entry[1]));
            section = known ? known[0] : null;
            stage = null;
            return;
        }
        if (section === 'order') {
            const stageMatch = WORK_ORDER_STAGE_HEADING.exec(line);
            if (stageMatch) {
                const approved = stageMatch[1].endsWith(ADVANCE_MARK);
                const title = approved ? stageMatch[1].slice(0, -ADVANCE_MARK.length) : stageMatch[1];
                stage = { title, approved, line: index, condition: '', steps: [] };
                stages.push(stage);
                return;
            }
            const conditionMatch = WORK_ORDER_CONDITION.exec(line.trim());
            if (conditionMatch && stage) {
                stage.condition = stripMarkdown(conditionMatch[1]);
                return;
            }
            // Only checkbox lines are steps; a plain bullet in this section is a note.
            const checkbox = WORK_ORDER_CHECKBOX.exec(line);
            if (!checkbox) {
                return;
            }
            if (!stage) {
                stage = { title: '', line: index, condition: '', steps: [] };
                stages.push(stage);
            }
            const leading = WORK_ORDER_LEADING_IDS.exec(checkbox[2]);
            const ids = leading ? leading[1].match(/[DB]-\d{3}/g) : [];
            const description = leading ? checkbox[2].slice(leading[0].length) : checkbox[2];
            stage.steps.push({
                line: index,
                checked: checkbox[1] !== ' ',
                ...orderDescription(description, ids, describeId, hasExplicitPrerequisites),
                parallel: checkbox[2].includes(WORK_ORDER_PARALLEL),
            });
            return;
        }
        if (section === 'unplaced' || section === 'outside') {
            const match = WORK_ORDER_CHECKBOX.exec(line) || WORK_ORDER_BULLET.exec(line) || WORK_ORDER_ROW.exec(line);
            const rest = match ? match[match.length - 1] : '';
            const leading = WORK_ORDER_LEADING_IDS.exec(rest);
            if (!leading) {
                return;
            }
            // A table row's handling sits in its second cell.
            const cells = line.split('|').map((cell) => cell.trim());
            const note = WORK_ORDER_ROW.test(line) && cells.length > 2 ? stripMarkdown(cells[2]) : '';
            const ids = leading[1].match(/[DB]-\d{3}/g);
            const entry = {
                line: index,
                ...orderDescription(rest.slice(leading[0].length), ids, describeId, hasExplicitPrerequisites, note),
                note: note,
            };
            (section === 'unplaced' ? unplaced : outside).push(entry);
        }
    });

    // Approval changes only the current stage, never the checklist or registry.
    stages.forEach((entry) => {
        entry.total = entry.steps.length;
        entry.ticked = entry.steps.filter((step) => step.checked).length;
        entry.steps.forEach((step) => {
            const openIds = step.ids.filter((id) => id.state === 'open').map((id) => id.id);
            step.feature = openIds.length > 0 ? featureDirectoryOf(workspaceRoot, openIds[0]) : null;
            step.command = workOrderCommand(openIds);
            step.isNext = false;
        });
    });
    const unfinished = stages.filter((entry) => entry.ticked < entry.total);
    const approvals = stages.filter((entry) => entry.approved);
    const currentStage = (approvals.length === 1 && unfinished.includes(approvals[0])) ?
        approvals[0] : unfinished[0];
    const advanceTo = unfinished[unfinished.indexOf(currentStage) + 1];
    if (currentStage) {
        const firstOpen = currentStage.steps.find((step) => !step.checked);
        currentStage.steps.forEach((step) => {
            step.isNext = !step.checked && (step === firstOpen || step.parallel);
        });
    }

    return {
        present: true,
        file: file,
        mtime: statSafe(file),
        stages: stages,
        unplaced: unplaced,
        outside: outside,
        currentStage: currentStage ? currentStage.title : null,
        revision,
        advanceTo: advanceTo ? advanceTo.title : null,
        advanceLine: advanceTo ? advanceTo.line : null,
        hasApproval: approvals.length > 0,
    };
}

/** Apply only the transition offered by this exact snapshot. Preserve BOM, spacing and line endings. */
function setStageApproval(directory, revision, advance) {
    const order = readWorkOrder(directory);
    if (!order.present || order.revision !== revision || !containsDocument(directory, order.file) ||
        fs.lstatSync(order.file).isSymbolicLink() || (advance ? !order.advanceTo : !order.hasApproval)) {
        throw new Error('Cannot change stage. Refresh the work order and try again.');
    }
    const source = fs.readFileSync(order.file);
    const lines = source.toString('utf8').split('\n');
    for (const stage of order.stages) {
        if (stage.approved) {
            lines[stage.line] = lines[stage.line].replace(/（先行着手承認済み）(?=\s*$)/, '');
        }
        if (advance && stage.line === order.advanceLine) {
            lines[stage.line] = lines[stage.line].replace(/\s*$/, (space) => ADVANCE_MARK + space);
        }
    }
    const updated = lines.join('\n');
    if (!source.equals(Buffer.from(source.toString('utf8'))) || createHash('sha256').update(source).digest('hex') !== revision ||
        updated === source.toString('utf8')) {
        throw new Error('Invalid or outdated work order.');
    }
    const tmp = order.file + '.' + randomUUID() + '.tmp';
    fs.writeFileSync(tmp, updated, { flag: 'wx', mode: fs.statSync(order.file).mode });
    try {
        if (!fs.readFileSync(order.file).equals(source)) {
            throw new Error('Work order changed while saving.');
        }
        fs.renameSync(tmp, order.file);
    } finally {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
}

/**
 * The route recorded by workflow (lib/routes.md §3): a Notes.md makes the
 * feature Direct, "**ルート**: Lite" near the top of Architecture.md makes it
 * Lite, and anything else is the full route.
 */
function detectRoute(featureDir) {
    if (fs.existsSync(documentPath(featureDir, NOTES_FILE))) {
        return 'direct';
    }
    const architecture = documentPath(featureDir, 'Architecture.md');
    if (!fs.existsSync(architecture)) {
        return 'full';
    }
    try {
        // The route sits in the header metadata, so the first lines are enough.
        const match = readLines(architecture).slice(0, 20)
            .map((line) => ROUTE_LINE.exec(line))
            .find(Boolean);
        return match && match[1].toLowerCase() === 'lite' ? 'lite' : 'full';
    } catch (error) {
        return 'full';
    }
}

/**
 * The lines of one "## <title>" section of Notes.md, every other line blanked
 * so that line numbers stay those of the file (the panel opens items by line).
 */
function sectionLines(lines, title) {
    let isInside = false;
    return lines.map((line) => {
        const heading = /^##\s+(.*?)\s*$/.exec(line);
        if (heading) {
            isInside = heading[1] === title;
        }
        return isInside ? line : '';
    });
}

/** Read a section of a Direct feature's Notes.md as if it were its own document. */
function readNotesSection(notesFile, parse) {
    try {
        const lines = readLines(notesFile);
        const parsed = parse(lines, documentVersion(lines, 'notes'));
        parsed.present = true;
        parsed.source = path.basename(notesFile);
        parsed.file = notesFile;
        parsed.legacy = false;
        parsed.mtime = statSafe(notesFile);
        return parsed;
    } catch (error) {
        return { present: false, error: String(error && error.message ? error.message : error), source: NOTES_FILE };
    }
}


// Both clients present the same progress, commands and review queue.
function progressPercent(unit) {
    return unit.inScope > 0 ? Math.round(unit.done / unit.inScope * 100) : unit.total ? 100 : 0;
}

function attentionItems(feature) {
    const result = [];
    for (const key of ['decisions', 'tasks', 'checks']) {
        const section = feature[key];
        if (!section.present || section.kind === 'countOnly') {
            continue;
        }
        const items = section.entries || section.groups.flatMap((group) => group.items);
        for (const item of items) {
            const reason = item.held ? 'held' : item.state;
            if (['held', 'fail', 'manual'].includes(reason)) {
                result.push({
                    feature: feature.name, reason, identifier: item.id, text: item.title || item.text,
                    detail: item.detail || '', file: section.file, line: item.line,
                    key: feature.dir + '|' + key + '|' + item.line,
                });
            }
        }
    }
    return result;
}

/** Read one .ai-work/Features/<name>/ directory. */
function readFeature(featureDir, workspaceRoot) {
    const route = detectRoute(featureDir);
    let tasks;
    let checks;
    let decisions;
    if (route === 'direct') {
        const notes = documentPath(featureDir, NOTES_FILE);
        tasks = readNotesSection(notes, (lines, version) => parseChecklistLines(sectionLines(lines, NOTES_TASK_SECTION), version, 'tasks'));
        checks = readNotesSection(notes, (lines, version) => parseChecklistLines(sectionLines(lines, NOTES_CHECK_SECTION), version, 'checks'));
        decisions = readNotesSection(notes, parseDecisionLines);
        // A Notes.md without any decision entry should read like a missing Decisions.md.
        if (decisions.present && decisions.total === 0) {
            decisions = { present: false };
        }
    } else {
        tasks = readSection(featureDir, TASK_FILES, parseChecklist);
        checks = readSection(featureDir, CHECK_FILES, parseChecklist);
        decisions = readSection(featureDir, DECISION_FILES, parseDecisions);
    }

    const behaviorFound = firstExisting(featureDir, BEHAVIOR_FILES);
    const behavior = behaviorFound
        ? { present: true, source: behaviorFound.name, file: behaviorFound.file,
            isHtml: behaviorFound.name.toLowerCase().endsWith('.html'), mtime: statSafe(behaviorFound.file) }
        : { present: false };

    const mtimes = [tasks.mtime, checks.mtime, decisions.mtime, behavior.mtime].filter(Boolean);

    // "Phase 3 / 11" — the first group that is not finished yet.
    // Notes.md has a single "作業" section, so a phase count says nothing there.
    let stage = '';
    let phase = null;
    if (route !== 'direct' && tasks.present && tasks.kind === 'checklist' && tasks.groups.length > 0) {
        // Against inScope, so a phase whose remainder is all 対象外 does not stay
        // "the current phase" for the rest of the feature's life.
        const pending = tasks.groups.findIndex((group) => group.done < group.inScope);
        phase = pending === -1 ? { kind: 'allDone', total: tasks.groups.length }
            : { kind: 'phase', current: pending + 1, total: tasks.groups.length };
        stage = pending === -1
            ? 'All ' + tasks.groups.length + ' phases done'
            : 'Phase ' + (pending + 1) + ' / ' + tasks.groups.length;
    }

    for (const section of [tasks, checks]) {
        if (section.present) {
            section.progress = progressPercent(section);
            for (const group of section.groups) {
                group.progress = progressPercent(group);
            }
        }
    }
    const feature = {
        phase,
        name: path.basename(featureDir),
        dir: featureDir,
        route: route,
        legacy: Boolean(tasks.legacy || checks.legacy),
        stage: stage,
        mtime: mtimes.length ? Math.max.apply(null, mtimes) : 0,
        tasks: tasks,
        checks: checks,
        decisions: decisions,
        behavior: behavior,
        badges: tasks.error || checks.error || decisions.error ? [] : computeBadges(featureDir, tasks, checks, route),
    };
    feature.attention = attentionItems(feature);
    const documentRoot = path.dirname(path.dirname(featureDir));
    const root = workspaceRoot || path.resolve(documentRoot, path.basename(documentRoot) === 'workflow' ? '../..' : '..');
    for (const badge of feature.badges) {
        const argument = badge.target === 'dir' ? '"' + featureDir + '"' : '"' + root + '" ' + feature.name;
        badge.command = '/workflow:' + badge.skill + ' ' + argument;
    }
    return feature;
}

/** List the feature directories of one workspace folder, newest documents last. */
function readFeatures(workspaceRoot) {
    const root = workflowPath(workspaceRoot, 'Features');
    let names;
    try {
        names = fs.readdirSync(root);
    } catch (error) {
        return [];
    }
    return names
        .filter((name) => {
            try {
                return fs.statSync(path.join(root, name)).isDirectory();
            } catch (error) {
                return false;
            }
        })
        .sort((left, right) => left.localeCompare(right, 'ja'))
        .map((name) => readFeature(path.join(root, name), workspaceRoot));
}

/** A heading: its hashes. */
const BLOCK_HEADING = /^(#{1,6})\s/;

/** A list item, with or without a checkbox: its indent. */
const LIST_ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s/;

/** A code fence's opening or closing line. */
const FENCE = /^\s*(```|~~~)/;

/** The width of an indent, a tab counting as four spaces as the parser counts it. */
function indentWidth(indent) {
  return indent.replace(/\t/g, '    ').length;
}

/**
 * The zero-based index of the last line of the item that starts at `start`: the line before the
 * item's block ends, without trailing blank lines. A line that is neither a heading nor a list item
 * is an item of its own.
 */
function itemEndOf(lines, start) {
  const heading = BLOCK_HEADING.exec(lines[start]);
  const listItem = (heading === null ? LIST_ITEM.exec(lines[start]) : null);
  if (heading === null && listItem === null) {
    return start;
  }

  let end = lines.length;
  let isInFence = false;
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index];
    if (FENCE.test(line)) {
      isInFence = !isInFence;
      continue;
    }

    if (isInFence) {
      continue;
    }

    const nextHeading = BLOCK_HEADING.exec(line);
    if (heading !== null) {
      if (nextHeading !== null && nextHeading[1].length <= heading[1].length) {
        end = index;
        break;
      }

      continue;
    }

    const nextListItem = LIST_ITEM.exec(line);
    const isShallowerItem = (
      nextListItem !== null &&
      listItem !== null &&
      indentWidth(nextListItem[1]) <= indentWidth(listItem[1])
    );
    if (nextHeading !== null || isShallowerItem) {
      end = index;
      break;
    }
  }

  let last = end - 1;
  while (last > start && lines[last].trim() === '') {
    last--;
  }

  return last;
}

/**
 * The one-based lines to select for the item at a zero-based line: its block. A block of one line
 * answers the same line twice, which the file tab shows as the cursor on it.
 */
function itemRangeOf(lines, line) {
  const start = Math.min(Math.max(line, 0), Math.max(lines.length - 1, 0));
  return { lineStart: start + 1, lineEnd: itemEndOf(lines, start) + 1 };
}

// Allow a linked workflow root but never a nested link escaping that root.
function containsDocument(directory, file) {
    const root = workflowRoot(path.resolve(directory));
    const inside = (base, target) => {
        const relative = path.relative(base, target);
        return relative && !relative.startsWith('..') && !path.isAbsolute(relative);
    };
    return Boolean(inside(root, path.resolve(file)) && fs.existsSync(file) &&
        inside(fs.realpathSync(root), fs.realpathSync(file)));
}

function hasFeaturesDir(workspaceRoot) {
    try {
        return fs.statSync(workflowPath(workspaceRoot, 'Features')).isDirectory();
    } catch (error) {
        return false;
    }
}

module.exports = {
    progressPercent, WORKFLOW_ROOTS, workflowRoot, workflowPath, STATUS, documentVersion,
    TASK_FILES: TASK_FILES,
    CHECK_FILES: CHECK_FILES,
    DECISION_FILES: DECISION_FILES,
    BEHAVIOR_FILES: BEHAVIOR_FILES,
    NOTES_FILE: NOTES_FILE,
    detectRoute: detectRoute,
    parseChecklist: parseChecklist,
    parseDecisions: parseDecisions,
    readFeature: readFeature,
    readFeatures: readFeatures,
    readKnowledge: readKnowledge,
    readWorkOrder: readWorkOrder,
    setStageApproval,
    containsDocument, itemRangeOf, itemEndOf,
    hasFeaturesDir: hasFeaturesDir,
};
