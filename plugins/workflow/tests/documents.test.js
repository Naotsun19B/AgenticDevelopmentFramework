'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const parser = require('../core/ai-work-parser.js');

function project(context) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-test-'));
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}

function write(root, file, text) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text, 'utf8');
}

function header(kind) {
    return '---\nschema-version: 2\ndocument-type: ' + kind + '\n---\n';
}

const example = header('checks') + '## Sample\n- [ ] C-001: test\n  - status: not-run\n  - 期待結果: Fail or Failed\n';

for (const root of parser.WORKFLOW_ROOTS) {
    for (const folder of ['Features', 'features']) {
        test(root + '/' + folder + ' preserves legacy results and isolates v2 prose', (context) => {
            const workspace = project(context);
            const directory = root + '/' + folder + '/b-001-demo/';
            write(workspace, directory + (folder === 'Features' ? 'Checks.md' : 'checks.md'), example);
            write(workspace, directory + (folder === 'Features' ? 'Tasks.md' : 'tasks.md'), '## Plan\n- [ ] T-001: test\n  - 結果: Fail\n');
            const [feature] = parser.readFeatures(workspace);
            assert.equal(feature.tasks.fail, 1);
            assert.equal(feature.checks.fail, 0);
            assert.equal(feature.checks.groups[0].items[0].line, 5);
            assert.equal(feature.checks.groups[0].items[0].status, 'not-run');
            assert.deepEqual(feature.attention.map((item) => item.identifier), ['T-001']);
            assert.equal(feature.checks.progress, 0);
            assert.deepEqual(feature.phase, { kind: 'phase', current: 1, total: 1 });
            const sync = spawnSync(process.env.ADF_TEST_PYTHON || 'python',
                [path.join(__dirname, '../scripts/understanding_sync.py'), 'begin', 'b-001-demo'],
                { cwd: workspace, encoding: 'utf8' });
            assert.equal(sync.status, 0, sync.stderr);
            const syncFile = folder === 'Features' ? 'Understanding.md' : 'understanding.md';
            assert.ok(fs.readdirSync(path.join(workspace, directory)).includes(syncFile));
        });
    }
}

test('v2 invalid or unsupported data never falls back to prose', (context) => {
    const workspace = project(context);
    for (const invalid of [
        example.replace('not-run', 'unknown'),
        example.replace('  - status: not-run', ''),
        example + '  - status: failed\n',
        example + '- [ ] C-001: duplicate\n  - status: failed\n',
        example.replace('not-run', 'passed'),
        example.replace('version: 2', 'version: 3'),
        example.replace('type: checks', 'type: tasks'),
    ]) {
        write(workspace, '.ai-work/Features/Example/Checks.md', invalid);
        const [feature] = parser.readFeatures(workspace);
        assert.ok(feature.checks.error);
        assert.deepEqual(feature.badges, []);
    }
});

test('direct notes share status validation and ignore fenced examples', (context) => {
    const workspace = project(context);
    write(workspace, '.agents/workflow/features/example/notes.md', header('notes') +
        '## 作業\n- [x] T-001: build\n  - status: done\n## 確認\n- [ ] C-001: try\n  - status: failed\n' +
        '~~~\n- [x] C-002: ignored\n~~~\n## 判断\n### DEC-001: choose\n- status: on-hold\n');
    const [feature] = parser.readFeatures(workspace);
    assert.equal(feature.tasks.done, 1);
    assert.equal(feature.checks.total, 1);
    assert.equal(feature.checks.fail, 1);
    assert.equal(feature.decisions.held, 1);
    assert.deepEqual(feature.attention.map((item) => item.reason), ['held', 'fail']);
    assert.equal(feature.tasks.progress, 100);
    assert.equal(feature.phase, null);
    assert.equal(feature.badges[0].command, '/workflow:quick-fix "' + workspace + '" example');
});

