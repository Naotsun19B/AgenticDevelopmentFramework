import assert from 'node:assert/strict';
import { test } from 'node:test';

import { arePaseoToolsEnabled } from '../plugins/mcp-status/server/paseo-tools-setting';

test('the current setting wins over the older one', () => {
  assert.equal(arePaseoToolsEnabled({ daemon: { mcp: { injectIntoAgents: true }, tools: { enabled: false } } }), false);
  assert.equal(arePaseoToolsEnabled({ daemon: { mcp: { injectIntoAgents: false }, tools: { enabled: true } } }), true);
});

test('the current setting is on unless it is turned off', () => {
  assert.equal(arePaseoToolsEnabled({ daemon: { mcp: { injectIntoAgents: false }, tools: {} } }), true);
});

test('the older setting is read while the current one is absent', () => {
  assert.equal(arePaseoToolsEnabled({ daemon: { mcp: { injectIntoAgents: false } } }), false);
  assert.equal(arePaseoToolsEnabled({ daemon: { mcp: { injectIntoAgents: true } } }), true);
});

test('a config without either setting counts as enabled', () => {
  assert.equal(arePaseoToolsEnabled({}), true);
  assert.equal(arePaseoToolsEnabled(null), true);
});
