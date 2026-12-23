// Where the Features panel opens and where the documents chosen in it go. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/features-panel-placement.test.ts

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import type { PluginLayoutTab, PluginPane, PluginWorkspaceLayoutState } from '@getpaseo/plugin/client';

import {
  featuresLocationFor,
  isInExplorer,
  mainPaneIdOf,
} from '../plugins/features-panel/client/panel-placement';

/** The Features panel's qualified ID in the layouts below. */
const PANEL_ID = 'features-panel/features';

/** A Features tab in the pane, or in a sheet over the workspace when the pane is null. */
function featuresTab(id: string, paneId: string | null): PluginLayoutTab {
  return {
    id,
    paneId,
    panelId: PANEL_ID,
    params: {},
    locations: ['workspace', 'explorer'],
    title: id,
    modified: false,
  };
}

/** A layout with one main pane and the Explorer, which is listed among the panes only while shown. */
function layoutState(tabs: readonly PluginLayoutTab[], isExplorerVisible: boolean): PluginWorkspaceLayoutState {
  const paneOf = (id: string, kind: PluginPane['kind']): PluginPane => {
    const tabIds = tabs.filter((layoutTab) => layoutTab.paneId === id).map((layoutTab) => layoutTab.id);
    return { id, kind, tabIds, activeTabId: tabIds[0] ?? null };
  };
  return {
    panes: [paneOf('main', 'main'), ...(isExplorerVisible ? [paneOf('side', 'explorer')] : [])],
    tabs,
    focusedPaneId: 'main',
    focusedTabId: null,
    explorer: { visible: isExplorerVisible },
  };
}

describe('featuresLocationFor', () => {
  test('a phone gets the Explorer and a wide window a workspace tab', () => {
    assert.equal(featuresLocationFor(390), 'explorer');
    assert.equal(featuresLocationFor(599), 'explorer');
    assert.equal(featuresLocationFor(600), 'workspace');
    assert.equal(featuresLocationFor(1920), 'workspace');
  });
});

describe('isInExplorer', () => {
  test('tells an Explorer tab from a tab in a main pane', () => {
    const state = layoutState([featuresTab('docked', 'side'), featuresTab('tab', 'main')], true);

    assert.equal(isInExplorer(state, 'docked'), true);
    assert.equal(isInExplorer(state, 'tab'), false);
  });
});

describe('mainPaneIdOf', () => {
  test('finds the main pane that holds the panel', () => {
    assert.equal(mainPaneIdOf(layoutState([featuresTab('tab', 'main')], false), PANEL_ID), 'main');
  });

  test('never answers the Explorer, shown or hidden', () => {
    const tabs = [featuresTab('docked', 'side')];

    assert.equal(mainPaneIdOf(layoutState(tabs, true), PANEL_ID), null);
    assert.equal(mainPaneIdOf(layoutState(tabs, false), PANEL_ID), null);
  });

  test('prefers the main pane when the panel is in both places', () => {
    const state = layoutState([featuresTab('docked', 'side'), featuresTab('tab', 'main')], true);

    assert.equal(mainPaneIdOf(state, PANEL_ID), 'main');
  });

  test('answers null for a sheet or a panel that is not open', () => {
    assert.equal(mainPaneIdOf(layoutState([featuresTab('sheet', null)], false), PANEL_ID), null);
    assert.equal(mainPaneIdOf(layoutState([], true), PANEL_ID), null);
  });
});