test('protected namespaces and external references survive a round trip', (context) => {
    const workspace = project(context);
    const run = (...args) => spawnSync(process.env.ADF_TEST_PYTHON || 'python',
        [path.join(__dirname, '../scripts/documents.py'), 'migrate', ...args], { cwd: workspace, encoding: 'utf8' });
    const recording = 'Audio/MyClip_01.wav';
    const record = '[spec](../../Audio/MySpec.md)\r\n';
    write(workspace, '.ai-work/Sources/' + recording, 'original');
    write(workspace, '.ai-work/Sources/Audio/MyRecord.md', record);
    write(workspace, '.ai-work/Sources/Audio/Files.json', '["MyClip_01.wav"]');
    write(workspace, '.ai-work/Audio/MySpec.md', '[clip](../Sources/' + recording + ')');
    write(workspace, '.ai-work/README.md', '[missing](Missing.md)');
    write(workspace, 'Content/Clip.uasset', Buffer.from('../.ai-work/Sources/' + recording, 'utf16le'));
    write(workspace, 'Config/Data.json', '[".ai-work/Sources"]');
    const preview = run();
    assert.equal(preview.status, 0, preview.stderr);
    assert.match(preview.stdout, /Protected link:/);
    assert.match(preview.stdout, /Pre-existing unresolved link: README.md: Missing.md/);
    assert.match(preview.stdout, /Clip\.uasset/);
    assert.match(preview.stdout, /Data\.json/);
    assert.equal(run('--apply').status, 1);
    assert.ok(!fs.existsSync(path.join(workspace, '.workflow-history')));
    const applied = run('--apply', '--accept-references');
    assert.equal(applied.status, 0, applied.stderr);
    const modern = path.join(workspace, '.agents/workflow');
    assert.equal(fs.readFileSync(path.join(modern, 'sources/Audio/MyRecord.md'), 'utf8'), record);
    assert.equal(fs.readFileSync(path.join(modern, 'audio/my-spec.md'), 'utf8'), '[clip](../sources/' + recording + ')');
    write(modern, 'sources/' + recording, 'modified');
    assert.match(run('--restore', '--apply').stderr, /Protected content differs/);
    write(modern, 'sources/' + recording, 'original');
    write(modern, 'audio/my-spec.md', 'new work');
    const restored = run('--restore', '--apply');
    assert.equal(restored.status, 0, restored.stderr);
    const archive = restored.stdout.trim().split('Retained pre-restore tree at ')[1];
    assert.equal(fs.readFileSync(path.join(archive, 'audio/my-spec.md'), 'utf8'), 'new work');
    assert.ok(fs.existsSync(path.join(workspace, '.ai-work/Sources/' + recording)));
});

