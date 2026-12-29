// Check the Features panel: the manifest matches the implementation, the button
// lands between Codex and the UE buttons, and the parser reads both the current
// workflow documents and the legacy ImplPlan / TestPlan pair correctly.
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const { REPOSITORY_ROOT, extensionDir } = require('./generated_extensions');
const EXT_DIR = extensionDir('ai-work-features-panel');
const TASKBAR_DIR = extensionDir('unreal-task-bar');
// Real documents to sanity-check against, when this machine has them. Point
// AI_WORK_FEATURE_ROOT at a project holding .ai-work/Features to enable it.
const LIVE_FEATURE = process.env.AI_WORK_FEATURE_ROOT || '';

let failures = 0;
const fail = (msg) => { console.log('NG  ' + msg); failures++; };
const ok = (msg) => console.log('OK  ' + msg);

const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'package.json'), 'utf8'));
const source = fs.readFileSync(path.join(EXT_DIR, 'extension.js'), 'utf8');

// 1. every declared command is registered, and vice versa
const declared = manifest.contributes.commands.map((c) => c.command);
const registered = [...source.matchAll(/registerCommand\('([^']+)'/g)].map((m) => m[1]);
for (const command of declared) {
    if (!registered.includes(command)) fail(`command declared but not registered: ${command}`);
}
for (const command of registered) {
    if (!declared.includes(command)) fail(`command registered but not declared: ${command}`);
}
if (!failures) ok(`${declared.length} commands declared and registered`);

// 2. every menu entry points at a declared command, and the context key matches
const CONTEXT_KEY = 'aiWorkFeaturesPanel.hasFeatures';
if (!source.includes(`'${CONTEXT_KEY}'`)) fail(`extension.js never sets ${CONTEXT_KEY}`);
for (const [menu, entries] of Object.entries(manifest.contributes.menus)) {
    for (const entry of entries) {
        if (!declared.includes(entry.command)) fail(`${menu}: undeclared command ${entry.command}`);
        if (entry.when && !entry.when.includes(CONTEXT_KEY)) fail(`${menu}: unexpected when clause ${entry.when}`);
    }
}
ok('menu entries resolve to declared commands and gate on the context key');

// 3. the title-bar button sits after Codex (which has no order) and before the
//    UE buttons (navigation@100+). Anything else moves the button.
const titleEntry = manifest.contributes.menus['editor/title'].find((e) => e.command === 'aiWorkFeaturesPanel.open');
const order = Number((titleEntry.group.split('@')[1] || '').trim());
if (!titleEntry.group.startsWith('navigation@') || !Number.isFinite(order)) {
    fail(`editor/title group must be navigation@<order>, got ${titleEntry.group}`);
} else {
    const taskbar = JSON.parse(fs.readFileSync(path.join(TASKBAR_DIR, 'package.json'), 'utf8'));
    const ueOrders = taskbar.contributes.menus['editor/title']
        .map((e) => Number((e.group.split('@')[1] || '').trim()))
        .filter(Number.isFinite);
    const firstUe = Math.min(...ueOrders);
    if (!(order > 0)) fail(`order ${order} would place the button before Claude / Codex`);
    else if (!(order < firstUe)) fail(`order ${order} is not before the first UE button (${firstUe})`);
    else ok(`button order ${order}: after Codex, before the UE buttons (${firstUe})`);
}

// 4. the parser, against a fixture that exercises both document generations.
// Its source of truth is the workflow pack; the deploy copies it into the
// extension, so the test reads the source.
const qaReader = require(path.join(REPOSITORY_ROOT, 'plugins', 'question-assist', 'core', 'qa-reader.js'));
const parser = require(path.join(REPOSITORY_ROOT, 'plugins', 'workflow', 'core', 'ai-work-parser.js'));
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'features-panel-'));
const featuresRoot = path.join(sandbox, '.ai-work', 'Features');

function writeFeature(name, files) {
    const dir = path.join(featuresRoot, name);
    fs.mkdirSync(dir, { recursive: true });
    for (const [file, body] of Object.entries(files)) {
        fs.writeFileSync(path.join(dir, file), body, 'utf8');
    }
}

