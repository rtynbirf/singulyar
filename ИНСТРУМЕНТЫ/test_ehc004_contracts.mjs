import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const schema = JSON.parse(await readFile(new URL('../schemas/ehc-v3.2-contracts-0.1.schema.json', import.meta.url), 'utf8'));
const expected = {
  AdapterTrustEvidence: ['adapterId','manifestDigest','status','trustRootId','revocationEpoch','expiresAt','evidenceRef'],
  CapabilitySnapshot: ['registryRevision','capturedAt','expiresAt','capabilities'],
  ConsentRecord: ['subject','recipientId','purpose','resource','scopes','expiresAt','policyVersion','issuer','auditEventRef'],
  HumanActionProof: ['actor','planDigest','recipientId','purpose','scopes','nonce','expiresAt','method','evidenceRef'],
  EHCPlan: ['messageRef','capabilitySnapshotRef','adapterTrustEvidenceRefs','consentRecordRefs','route','digests','expiresAt'],
  TransportReceipt: ['messageRef','planDigest','senderDeviceId','recipientDeviceId','eventId','idempotencyKey','sequence','evidenceRef'],
  FidelityReport: ['status','sourceRepresentation','targetRepresentation','transformations','knownLosses','ambiguities','evaluator'],
  DeletionReceipt: ['requestId','status','stoppedProcessing','targets','evidenceRefs']
};

test('EHC-004 publishes all eight strict versioned contract definitions', () => {
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.equal(schema.$id, 'https://rtynbirf.github.io/singulyar/schemas/ehc-v3.2-contracts-0.1.schema.json');
  assert.deepEqual(Object.keys(schema.$defs).sort(), Object.keys(expected).sort());
  for (const [name, fields] of Object.entries(expected)) {
    const def = schema.$defs[name];
    assert.equal(def.type, 'object', name);
    assert.equal(def.additionalProperties, false, name);
    for (const field of fields) assert.ok(def.required.includes(field), name + '.' + field);
  }
});

test('unknown trust, capability and consent states fail closed by contract', () => {
  assert.deepEqual(schema.$defs.AdapterTrustEvidence.properties.status.enum,
    ['VALID','INVALID','UNKNOWN','EXPIRED','REVOKED']);
  assert.ok(schema.$defs.CapabilitySnapshot.$ref === undefined);
  assert.ok(schema.$defs.CapabilitySnapshot.properties.capabilities.items.properties.state.enum.includes('UNKNOWN'));
  assert.deepEqual(schema.$defs.ConsentRecord.properties.status.enum,
    ['GRANTED','DENIED','REVOKED','EXPIRED']);
});

test('action proofs are plan-bound and nonce-bearing; plans bind all critical digests', () => {
  const action = schema.$defs.HumanActionProof;
  for (const field of ['planDigest','actor','recipientId','purpose','scopes','nonce','expiresAt','evidenceRef'])
    assert.ok(action.required.includes(field), field);
  assert.ok(action.properties.nonce.minLength >= 16);
  assert.deepEqual(schema.$defs.EHCPlan.properties.digests.required,
    ['policy','capabilitySnapshot','adapterManifests','recipient','message']);
});

test('transport, fidelity and deletion cannot overclaim outcomes', () => {
  assert.deepEqual(schema.$defs.TransportReceipt.properties.status.enum,
    ['QUEUED','ACCEPTED','DELIVERED','FAILED','UNKNOWN']);
  assert.equal(schema.$defs.FidelityReport.properties.status.enum[0], 'NOT_ASSESSED');
  assert.ok(schema.$defs.FidelityReport.properties.confidence.anyOf.some(x => x.type === 'null'));
  assert.ok(schema.$defs.DeletionReceipt.properties.status.enum.includes('PARTIAL'));
  assert.ok(schema.$defs.DeletionReceipt.properties.status.enum.includes('UNREACHABLE'));
});