test('restore checks journaled references and Git LFS before completing the switch', (context) => {
    const workspace = project(context);
    const run = (...args) => spawnSync(process.env.ADF_TEST_PYTHON || 'python',
        [path.join(__dirname, '../scripts/documents.py'), 'migrate', ...args], { cwd: workspace, encoding: 'utf8' });
    const read = (file) => fs.readFileSync(path.join(workspace, file), 'utf8');
    const git = (...args) => spawnSync('git', args, { cwd: workspace, encoding: 'utf8' });
    assert.equal(git('init', '-q').status, 0);
    const original = {
        'AGENTS.md': '\uFEFFLocal edit\r\n.ai-work/Knowledge/MyNote.md\r\n',
        '.gitattributes': '.ai-work/**/*.wav filter=lfs -text\n',
        '.agents/code-style/overrides/content-assets.md': 'See .ai-work/Knowledge/MyNote.md\n',
        'Config/DefaultUAIP.ini': '; .ai-work/Knowledge/MyNote.md\n',
    };
    for (const [name, text] of Object.entries(original)) write(workspace, name, text);
    write(workspace, '.ai-work/Knowledge/MyNote.md', 'note');
    write(workspace, '.ai-work/Sources/Clip.wav', 'data');
    write(workspace, '.agents/code-style/rules/generated.md', '.ai-work/Knowledge/MyNote.md');
    const preview = run();
    assert.equal(preview.status, 0, preview.stderr);
    assert.match(preview.stdout, /Journal external edit: AGENTS.md/);
    assert.equal(read('AGENTS.md'), original['AGENTS.md']);
    const result = run('--apply', '--accept-references');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(read('.agents/code-style/rules/generated.md'), '.ai-work/Knowledge/MyNote.md');
    for (const name of Object.keys(original)) assert.match(read(name), /\.agents\/workflow\//);
    assert.match(read('AGENTS.md'), /knowledge\/my-note.md/);
    const migrated = read('AGENTS.md');
    write(workspace, 'AGENTS.md', migrated + 'later edit');
    for (const args of [[], ['--apply']]) {
        assert.match(run('--restore', ...args).stderr, /conflict.*AGENTS.md/);
        assert.equal(read('AGENTS.md'), migrated + 'later edit');
        assert.match(read('.gitattributes'), /\.agents\/workflow/);
        assert.ok(fs.existsSync(path.join(workspace, '.agents/workflow')));
    }
    write(workspace, 'AGENTS.md', migrated);
    write(workspace, '.git/info/attributes', '*.wav -filter\n');
    assert.match(run('--restore', '--apply').stderr, /Missing restored Git LFS/);
    assert.equal(read('AGENTS.md'), migrated);
    assert.ok(fs.existsSync(path.join(workspace, '.agents/workflow')));
    write(workspace, '.git/info/attributes', '');
    write(workspace, 'Config/DefaultUAIP.ini', original['Config/DefaultUAIP.ini']);
    const restore = run('--restore', '--apply');
    assert.equal(restore.status, 0, restore.stderr);
    assert.match(restore.stdout, /Verified original LFS filters: 1/);
    for (const [name, text] of Object.entries(original)) assert.equal(read(name), text);
    assert.equal(git('ls-files').stdout, '');
});

test('old backups require matching file sets and a free destination', (context) => {
    const workspace = project(context);
    const restore = () => spawnSync(process.env.ADF_TEST_PYTHON || 'python',
        [path.join(__dirname, '../scripts/documents.py'), 'migrate', '--restore', '--apply'],
        { cwd: workspace, encoding: 'utf8' });
    write(workspace, '.workflow-backup/Sources/MyClip_01.wav', 'audio');
    write(workspace, '.agents/workflow/sources/my-clip-01.wav', 'audio');
    write(workspace, '.workflow-backup/MyDoc.md', 'old');
    assert.match(restore().stderr, /file sets differ/);
    write(workspace, '.agents/workflow/my-doc.md', 'current');
    const result = restore();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(path.join(workspace, '.ai-work/MyDoc.md'), 'utf8'), 'old');
    assert.notEqual(restore().status, 0);
});