writeFeature('D-001-Current', {
    'Tasks.md': [
        '# Tasks: Current',
        '',
        '## Phase 1: 検証',
        '',
        '- [x] T-101: 済んだタスク',
        '  - ファイル: `Foo.cpp`',
        '  - [ ] ネストは数えない',
        '- [ ] T-102: これから',
        '',
        '## Phase 2: 実装',
        '',
        '- [ ] T-201: 止まっているタスク',
        '> ⏸ 保留: 前提が未確定（DEC-003）',
        '- [ ] T-202: 相談のうえ実施しないと決めたタスク',
        '> ⊘ 対象外: 別機能で扱うことで合意（DEC-005）',
        '',
        // A phase whose only unfinished item is 対象外: the reported case, where
        // the ratio used to stop one short of full and the phase never closed.
        '## Phase 3: 片付け',
        '',
        '- [x] T-301: やったタスク',
        '- [ ] T-302: やらないと決めたタスク',
        '> ⊘ 対象外: 要件から外れた（DEC-006）',
        '',
        '## 参考',
        '',
        '本文に 保留 と書いてあるだけの見出しは集計に出ない。',
        '',
    ].join('\n'),
    'Checks.md': [
        '# Checks: Current',
        '',
        '## グループ1: 正常系',
        '',
        '- [x] C-101: 通ったテスト',
        '  - 結果: 2026-08-18 Pass',
        '- [ ] C-102: 打ち切ったテスト',
        '  - 結果: 保留 → DEC-004',
        '- [ ] C-103: 相談のうえ実施しないと決めたテスト',
        '  - 結果: 対象外 → DEC-005（実機性能に依存する障害注入のため）',
        '- [ ] C-104: 旧表記の対象外',
        '  - 結果: **対象外（2026-08-25 ユーザー決定）**。保留していた論点は決着済み。',
        '',
    ].join('\n'),
    'Decisions.md': [
        '# Decisions: Current',
        '',
        '## DEC-001: 採用したもの',
        '',
        '- **ステータス**: 採用',
        '',
        '## DEC-003: 保留したもの',
        '',
        '- **ステータス**: 保留',
        '',
        '## DEC-004: 打ち切り',
        '',
        '- **ステータス**: 保留（3 連続失敗）',
        '',
    ].join('\n'),
    'Behavior.md': '# Behavior\n',
    'Behavior.html': '<!DOCTYPE html><title>Behavior</title>\n',
});

writeFeature('LegacyFeature', {
    'ImplPlan.md': [
        '# 実装計画',
        '',
        '## 実装タスク一覧',
        '',
        '### Phase 1: 基盤',
        '',
        '- [x] タスク1: ヘッダー作成',
        '- [x] タスク2: cpp 実装',
        '',
        '### Phase 2: 仕上げ',
        '',
        '- [ ] タスク3: 調整',
        '',
    ].join('\n'),
    'TestPlan.md': [
        '# テスト手順',
        '',
        '## テスト項目',
        '',
        '### 1. ビルド検証',
        '',
        '#### テスト1-1: プロジェクトビルド成功',
        '- **目的**: ビルドできること',
        '',
        '#### テスト1-2: 警告なし',
        '- **目的**: 警告が出ないこと',
        '',
    ].join('\n'),
});

// Lite route: Architecture.md carries "**ルート**: Lite"; Checks.md is written by
// implement at the end of its round, so a finished Tasks.md without it still
// points at implement, never at plan-checks.
writeFeature('B-010-LiteFeature', {
    'Architecture.md': ['# LiteFeature 設計書', '', '**作成日**: 2026-10-30', '**ルート**: Lite', ''].join('\n'),
    'Tasks.md': ['# Tasks: LiteFeature', '', '## Phase 1: 実装', '', '- [x] T-101: 済んだ', ''].join('\n'),
});

// Direct route: everything in Notes.md, split by its "## 作業" / "## 確認" sections.
writeFeature('B-011-DirectFeature', {
    'Notes.md': [
        '# Notes: DirectFeature',
        '',
        '**ルート**: Direct',
        '',
        '## 完了条件',
        '- AC-1: 完走する',
        '',
        '## 作業',
        '- [x] T-101: 直した',
        '- [ ] T-102: まだ',
        '',
        '## 確認',
        '- [ ] C-101: 一括テストが完走する（AC-1）',
        '  - 結果: （未実行）',
        '',
        '## 判断',
        '### DEC-001: GC の位置',
        '- ステータス: 決定',
        '',
    ].join('\n'),
});

const features = parser.readFeatures(sandbox);
if (features.length !== 4) fail(`expected 4 features, got ${features.length}`);

const current = features.find((f) => f.name === 'D-001-Current');
const legacy = features.find((f) => f.name === 'LegacyFeature');

const expect = (label, actual, wanted) => {
    if (actual !== wanted) fail(`${label}: expected ${wanted}, got ${actual}`);
};

