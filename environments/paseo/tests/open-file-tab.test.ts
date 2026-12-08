// Opening a file in Paseo's file tab: an open tab of the file is reused, however its path was
// written. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/open-file-tab.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type {
  PluginLayoutTab,
  PluginPanelTarget,
  PluginTabLocation,
  PluginWorkspaceLayout,
} from '@getpaseo/plugin/client';

import { openFileTab, openFileTabPath } from '../shared/file-tab/open-file-tab';

/** The workspace the tabs are opened in. */
const WORKSPACE_DIRECTORY = 'F:\\Projects\\Sample';

/** A workspace layout holding `tabs`, which records what it is asked to open. */
interface FakeLayout {
  /** The layout handed to the code under test. */
  layout: PluginWorkspaceLayout;

  /** The targets `open` was called with, in order. */
  opened: PluginPanelTarget[];
}

/** A file tab showing `path`. */
function fileTab(id: string, path: string): PluginLayoutTab {
  return { id, paneId: 'main', panelId: 'paseo/file', params: { path }, locations: ['workspace'], title: id, modified: false };
}

/** A layout with `tabs` open and `focusedTabId` in front. */
function fakeLayout(tabs: readonly PluginLayoutTab[], focusedTabId: string | null = null): FakeLayout {
  const opened: PluginPanelTarget[] = [];
  const layoutState = { panes: [], tabs, focusedPaneId: 'main', focusedTabId, explorer: { visible: false } };
  const layout = {
    workspaceId: 'workspace',
    get: () => layoutState,
    open: (target: PluginPanelTarget): PluginTabLocation => {
      opened.push(target);
      return { tabId: 'opened', paneId: 'main' };
    },
  } as unknown as PluginWorkspaceLayout;
  return { layout, opened };
}

describe('openFileTabPath', () => {
  test('finds a tab the Files explorer opened by a path relative to the workspace', () => {
    const { layout } = fakeLayout([fileTab('explorer', '.ai-work/feature/WorkOrder.md')]);
    const found = openFileTabPath(layout, WORKSPACE_DIRECTORY, 'F:\\Projects\\Sample\\.ai-work\\feature\\WorkOrder.md');

    assert.equal(found, '.ai-work/feature/WorkOrder.md');
  });

  test('finds a tab opened by an absolute path written another way', () => {
    const { layout } = fakeLayout([fileTab('link', 'f:/projects/sample/.ai-work/feature/WorkOrder.md')]);
    const found = openFileTabPath(layout, WORKSPACE_DIRECTORY, 'F:\\Projects\\Sample\\.ai-work\\feature\\WorkOrder.md');

    assert.equal(found, 'f:/projects/sample/.ai-work/feature/WorkOrder.md');
  });

  test('prefers the focused tab when several show the file', () => {
    const { layout } = fakeLayout(
      [
        fileTab('first', '.ai-work/feature/WorkOrder.md'),
        fileTab('focused', 'F:/Projects/Sample/.ai-work/feature/WorkOrder.md'),
      ],
      'focused',
    );
    const found = openFileTabPath(layout, WORKSPACE_DIRECTORY, 'F:/Projects/Sample/.ai-work/feature/WorkOrder.md');

    assert.equal(found, 'F:/Projects/Sample/.ai-work/feature/WorkOrder.md');
  });

  test('finds no tab for another file or for another panel', () => {
    const otherPanelTab: PluginLayoutTab = {
      ...fileTab('plugin', 'F:/Projects/Sample/.ai-work/feature/WorkOrder.md'),
      panelId: 'features-panel/document',
    };
    const { layout } = fakeLayout([fileTab('other', '.ai-work/feature/Design.md'), otherPanelTab]);
    const found = openFileTabPath(layout, WORKSPACE_DIRECTORY, 'F:/Projects/Sample/.ai-work/feature/WorkOrder.md');

    assert.equal(found, null);
  });
});

describe('openFileTab', () => {
  test('opens with the open tab\'s own path so Paseo reuses that tab', () => {
    const { layout, opened } = fakeLayout([fileTab('explorer', '.ai-work/feature/WorkOrder.md')]);
    openFileTab(layout, WORKSPACE_DIRECTORY, 'F:\\Projects\\Sample\\.ai-work\\feature\\WorkOrder.md', 12, 15);

    assert.deepEqual(opened, [
      { panelId: 'paseo/file', params: { path: '.ai-work/feature/WorkOrder.md', lineStart: 12, lineEnd: 15 } },
    ]);
  });

  test('opens a file without an open tab by its path with forward slashes', () => {
    const { layout, opened } = fakeLayout([]);
    openFileTab(layout, WORKSPACE_DIRECTORY, 'F:\\Projects\\Sample\\notes.md', 3);

    assert.deepEqual(opened, [{ panelId: 'paseo/file', params: { path: 'F:/Projects/Sample/notes.md', lineStart: 3 } }]);
  });
});
