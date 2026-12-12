import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const root = new URL('../schemas/ehc/', import.meta.url);
const names = [
  'adapter-trust-evidence.schema.json',
  'capability-snapshot.schema.json',
  'consent-record.schema.json',
  'human-action-proof.schema.json',
  'ehc-plan.schema.json',
  'transport-receipt.schema.json',
  'fidelity-report.schema.json',
  'deletion-receipt.schema.json'
];
const load = async name => JSON.parse(await readFile(new URL(name, root), 'utf8'));
const required = (schema, keys) => assert.deepEqual(schema.required, keys);

test('all eight EHC contracts are draft 2020-12 schemas with unique absolute IDs', async () => {
  const schemas = await Promise.all(names.map(load));
  const ids = schemas.map(s => s.$id);
  assert.equal(new Set(ids).size, 8);
  for (const s of schemas) {
    assert.equal(s.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.match(s.$id, /^https:\/\/rtynbirf\.github\.io\/singulyar\/schemas\/ehc\//);
    assert.equal(s.additionalProperties, false);
  }
});

test('trust evidence binds exact adapter manifest, publisher, chain and revocation epoch', async () => {
  const s = await load(names[0]);
  required(s, ['protocol','evidenceId','adapterId','adapterVersion','manifestDigest','publisherId','signature','certificateChain','revocation','verification','issuedAt','expiresAt']);
  assert.equal(s.properties.protocol.const, 'EHC-ADAPTER-TRUST/1.0');
  assert.ok(s.properties.revocation.properties.epoch);
  assert.ok(s.properties.verification.properties.verifierId);
});

test('capability snapshot is revisioned and can represent missing trust without inventing it', async () => {
  const s = await load(names[1]);
  assert.ok(s.required.includes('revision'));
  assert.ok(s.properties.adapters.items.required.includes('trustEvidenceRef'));
  assert.deepEqual(s.properties.adapters.items.properties.trustEvidenceRef.anyOf[1], {type:'null'});
});

test('consent record is scoped and encodes grant/revoke invariants', async () => {
  const s = await load(names[2]);
  for (const k of ['subjectId','recipientId','purpose','resource','scopes','decision','version','humanActionProofRef']) assert.ok(s.required.includes(k));
  assert.equal(s.allOf.length, 2);
});

test('human action proof binds exact plan, actor, recipient, purpose, nonce and expiry', async () => {
  const s = await load(names[3]);
  for (const k of ['actorId','deviceId','planDigest','recipientId','purpose','scopes','nonce','expiresAt','verificationRef']) assert.ok(s.required.includes(k));
});

test('EHCPlan composes existing SNG-COMM-PLAN and uses JCS SHA-256 digest', async () => {
  const s = await load(names[4]);
  assert.equal(s.properties.routePlan.$ref, 'https://rtynbirf.github.io/singulyar/schemas/sng-comm-plan-0.1.schema.json');
  assert.equal(s.properties.digestAlgorithm.const, 'sha-256+jcs-rfc8785');
  assert.ok(s.required.includes('planDigest'));
});

test('transport receipt separates transport acceptance from recipient-device delivery', async () => {
  const s = await load(names[5]);
  assert.deepEqual(s.properties.eventType.enum, ['transport_accepted','delivered']);
  assert.equal(s.allOf.length, 2);
  assert.ok(s.required.includes('planDigest'));
});

test('Fidelity PASS/FAIL require validated method, reviewed corpus and evidence', async () => {
  const s = await load(names[6]);
  assert.equal(s.properties.status.enum[0], 'NOT_ASSESSED');
  assert.equal(s.allOf[0].then.properties.method.properties.validationStatus.const, 'validated');
  assert.equal(s.allOf[0].then.properties.corpus.properties.reviewStatus.const, 'human_reviewed');
  assert.equal(s.allOf[0].then.properties.evidenceRef.type, 'string');
});

test('Deletion complete requires complete provenance and all targets erased', async () => {
  const s = await load(names[7]);
  assert.equal(s.allOf[0].if.properties.status.const, 'complete');
  assert.equal(s.allOf[0].then.properties.provenanceClosure.properties.status.const, 'complete');
  assert.deepEqual(s.allOf[0].then.properties.targets.items.properties.status.enum, ['deleted','crypto_erased']);
});