const lite = features.find((f) => f.name === 'B-010-LiteFeature');
expect('lite route', lite.route, 'lite');
expect('lite badges', lite.badges.map((b) => b.skill).join(','), 'implement');
const direct = features.find((f) => f.name === 'B-011-DirectFeature');
expect('direct route', direct.route, 'direct');
expect('direct tasks source', direct.tasks.source, 'Notes.md');
expect('direct tasks total (作業 only)', direct.tasks.total, 2);
expect('direct tasks done', direct.tasks.done, 1);
expect('direct checks total (確認 only)', direct.checks.total, 1);
expect('direct check line kept from the file', direct.checks.groups[0].items[0].line, 12);
expect('direct decisions total', direct.decisions.total, 1);
expect('direct stage is empty', direct.stage, '');
expect('direct badges', direct.badges.map((b) => b.skill).join(','), 'quick-fix');
expect('full route by default', current.route, 'full');

expect('tasks.total (nested checkbox excluded)', current.tasks.total, 6);
expect('tasks.done', current.tasks.done, 2);
expect('tasks.held (> ⏸ 保留 line)', current.tasks.held, 1);
expect('tasks.skipped (> ⊘ 対象外 line)', current.tasks.skipped, 2);
// 対象外 leaves the denominator, so progress can reach full. 保留 does not: it is
// still owed to the user and has to keep the ratio short.
expect('tasks.inScope excludes 対象外 only', current.tasks.inScope, 4);
expect('tasks groups with checkboxes only', current.tasks.groups.length, 3);
expect('tasks group 1 title', current.tasks.groups[0].title, 'Phase 1: 検証');
expect('tasks first item id', current.tasks.groups[0].items[0].id, 'T-101');
expect('tasks first item text', current.tasks.groups[0].items[0].text, '済んだタスク');

// The reported bug: a phase whose remainder is all 対象外 must read as complete.
const lastPhase = current.tasks.groups[2];
expect('phase 3 raw item count', lastPhase.total, 2);
expect('phase 3 inScope', lastPhase.inScope, 1);
if (lastPhase.done < lastPhase.inScope) {
    fail('a phase whose only unfinished item is 対象外 still reads as incomplete');
} else {
    ok('a phase whose remainder is all 対象外 reads as complete');
}

expect('checks.total', current.checks.total, 4);
expect('checks.done', current.checks.done, 1);
expect('checks.held (結果: 保留 line)', current.checks.held, 1);
expect('checks.skipped (結果: 対象外 line)', current.checks.skipped, 2);
expect('checks.inScope excludes 対象外 only', current.checks.inScope, 2);
// 対象外 is terminal, so a document holding only done / held / 対象外 items must
// stop asking for another test round and offer make-report instead.
const skills = current.badges.map((b) => b.skill);
if (skills.includes('test')) fail('対象外 items must not count as unresolved checks');
else ok('対象外 counts as terminal: no further test round is requested');
expect('decisions.total', current.decisions.total, 3);
expect('decisions.held', current.decisions.held, 2);
expect('decisions first status', current.decisions.entries[0].status, '採用');
expect('behavior prefers html', current.behavior.source, 'Behavior.html');
expect('behavior isHtml', current.behavior.isHtml, true);
expect('current is not legacy', current.legacy, false);
expect('stage', current.stage, 'Phase 1 / 3');

expect('legacy tasks source', legacy.tasks.source, 'ImplPlan.md');
expect('legacy tasks total', legacy.tasks.total, 3);
expect('legacy tasks done', legacy.tasks.done, 2);
// Legacy documents carry no 結果 lines, so nothing can be 対象外 there.
expect('legacy tasks inScope', legacy.tasks.inScope, 3);
expect('legacy groups (### headings)', legacy.tasks.groups.length, 2);
expect('legacy flag', legacy.legacy, true);
expect('legacy checks source', legacy.checks.source, 'TestPlan.md');
expect('legacy checks kind', legacy.checks.kind, 'countOnly');
expect('legacy checks item count', legacy.checks.total, 2);
expect('legacy checks inScope', legacy.checks.inScope, 2);
expect('legacy behavior missing', legacy.behavior.present, false);
expect('legacy decisions missing', legacy.decisions.present, false);

fs.rmSync(sandbox, { recursive: true, force: true });
if (!failures) ok('parser handles current and legacy documents');

