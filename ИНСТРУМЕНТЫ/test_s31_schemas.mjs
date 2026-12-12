import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const load = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));

test('SNG-COMM-PLAN/0.1 schema is versioned and matches route states', async () => {
  const s = await load('../schemas/sng-comm-plan-0.1.schema.json');
  assert.equal(s.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(s.properties.protocol.const, 'SNG-COMM-PLAN/0.1');
  assert.ok(s.$id.startsWith('https://'));
  assert.deepEqual(s.properties.routes.items.properties.status.enum, ['within_policy','needs_consent','outside_preferences','unavailable']);
  assert.equal(s.properties.routes.items.properties.metrics.properties.latencyAggregation.const, 'sum-of-per-edge-quantiles-not-end-to-end-quantile');
  assert.ok(s.properties.routes.items.properties.adapterRequirements.items.properties.manifestDigest);
  assert.ok(s.properties.routes.items.required.includes('counterpartyId'));
  assert.equal(s.$defs.consentRequirement.properties.party.enum.includes('counterparty'), true);
});

test('SNG-COMM-RECEIPT/0.1 schema separates delivery, perception and understanding', async () => {
  const s = await load('../schemas/sng-comm-receipt-0.1.schema.json');
  assert.equal(s.properties.protocol.const, 'SNG-COMM-RECEIPT/0.1');
  assert.ok(s.$id.startsWith('https://'));
  const states = s.properties.state.enum;
  assert.ok(states.includes('delivered'));
  assert.ok(states.includes('perceived'));
  assert.ok(states.includes('understood'));
  assert.equal(s.properties.events.items.properties.evidence.required.includes('ref'), true);
});