test('Git exclusions block migration before writes, with rule details', (context) => {
    const workspace = project(context);
    const run = (...args) => spawnSync(process.env.ADF_TEST_PYTHON || 'python', [path.join(__dirname, '../scripts/documents.py'), ...args],
        { cwd: workspace, encoding: 'utf8' });
    const old = '.ai-work/Features/B-001-MyProject/Checks.md';
    const target = '.agents/workflow/features/b-001-my-project/checks.md';
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: workspace }).status, 0);
    write(workspace, old, example + '[link](Checks.md)\n[external](https://example.org/Checks.md)\n' +
        '[self](.ai-work/Features/B-001-MyProject/Checks.md#test)\n');
    for (const rule of ['.agents/', '.agents/workflow/**/*.md', '.agents/*\n!.agents/workflow/\nchecks.md']) {
        write(workspace, '.gitignore', rule + '\n');
        const blocked = run('migrate', '--apply');
        assert.equal(blocked.status, 1);
        assert.match(blocked.stderr, /Git ignores workflow paths/);
        assert.match(blocked.stderr, /\.gitignore:/);
        assert.ok(fs.existsSync(path.join(workspace, old)));
        assert.ok(!fs.existsSync(path.join(workspace, '.agents')));
    }
    write(workspace, '.gitignore', '.agents/*\n!.agents/workflow/\n');
    write(workspace, '.git/info/exclude', 'checks.md\n');
    assert.match(run('migrate').stderr, /info[\\/]exclude/);
    write(workspace, '.git/info/exclude', '');
    const excludes = path.join(workspace, 'global-excludes');
    write(workspace, 'global-excludes', 'checks.md\n');
    assert.equal(spawnSync('git', ['config', 'core.excludesFile', excludes], { cwd: workspace }).status, 0);
    assert.match(run('migrate').stderr, /global-excludes/);
    write(workspace, 'global-excludes', '');
    const preview = run('migrate');
    assert.equal(preview.status, 0, preview.stderr);
    assert.ok(!fs.existsSync(path.join(workspace, '.agents')));
    const applied = run('migrate', '--apply');
    assert.equal(applied.status, 0, applied.stderr);
    assert.match(fs.readFileSync(path.join(workspace, target), 'utf8'), /\(checks.md\)/);
    const migrated = fs.readFileSync(path.join(workspace, target), 'utf8');
    assert.ok(migrated.includes('https://example.org/Checks.md'));
    assert.ok(migrated.includes(target + '#test'));
    const backups = path.join(workspace, '.git/workflow-backups');
    const backup = path.join(backups, fs.readdirSync(backups)[0], 'active/legacy');
    assert.ok(fs.existsSync(path.join(backup, 'Features/B-001-MyProject/Checks.md')));
    assert.equal(run('validate').status, 0);
    assert.equal(run('migrate', '--apply').status, 0);
    assert.equal(run('migrate', '--restore').status, 0);
    assert.ok(fs.existsSync(path.join(workspace, target)));
    assert.equal(run('migrate', '--restore', '--apply').status, 0);
    assert.ok(fs.existsSync(path.join(workspace, old)));
    assert.equal(run('migrate', '--apply').status, 0);
});

test('conflicts stop writes, even when both layouts have valid documents', (context) => {
    const workspace = project(context);
    write(workspace, '.ai-work/Features/Old/Checks.md', example);
    write(workspace, '.agents/workflow/features/new/checks.md', example);
    assert.throws(() => parser.readFeatures(workspace), /Conflicting/);
    const result = spawnSync(process.env.ADF_TEST_PYTHON || 'python',
        [path.join(__dirname, '../scripts/documents.py'), 'migrate', '--apply'], { cwd: workspace, encoding: 'utf8' });
    assert.match(result.stderr, /Conflicting/);
    assert.ok(!fs.existsSync(path.join(workspace, '.workflow-backup')));
});

test('the shipped plans and direct-route examples satisfy the panel contract', (context) => {
    const workspace = project(context);
    let count = 0;
    for (const source of ['roles/task-planner.md', 'roles/check-planner.md', 'references/routes.md']) {
        const text = fs.readFileSync(path.join(__dirname, '..', source), 'utf8');
        for (const match of text.matchAll(/^`{4}markdown\r?\n(---\r?\nschema-version: 2\r?\ndocument-type: (\w+)[\s\S]*?)^`{4}/gm)) {
            const directory = '.agents/workflow/features/example-' + count++;
            write(workspace, directory + '/' + match[2] + '.md', match[1]);
            const feature = parser.readFeature(path.join(workspace, directory));
            for (const section of [feature.tasks, feature.checks, feature.decisions]) {
                assert.equal(section.error, undefined, source + ': ' + section.error);
            }
            assert.ok(feature.tasks.total || feature.checks.total);
        }
    }
    assert.equal(count, 6);
});