// 4b. the question-assist Q&A log: the current folder, the legacy
//     .claude/question-assist/log and the older .ai-work/QaLog all read, the
//     current copy of a question winning, newest
//     first, open lines that outlived their session read as abandoned, paths
//     made absolute, lines made 0-based
{
    const qaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'features-panel-qa-'));
    const before = failures;
    const expectQa = (label, actual, wanted) => {
        if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
            fail(`${label}: got ${JSON.stringify(actual)}, wanted ${JSON.stringify(wanted)}`);
        }
    };
    expectQa('missing log', qaReader.readQaLog(qaRoot), { present: false, records: [], open: 0 });

    const legacyDir = path.join(qaRoot, '.ai-work', 'QaLog');
    const claudeDir = path.join(qaRoot, '.claude', 'question-assist', 'log');
    const logDir = path.join(qaRoot, '.agents', 'question-assist', 'log');
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.mkdirSync(logDir, { recursive: true });
    const now = Date.parse('2026-10-05T12:00:00Z');
    const line = (id, askedAt, status, extra) => JSON.stringify(Object.assign({
        version: 1, id, sessionId: 's', askedAt, status, kind: 'decision',
        questions: [{ header: 'H', question: 'Q ' + id + '?', multiSelect: false, options: [{ label: 'A', description: 'a' }] }],
        answers: {}, references: [], lastPrompt: '',
    }, extra || {}));
    fs.writeFileSync(path.join(legacyDir, '2026-10-04-aaaa.jsonl'), [
        line('old-open', '2026-10-04T01:00:00Z', 'open'),
        line('answered', '2026-10-05T10:00:00Z', 'open'),
        'not json',
    ].join('\n'));
    fs.writeFileSync(path.join(logDir, '2026-10-05-bbbb.jsonl'), [
        line('answered', '2026-10-05T10:00:00Z', 'answered', {
            feature: 'F',
            answers: { 'Q answered?': 'A', '(自由記述)': 'free' },
            references: [{ id: 'D-1', kind: 'tbd', title: 't', file: '.ai-work/Knowledge/DecisionsTbd.md', line: 5 }],
            explanation: '### why',
            followUps: [{ question: 'what stays?', reply: 'the config', askedAt: '2026-10-05T10:01:00Z' }, { reply: 'no question' }],
        }),
        line('waiting', '2026-10-05T11:30:00Z', 'open'),
    ].join('\n'));
    fs.writeFileSync(path.join(logDir, '.gitignore'), '*\n');
    fs.writeFileSync(path.join(claudeDir, '2026-10-05-cccc.jsonl'), [
        line('from-claude', '2026-10-05T09:00:00Z', 'answered'),
        line('waiting', '2026-10-05T11:30:00Z', 'answered'),
    ].join('\n'));

    const qa = qaReader.readQaLog(qaRoot, now);
    expectQa('record order', qa.records.map((r) => r.id), ['waiting', 'answered', 'from-claude', 'old-open']);
    expectQa('statuses', qa.records.map((r) => r.status), ['open', 'answered', 'answered', 'stale']);
    expectQa('open count', qa.open, 1);
    const answered = qa.records[1];
    expectQa('answer by question', answered.questions[0].answer, 'A');
    expectQa('freeform answer', answered.freeform, 'free');
    expectQa('feature', answered.feature, 'F');
    expectQa('reference path', answered.references[0].file, path.join(qaRoot, '.ai-work/Knowledge/DecisionsTbd.md'));
    expectQa('reference line', answered.references[0].line, 4);
    expectQa('record line', answered.line, 0);
    expectQa('explanation', answered.explanation, '### why');
    expectQa('no explanation', qa.records[0].explanation, '');
    expectQa('follow-ups', answered.followUps, [{ question: 'what stays?', reply: 'the config', askedAt: '2026-10-05T10:01:00Z' }]);
    expectQa('no follow-ups', qa.records[0].followUps, []);

    fs.rmSync(qaRoot, { recursive: true, force: true });
    if (failures === before) ok('parser reads the question-assist Q&A log');
}

