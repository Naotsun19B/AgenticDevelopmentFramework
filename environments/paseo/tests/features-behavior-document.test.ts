// Which Behavior document the Features panel opens in Paseo. Paseo's file tab previews HTML
// without scripts, so the panel opens the Behavior.md beside a generated Behavior.html. Run from
// the repository root:
//
//   node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/features-behavior-document.test.ts

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { behaviorForPaseo } from '../plugins/features-panel/server/behavior-document';

describe('behaviorForPaseo', () => {
  // A scratch folder holding one feature with both documents and one with the HTML only.
  let workRoot = '';

  before(() => {
    workRoot = mkdtempSync(path.join(tmpdir(), 'features-behavior-'));
    mkdirSync(path.join(workRoot, 'both'));
    mkdirSync(path.join(workRoot, 'html-only'));
    writeFileSync(path.join(workRoot, 'both', 'Behavior.html'), '<html></html>');
    writeFileSync(path.join(workRoot, 'both', 'Behavior.md'), '# Behavior');
    writeFileSync(path.join(workRoot, 'html-only', 'Behavior.html'), '<html></html>');
  });

  after(() => {
    rmSync(workRoot, { recursive: true, force: true });
  });

  test('opens the Markdown beside a generated HTML', () => {
    const htmlFile = path.join(workRoot, 'both', 'Behavior.html');
    const chosen = behaviorForPaseo({ present: true, file: htmlFile, isHtml: true });
    assert.deepEqual(chosen, { present: true, file: path.join(workRoot, 'both', 'Behavior.md'), isHtml: false });
  });

  test('keeps the HTML when no Markdown sits beside it', () => {
    const behavior = { present: true, file: path.join(workRoot, 'html-only', 'Behavior.html'), isHtml: true };
    assert.equal(behaviorForPaseo(behavior), behavior);
  });

  test('keeps a Markdown document as it is', () => {
    const behavior = { present: true, file: path.join(workRoot, 'both', 'Behavior.md'), isHtml: false };
    assert.equal(behaviorForPaseo(behavior), behavior);
  });

  test('keeps a missing document as it is', () => {
    const behavior = { present: false };
    assert.equal(behaviorForPaseo(behavior), behavior);
  });
});
