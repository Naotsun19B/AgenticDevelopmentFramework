// The features-panel settings shared by the plugin and Plugin Settings: where a chosen document
// opens, its check, and the file in the user data area. Run from the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/features-panel-settings.test.ts

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';

import {
  DEFAULT_FEATURES_PANEL_SETTINGS,
  type DocumentOpening,
  featuresPanelSettingsOf,
  featuresPanelSettingsProblem,
} from '../shared/features-panel-settings/settings';
import {
  featuresPanelSettingsPath,
  readFeaturesPanelSettings,
  writeFeaturesPanelSettings,
} from '../shared/features-panel-settings/store';

describe('the choices', () => {
  test('a document opens in the file tab until the person picks another', () => {
    assert.deepEqual(DEFAULT_FEATURES_PANEL_SETTINGS, { documentOpening: 'file-tab' });
  });

  test('each place a document can open is accepted, and nothing else', () => {
    assert.equal(featuresPanelSettingsProblem({ documentOpening: 'file-tab' }), null);
    assert.equal(featuresPanelSettingsProblem({ documentOpening: 'document-tab' }), null);
    assert.match(featuresPanelSettingsProblem({ documentOpening: 'modal' as DocumentOpening }) ?? '', /one of/);
  });

  test('a document without a valid choice gives the default', () => {
    for (const document of [{}, null, [], 'text', { documentOpening: 'modal' }]) {
      assert.deepEqual(featuresPanelSettingsOf(document), DEFAULT_FEATURES_PANEL_SETTINGS, JSON.stringify(document));
    }

    assert.deepEqual(featuresPanelSettingsOf({ documentOpening: 'document-tab' }), { documentOpening: 'document-tab' });
  });
});

describe('the settings file', () => {
  // The scratch user data area, set as ADF_HOME for each test.
  let scratchRoot = '';

  // ADF_HOME as it was before the tests, restored after them.
  const originalAdfHome = process.env.ADF_HOME;

  before(() => {
    scratchRoot = mkdtempSync(path.join(tmpdir(), 'features-panel-settings-'));
  });

  afterEach(() => {
    rmSync(path.join(scratchRoot, 'config'), { recursive: true, force: true });
  });

  after(() => {
    rmSync(scratchRoot, { recursive: true, force: true });
    if (originalAdfHome === undefined) {
      delete process.env.ADF_HOME;
    } else {
      process.env.ADF_HOME = originalAdfHome;
    }
  });

  test('a missing file reads as the defaults', () => {
    process.env.ADF_HOME = scratchRoot;
    assert.equal(featuresPanelSettingsPath(), path.join(scratchRoot, 'config', 'features-panel.json'));
    assert.deepEqual(readFeaturesPanelSettings(), DEFAULT_FEATURES_PANEL_SETTINGS);
  });

  test('a save keeps the file\'s other keys and reads back', () => {
    process.env.ADF_HOME = scratchRoot;
    mkdirSync(path.join(scratchRoot, 'config'), { recursive: true });
    writeFileSync(featuresPanelSettingsPath(), JSON.stringify({ note: 'mine' }));

    const saved = writeFeaturesPanelSettings({ documentOpening: 'document-tab' });

    assert.deepEqual(saved, { documentOpening: 'document-tab' });
    assert.deepEqual(readFeaturesPanelSettings(), { documentOpening: 'document-tab' });
    assert.deepEqual(
      JSON.parse(readFileSync(featuresPanelSettingsPath(), 'utf8')),
      { note: 'mine', documentOpening: 'document-tab' },
    );
  });

  test('an invalid save is refused and leaves the file alone', () => {
    process.env.ADF_HOME = scratchRoot;
    mkdirSync(path.join(scratchRoot, 'config'), { recursive: true });
    writeFileSync(featuresPanelSettingsPath(), JSON.stringify({ documentOpening: 'file-tab' }));

    assert.throws(() => writeFeaturesPanelSettings({ documentOpening: 'modal' as DocumentOpening }), /one of/);
    assert.deepEqual(JSON.parse(readFileSync(featuresPanelSettingsPath(), 'utf8')), { documentOpening: 'file-tab' });
  });
});