// 4c. WorkOrder.md: examples in comments and fences skipped, only checkbox lines
//     of the order section are steps, ID states come from the registries, and the
//     next steps follow workflow's rule (first unticked step of the first
//     unfinished stage, plus its parallel steps)
{
    const orderRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'features-panel-order-'));
    const before = failures;
    const expectOrder = (label, actual, wanted) => {
        if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
            fail(`${label}: got ${JSON.stringify(actual)}, wanted ${JSON.stringify(wanted)}`);
        }
    };
    expectOrder('missing work order', parser.readWorkOrder(orderRoot), { present: false });

    const knowledge = path.join(orderRoot, '.ai-work', 'Knowledge');
    fs.mkdirSync(path.join(knowledge, 'Archives'), { recursive: true });
    fs.mkdirSync(path.join(orderRoot, '.ai-work', 'Features', 'B-003-Bundle'), { recursive: true });
    fs.writeFileSync(path.join(knowledge, 'DecisionsTbd.md'), [
        '# DecisionsTbd',
        '<!--',
        '## D-099 書式の例（P1）',
        '-->',
        '## D-001 判断する（P1）',
        '## D-003 もう一つ（P2・問い合わせ）',
        '',
    ].join('\n'));
    fs.writeFileSync(path.join(knowledge, 'Backlog.md'), [
        '# Backlog',
        '## B-002 束の片方（P1）',
        '## B-003 束の先頭（P1）',
        '## B-010 起票したばかり（P2）',
        '',
    ].join('\n'));
    fs.writeFileSync(path.join(knowledge, 'Archives', 'DecisionsArchive.md'), '## D-002 決めた（決定済み）\n');
    fs.writeFileSync(path.join(knowledge, 'WorkOrder.md'), [
        '# WorkOrder.md',
        '<!--',
        '## 作業順',
        '### 例の段階',
        '- [ ] D-099 例',
        '-->',
        '## 1. 作業順',
        '### 段階 A',
        '- [x] D-002 済んだ判断',
        '- [ ] Specs の承認（D-001 / D-002 の決定。参考 B-010。実装は B-002 のコミットの後）',
        '- [ ] D-001 判断する（並行可）',
        '- [ ] B-003 / B-002 束ねた作業（前提: D-002 / D-001、D-099, D-001）',
        '',
        '次へ進む条件: **動く**',
        '',
        '### 段階 B',
        '- [ ] D-003',
        '- 箇条書きは手順ではない',
        '```',
        '- [ ] B-099 フェンス内の例',
        '```',
        '',
        '## 2. 未配置',
        '- B-010（依存先：B-003 の設計。参考 B-099）',
        '',
        '## 3. 順序の外にあるもの',
        '| ID | 扱い |',
        '|---|---|',
        '| B-098 どちらの台帳にも無い | 様子見 |',
        '',
    ].join('\r\n'));

    const order = parser.readWorkOrder(orderRoot);
    expectOrder('stages', order.stages.map((s) => s.title), ['段階 A', '段階 B']);
    const [first, second] = order.stages;
    expectOrder('stage A tally', [first.ticked, first.total], [1, 4]);
    expectOrder('stage A condition', first.condition, '動く');
    expectOrder('current stage', order.currentStage, '段階 A');
    const original = fs.readFileSync(order.file, 'utf8');
    expectOrder('approval target', order.advanceTo, '段階 B');
    parser.setStageApproval(orderRoot, order.revision, true);
    const advanced = parser.readWorkOrder(orderRoot);
    expectOrder('approved stage', advanced.currentStage, '段階 B');
    expectOrder('pending tally', advanced.stages[0].ticked, 1);
    expectOrder('only approved next', advanced.stages.flatMap((stage) => stage.steps.map((step) => step.isNext)),
        [false, false, false, false, true]);
    expectOrder('no later stage', advanced.advanceTo, null);
    require('assert').throws(() => parser.setStageApproval(orderRoot, order.revision, false));
    parser.setStageApproval(orderRoot, advanced.revision, false);
    expectOrder('exact restoration', fs.readFileSync(order.file, 'utf8'), original);
    expectOrder('next steps', first.steps.map((s) => s.isNext), [false, true, true, false]);
    expectOrder('closed id', first.steps[0].ids.map((id) => id.state), ['closed']);
    expectOrder('archive target', first.steps[0].ids[0].target,
        { file: path.join(knowledge, 'Archives', 'DecisionsArchive.md'), line: 0 });
    expectOrder('decision target', first.steps[2].ids[0].target,
        { file: path.join(knowledge, 'DecisionsTbd.md'), line: 4 });
    expectOrder('individual bundle targets', first.steps[3].ids.map((id) => id.target),
        [2, 1].map((line) => ({ file: path.join(knowledge, 'Backlog.md'), line })));
    expectOrder('unknown has no target', order.outside[0].ids[0].target, undefined);
    expectOrder('id-less step', [first.steps[1].ids, first.steps[1].command], [[], null]);
    expectOrder('decide command', first.steps[2].command, '/workflow:decide D-001');
    expectOrder('parallel', first.steps[2].parallel, true);
    expectOrder('bundle ids', first.steps[3].ids.map((id) => id.id), ['B-003', 'B-002']);
    expectOrder('bundle command', first.steps[3].command, '/workflow:discuss-draft B-003 / B-002');
    expectOrder('prerequisites in prose', first.steps[1].dependencies.map((item) => item.id),
        ['D-001', 'D-002', 'B-002']);
    expectOrder('distinct dependencies', first.steps[3].dependencies.map((item) => [item.id, item.state, item.target]),
        [['D-002', 'closed', first.steps[0].ids[0].target], ['D-001', 'open', first.steps[2].ids[0].target],
            ['D-099', 'unknown', undefined]]);
    expectOrder('no redundant list', first.steps[3].text, '束ねた作業');
    expectOrder('keep conditions', order.unplaced[0].text, '（依存先：B-003 の設計。参考 B-099）');
    expectOrder('exclude incidental references', order.unplaced[0].dependencies.map((item) => item.id), ['B-003']);
    expectOrder('feature in progress', first.steps[3].feature, 'B-003-Bundle');
    expectOrder('step line (0-based)', first.steps[3].line, 11);
    expectOrder('stage B steps (bullet and fence skipped)', second.steps.map((s) => s.ids[0].id), ['D-003']);
    expectOrder('ledger title, priority stripped', second.steps[0].ids[0].title, 'もう一つ');
    expectOrder('unplaced', order.unplaced.map((e) => e.ids[0].id), ['B-010']);
    expectOrder('outside', order.outside.map((e) => [e.ids[0].id, e.ids[0].state, e.note]),
        [['B-098', 'unknown', '様子見']]);

    // Exercise the actual template so that changing the marker or the example
    // without updating the shared parser breaks this test.
    const template = fs.readFileSync(path.join(REPOSITORY_ROOT, 'plugins/workflow/references/templates',
        'common/.agents/workflow/knowledge/work-order.md.template'), 'utf8');
    const example = template.split(/\r?\n/).find((line) => line.startsWith('- [ ] B-003 / B-004 '));
    fs.writeFileSync(order.file, template.split('## 1. 作業順')[0] + [
        '## 1. 作業順',
        '### Stage',
        example,
        '- [ ] B-003 / B-002 束（前提: D-002 / D-001 / D-002 / B-003 / B-099）（B-010 の決定）（並行可）',
        '- [ ] 承認（B-010 のコミットの後）',
        '- [ ] 確認（前提: B-010 の設計）',
        '## 2. 未配置',
        '- B-010 題（前提: D-002）',
        '## 3. 順序の外',
        '| D-003 題（前提: B-002） | D-001 の決定 |',
    ].join('\n'));
    const migrated = parser.readWorkOrder(orderRoot);
    const [sample, bundle, manual, malformed] = migrated.stages[0].steps;
    expectOrder('template example', sample.dependencies.map((item) => item.id), ['D-001', 'B-002']);
    expectOrder('explicit field only', bundle.dependencies.map((item) => [item.id, item.state]),
        [['D-002', 'closed'], ['D-001', 'open'], ['B-099', 'unknown']]);
    expectOrder('keep prose and ownership', [bundle.text, bundle.command, bundle.parallel],
        ['束（B-010 の決定）（並行可）', '/workflow:discuss-draft B-003 / B-002', true]);
    expectOrder('no field or malformed field', [manual.dependencies, malformed.dependencies, malformed.text],
        [[], [], '確認（前提: B-010 の設計）']);
    expectOrder('unplaced and outside', [...migrated.unplaced, ...migrated.outside].map((entry) =>
        entry.dependencies.map((item) => item.id)), [['D-002'], ['B-002']]);

    fs.rmSync(orderRoot, { recursive: true, force: true });
    if (failures === before) ok('parser reads WorkOrder.md and derives the next steps');
}

