// Finding the `.ai-work` entries a question names.
//
// Uses only Node's built-in test runner. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test plugins/question-assist/tests/references.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  type DocumentReader,
  extractReferenceIds,
  findChecklistItem,
  findDecisionEntry,
  findLedgerEntry,
  matchFeatures,
  resolveReferences,
} from '../core/references.ts';

/** The ledger of undecided items, with the template's placeholder entry. */
const TBD = [
  '# 未決事項',
  '',
  '## D-### <タイトル>（決定済み）',
  '',
  '## D-140 保存形式の移行方針（P2）',
  '',
  '- 状態: 未決',
  '- 論点: **旧形式**を読めるままにするか',
  '',
  '## D-142 設定画面（P2）',
  '- 状態: 未決',
].join('\n');

/** A feature's task list with an open and a done task. */
const TASKS = [
  '## Phase 1',
  '- [ ] T-101: 新モジュールの骨格を作る',
  '  > ⏸ 保留: 依存の整理待ち（DEC-003）',
  '- [x] T-102: スナップショット型を定義する',
].join('\n');

/** A feature's decision log with one entry on hold. */
const DECISIONS = [
  '### DEC-003: 依存の向き',
  '- ステータス: 保留',
  '- 理由: 循環を避けたい',
].join('\n');

describe('ids', () => {
  test('ids are found in order, once each, and not inside longer tokens', () => {
    assert.deepEqual(extractReferenceIds('D-140 と T-101、また D-140 と DEC-003。XYZ-B-1 や T-12345 は違う'), [
      'D-140',
      'T-101',
      'DEC-003',
    ]);
  });

  test('a placeholder is not an id', () => {
    assert.deepEqual(extractReferenceIds('## D-### <タイトル>'), []);
  });
});

describe('documents', () => {
  test('a ledger entry carries its title and first body lines', () => {
    assert.deepEqual(findLedgerEntry(TBD, 'D-140'), {
      title: '保存形式の移行方針（P2）',
      detail: ['状態: 未決', '論点: 旧形式を読めるままにするか'],
      line: 5,
    });
    assert.equal(findLedgerEntry(TBD, 'D-14'), undefined);
  });

  test('a checklist item carries its state and its own notes', () => {
    assert.deepEqual(findChecklistItem(TASKS, 'T-101'), {
      title: '新モジュールの骨格を作る',
      detail: ['状態: 未完了', '⏸ 保留: 依存の整理待ち（DEC-003）'],
      line: 2,
    });
    assert.deepEqual(findChecklistItem(TASKS, 'T-102')?.detail, ['状態: 完了']);
  });

  test('a decision entry carries its status', () => {
    assert.equal(findDecisionEntry(DECISIONS, 'DEC-003')?.detail[0], 'ステータス: 保留');
  });

  test('a feature is matched by its folder name or the part after its id prefix', () => {
    const names = ['B-008-SaveFormatMigration', 'Short', 'Launcher'];
    assert.deepEqual(matchFeatures('SaveFormatMigration の Phase 2 について', names), [
      'B-008-SaveFormatMigration',
    ]);
    assert.deepEqual(matchFeatures('Launcher の起動方法', names), ['Launcher']);
  });
});

/** A reader over an in-memory project. */
function memoryReader(files: Record<string, string>, times: Record<string, number> = {}): DocumentReader {
  return {
    readText: async (path) => files[path],
    listDirectories: async (path) => [...new Set(Object.keys(files)
      .filter((file) => file.startsWith(`${path}/`))
      .map((file) => file.slice(path.length + 1).split('/'))
      .filter((parts) => parts.length > 1)
      .map((parts) => parts[0] ?? ''))],
    modifiedMs: async (path) => times[path] ?? 0,
  };
}

describe('resolving', () => {
  test('finds a kebab-case feature and registry', async () => {
    const reader = memoryReader({
      '.agents/workflow/features/b-001-demo/tasks.md': '- [ ] T-101: Title',
      '.agents/workflow/knowledge/decisions-tbd.md': TBD,
    });
    const result = await resolveReferences(reader, 'D-140 B-001 T-101', '');
    assert.equal(result.feature, 'b-001-demo');
    assert.equal(result.references[0].file, '.agents/workflow/knowledge/decisions-tbd.md');
    assert.equal(result.references[2].file, '.agents/workflow/features/b-001-demo/tasks.md');
  });

  test('ids resolve across ledgers and the feature the question names', async () => {
    const reader = memoryReader({
      '.ai-work/Knowledge/DecisionsTbd.md': TBD,
      '.ai-work/Features/B-008-SaveFormatMigration/Tasks.md': TASKS,
      '.ai-work/Features/B-008-SaveFormatMigration/Decisions.md': DECISIONS,
      '.ai-work/Features/Other/Tasks.md': '- [ ] T-101: 別機能のタスク',
    });

    const resolved = await resolveReferences(
      reader,
      'SaveFormatMigration の T-101 を D-140 の決定前に進めますか？',
      '直前に DEC-003 を保留にしました',
    );

    assert.equal(resolved.feature, 'B-008-SaveFormatMigration');
    assert.deepEqual(resolved.references.map((reference) => [reference.id, reference.file, reference.line]), [
      ['T-101', '.ai-work/Features/B-008-SaveFormatMigration/Tasks.md', 2],
      ['D-140', '.ai-work/Knowledge/DecisionsTbd.md', 5],
      ['DEC-003', '.ai-work/Features/B-008-SaveFormatMigration/Decisions.md', 1],
      ['B-008-SaveFormatMigration', '.ai-work/Features/B-008-SaveFormatMigration', 0],
    ]);
  });

  test('without a named feature, the most recently worked-on one is searched first', async () => {
    const reader = memoryReader(
      {
        '.ai-work/Features/Old/Tasks.md': '- [ ] T-101: 古い機能',
        '.ai-work/Features/New/Tasks.md': '- [ ] T-101: 新しい機能',
      },
      { '.ai-work/Features/Old/Tasks.md': 1, '.ai-work/Features/New/Tasks.md': 2 },
    );

    const resolved = await resolveReferences(reader, 'T-101 を先にやりますか？', '');
    assert.equal(resolved.references[0]?.title, '新しい機能');
    assert.equal(resolved.feature, 'New');
  });

  test('a D-### missing from the ledger is still listed, pointing at the ADRs', async () => {
    const reader = memoryReader({ '.ai-work/Knowledge/DecisionsTbd.md': TBD });

    const resolved = await resolveReferences(reader, 'D-999 は？', '');

    assert.ok(resolved.references[0]?.title?.includes('ADR'));
    assert.equal(resolved.references[0]?.line, 0);
  });

  test('a B-### that names a feature folder brings that feature', async () => {
    const reader = memoryReader({
      '.ai-work/Knowledge/Backlog.md': '## B-008 保存形式の移行（P1）',
      '.ai-work/Features/B-008-SaveFormatMigration/Tasks.md': TASKS,
    });

    const resolved = await resolveReferences(reader, 'B-008 を始めますか？', '');
    assert.equal(resolved.feature, 'B-008-SaveFormatMigration');
    assert.deepEqual(resolved.references.map((reference) => reference.kind), ['backlog', 'feature']);
  });
});
