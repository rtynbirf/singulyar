'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const registryPath = path.join(__dirname, '../docs/accessibility-content-sources.json');
const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
assert.equal(registry.schemaVersion, 1);
assert.ok(Array.isArray(registry.sources) && registry.sources.length >= 5);
const ids = new Set();
for (const source of registry.sources) {
  assert.ok(source.id && !ids.has(source.id), 'source ids must be present and unique');
  ids.add(source.id);
  assert.ok(source.title && source.publisher && source.kind && source.implementationRule);
  assert.ok(/^https:\/\//.test(source.url), 'source URLs must use HTTPS');
  assert.ok(Array.isArray(source.use) && source.use.length > 0);
}
for (const id of ['wcag-22', 'etsi-en-301-549-v4-1-1', 'iso-9241-210', 'wai-aria-apg', 'wai-cognitive', 'wai-adapt']) {
  assert.ok(ids.has(id), 'required primary source missing: ' + id);
}
console.log('PASS accessibility source registry: ' + registry.sources.length + ' curated sources');