// 5. the real documents on this machine, when present
if (parser.hasFeaturesDir(LIVE_FEATURE)) {
    const live = parser.readFeatures(LIVE_FEATURE);
    const broken = live.filter((f) => f.tasks.error || f.checks.error || f.decisions.error);
    if (broken.length) fail(`live documents failed to parse: ${broken.map((f) => f.name).join(', ')}`);
    else {
        // inScope, plus the 対象外 tally when there is one, so this line reports
        // the same ratio the panel draws.
        const count = (s) => (s.present ? `${s.done}/${s.inScope}${s.skipped ? `⊘${s.skipped}` : ''}` : '-');
        ok(`${live.length} live feature(s) parsed: ` + live.map((f) =>
            `${f.name} tasks ${count(f.tasks)}, checks ${count(f.checks)}, ` +
            `dec ${f.decisions.present ? `${f.decisions.total}/⏸${f.decisions.held}` : '-'}`).join(' | '));
    }
} else {
    console.log('--  live documents not on this machine, skipped');
}

// 6. layout regressions that a screenshot caught once already:
//    - a wrapper with its own overflow becomes the sticky containing block, so
//      header offsets stop being measured against the panel;
//    - capping the cell instead of the grid track leaves a strip of the grid
//      background between the columns.
const css = fs.readFileSync(path.join(EXT_DIR, 'media/panel.css'), 'utf8');
const panelJs = fs.readFileSync(path.join(EXT_DIR, 'media/panel.js'), 'utf8');

const cssRules = css.replace(/\/\*[\s\S]*?\*\//g, '');
const scrollers = [...cssRules.matchAll(/([^{}]+)\{([^}]*overflow(?:-[xy])?\s*:\s*(?:auto|scroll)[^}]*)\}/g)]
    .map((m) => m[1].trim())
    .filter((selector) => !/\.body|\.bar|\.minibar/.test(selector));
if (scrollers.length !== 1 || scrollers[0] !== '#content') {
    fail(`exactly one panel-level scroll container expected (#content), got: ${scrollers.join(', ') || 'none'}`);
} else if ([...cssRules.matchAll(/(?<![\w-])top:\s*([^;]+);/g)].some((m) => m[1].trim() !== '0')) {
    fail('sticky headers must pin to the top of #content (top: 0), not to a guessed offset');
} else {
    ok('one scroll container, headers pin to its top edge');
}

// Every ratio the panel draws has to use inScope. Reaching for `total` here is
// the exact regression the 対象外 items exposed: the bar and the N/N stopped one
// short of full and the phase never closed.
const progressOnTotal = [
    /el\('span', 'num', section\.done \+ ' \/ ' \+ section\.total\)/,
    /ratio\(section\.done, section\.total\)/,
    /bar\(section\.done, section\.total\)/,
    /group\.done >= group\.total/,
    /group\.done \+ '\/' \+ group\.total(?!\w)/,
].filter((pattern) => pattern.test(panelJs));
if (progressOnTotal.length > 0) {
    fail('progress must be measured against inScope, not total: ' + progressOnTotal.join(', '));
} else if (parser.progressPercent({ total: 2, done: 1, inScope: 1 }) !== 100 ||
        parser.progressPercent({ total: 1, done: 0, inScope: 0 }) !== 100 || !panelJs.includes('section.progress')) {
    fail('panel must use the core ratio measured against inScope');
} else {
    ok('progress ratios are measured against inScope, so 対象外 does not hold them short');
}

// The Q&A history is the panel's own tab, read from the log; it no longer hands
// off to the Question Assist view, which only the mod's live questions need.
if (!/\{ key: 'qa', label: 'Q&A' \}/.test(panelJs) || !/view === 'qa'/.test(panelJs)) {
    fail('panel.js has no Q&A tab');
} else if (/showQuestions/.test(panelJs + fs.readFileSync(path.join(EXT_DIR, 'extension.js'), 'utf8'))) {
    fail('the Q&A link still hands off to another view (showQuestions)');
} else if (!/function qaFilterBar\(\)/.test(panelJs) || !/qaListFillers\.forEach/.test(panelJs)) {
    fail('the Q&A view lost its search box, or typing re-renders the whole panel');
} else {
    ok('the Q&A tab lists the log with search and feature filter, no hand-off');
}

// The work order tab sits between 要確認 and Q&A, and only reads WorkOrder.md.
const tabsSource = (/function tabsBar\(\) \{[\s\S]*?\n {4}\}/.exec(panelJs) || [''])[0];
const tabKeys = [...tabsSource.matchAll(/\{ key: '(\w+)', label:/g)].map((m) => m[1]);
if (tabKeys.join(',') !== 'grid,attention,order,qa') {
    fail(`tab order must be grid, attention, order, qa; got ${tabKeys.join(', ')}`);
} else if (!/view === 'order'/.test(panelJs) || !/function renderWorkOrder\(rootData\)/.test(panelJs)) {
    fail('the 作業順 tab is not rendered');
} else if (!/parser\.readWorkOrder\(root\)/.test(source)) {
    fail('extension.js does not pass the work order to the panel');
} else {
    ok('the 作業順 tab sits between 要確認 and Q&A');
}

if (/\.(cell|colhd|rowhd)[^{]*\{[^}]*max-width/.test(cssRules)) {
    fail('.cell / .colhd / .rowhd must not cap their width; size the grid track instead');
} else if (/gridTemplateColumns[\s\S]{0,200}1fr/.test(panelJs)
    && /\.grid\s*\{[^}]*min-width:\s*max-content/.test(cssRules)) {
    // max-content over a 1fr track is the content's own width, so one long line
    // would push the grid wider than the panel and never stop.
    fail('.grid must not combine min-width: max-content with 1fr tracks');
} else {
    ok('column width is decided by the grid track alone');
}

// 7. extension.js loads against a stubbed host
const originalResolve = Module._resolveFilename;
// extension.js requires the parser from its vendored-modules folder, which the
// generated extension carries.
Module._resolveFilename = function (request, parent, ...args) {
    if (request === 'vscode') return 'vscode';
    return originalResolve.call(this, request, parent, ...args);
};
// A fake webview panel that records what the extension posts to it and lets the
// test play the webview's side (send a message, focus, close).
function fakePanel() {
    const handlers = { message: [], dispose: [], viewState: [] };
    const fake = {
        received: [],
        viewColumn: 1,
        active: false,
        reveal: () => {},
        webview: {
            options: {},
            html: '',
            cspSource: 'vscode-resource:',
            asWebviewUri: (uri) => uri.fsPath,
            postMessage: (message) => { fake.received.push(message); return Promise.resolve(true); },
            onDidReceiveMessage: (fn) => { handlers.message.push(fn); return {}; },
        },
        onDidDispose: (fn) => { handlers.dispose.push(fn); return {}; },
        onDidChangeViewState: (fn) => { handlers.viewState.push(fn); return {}; },
        send: (message) => Promise.all(handlers.message.map((fn) => fn(message))),
        focus: () => { fake.active = true; handlers.viewState.forEach((fn) => fn({ webviewPanel: fake })); },
        close: () => handlers.dispose.forEach((fn) => fn()),
    };
    return fake;
}
const commandHandlers = {};
let serializer = null;
const createdPanels = [];
require.cache['vscode'] = {
    id: 'vscode',
    filename: 'vscode',
    loaded: true,
    exports: {
        commands: {
            registerCommand: (name, fn) => { commandHandlers[name] = fn; return {}; },
            executeCommand: async () => {},
        },
        window: {
            createOutputChannel: () => ({ appendLine: () => {} }),
            showErrorMessage: () => {},
            registerWebviewPanelSerializer: (type, impl) => { serializer = impl; return {}; },
            createWebviewPanel: () => { const created = fakePanel(); createdPanels.push(created); return created; },
        },
        workspace: {
            workspaceFolders: undefined,
            createFileSystemWatcher: () => ({
                onDidChange: () => ({}), onDidCreate: () => ({}), onDidDelete: () => ({}), dispose: () => {},
            }),
            onDidChangeWorkspaceFolders: () => ({}),
        },
        Uri: { file: (p) => ({ fsPath: p }) },
        ViewColumn: { Active: 1, Beside: 2 },
    },
};
const extension = require(path.join(EXT_DIR, 'extension.js'));
if (typeof extension.activate !== 'function' || typeof extension.deactivate !== 'function') {
    fail('extension.js does not export activate/deactivate');
} else {
    const subscriptions = [];
    extension.activate({ subscriptions, extensionPath: EXT_DIR });
    ok(`extension.js activates and registers ${subscriptions.length} disposables`);
    // Without a serializer the panel vanishes on every window reload, which also
    // hides the fact that a reload happened at all.
    if (!source.includes('registerWebviewPanelSerializer')) {
        fail('the panel is not restored after a window reload');
    } else {
        ok('the panel is restored after a window reload');
    }
}

// 8. two panels at once: a tab restored after a window reload is revived only
//    when shown, so the open command can create a panel next to it. Each panel
//    must keep getting its own answers, and closing one must not orphan the other.
(async () => {
    const dataCount = (fake) => fake.received.filter((m) => m.type === 'data').length;
    commandHandlers['aiWorkFeaturesPanel.open']();
    const opened = createdPanels[0];
    const restored = fakePanel();
    await serializer.deserializeWebviewPanel(restored, {});

    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-labels-'));
    const featureName = 'd-003-improve-api';
    fs.mkdirSync(path.join(workspace, '.agents/workflow/features', featureName), { recursive: true });
    const host = require.cache['vscode'].exports.workspace;
    host.workspaceFolders = [{ name: 'test', uri: { fsPath: workspace } }];
    try {
        await opened.send({ type: 'refresh' });
        const payload = opened.received.find((message) => message.type === 'data').payload;
        if (payload.labels[featureName] !== 'D-003-ImproveAPI' || payload.roots[0].features[0].name !== featureName) {
            fail('feature label or original folder name missing');
        } else {
            ok('numbered feature labels preserve the original folder name');
        }
    } finally {
        host.workspaceFolders = undefined;
        fs.rmSync(workspace, { recursive: true, force: true });
    }
    if (dataCount(opened) !== 1 || dataCount(restored) !== 0) {
        fail(`reload in the opened panel must answer that panel (opened=${dataCount(opened)}, restored=${dataCount(restored)})`);
    } else {
        ok('reload answers the panel whose button was pressed, even with a restored panel beside it');
    }

    restored.close();
    await opened.send({ type: 'refresh' });
    if (dataCount(opened) !== 2) {
        fail('closing the restored panel left the opened panel without updates');
    } else {
        ok('closing one panel leaves the other one updating');
    }

    commandHandlers['aiWorkFeaturesPanel.refresh']();
    if (dataCount(opened) !== 3) {
        fail('the refresh command does not reach the remaining panel');
    } else {
        ok('the refresh command reaches every open panel');
    }

    commandHandlers['aiWorkFeaturesPanel.open']();
    if (createdPanels.length !== 1) {
        fail('the open command created another panel while one was still open');
    } else {
        ok('the open command reveals the open panel instead of adding one');
    }

    console.log(failures ? `\n${failures} FAILURES` : '\nALL OK');
    process.exit(failures ? 1 : 0);
})().catch((error) => {
    console.log('NG  multi-panel check threw: ' + error.stack);
    process.exit(1);
});
