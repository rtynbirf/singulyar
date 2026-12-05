import test from 'node:test';
import assert from 'node:assert/strict';
import { auditSemanticPreservation } from './semantic-preservation.mjs';

const enc = s => new TextEncoder().encode(s);
const base = {
  runId:'run-1', sourceRef:'sha256:source', processorRef:'translator:model@revision',
  sourceBytes:enc('The pilot did not land on Monday.'),
  outputBytes:enc('Der Pilot landete am Montag nicht.')
};
const sourceClaim = { id:'c1', span:{start:0,end:33}, predicate:'land', participants:['pilot'],
  relations:['agent:pilot'], polarity:'NEGATIVE', modality:'ASSERTED', quantity:null, time:'MONDAY' };
const targetClaim = { ...sourceClaim, span:{start:0,end:34} };

test('byte provenance hashes original UTF-8 payloads and compares supplied structure', () => {
  const r = auditSemanticPreservation({...base, sourceClaims:[sourceClaim], outputClaims:[targetClaim]});
  assert.match(r.source.sha256,/^[a-f0-9]{64}$/);
  assert.equal(r.source.byteLength, base.sourceBytes.length);
  assert.equal(r.verdict,'NO_STRUCTURAL_MISMATCH_FOUND');
  assert.equal(r.counts.SUPPORTED_COMPARISON,7);\n  assert.equal(r.findings[0].sourceSpan.coordinateSystem,'UTF16_CODE_UNIT');
});

test('polarity inversion is a contradiction requiring human review', () => {
  const r = auditSemanticPreservation({...base, sourceClaims:[sourceClaim],
    outputClaims:[{...targetClaim,polarity:'POSITIVE'}]});
  assert.equal(r.verdict,'HUMAN_REVIEW_REQUIRED');
  assert.ok(r.findings.some(x=>x.field==='polarity' && x.status==='CONTRADICTION'));
});

test('missing annotations remain UNKNOWN, never silently equal', () => {
  const a={...sourceClaim}; delete a.modality;
  const b={...targetClaim}; delete b.modality;
  const r=auditSemanticPreservation({...base,sourceClaims:[a],outputClaims:[b]});
  assert.equal(r.verdict,'UNKNOWN');
  assert.ok(r.findings.some(x=>x.field==='modality' && x.status==='UNKNOWN'));
});

test('added and omitted propositions are exposed', () => {
  const extra={...targetClaim,id:'c2'};
  const r=auditSemanticPreservation({...base,sourceClaims:[sourceClaim],outputClaims:[targetClaim,extra]});
  assert.ok(r.findings.some(x=>x.kind==='ADDITION'));
  const r2=auditSemanticPreservation({...base,sourceClaims:[sourceClaim],outputClaims:[]});
  assert.ok(r2.findings.some(x=>x.kind==='OMISSION'));
});

test('rejects invalid UTF-8 and duplicate claim ids', () => {
  assert.throws(()=>auditSemanticPreservation({...base,sourceBytes:new Uint8Array([0xff])}),/valid UTF-8/);
  assert.throws(()=>auditSemanticPreservation({...base,sourceClaims:[sourceClaim,sourceClaim]}),/unique/);\n  assert.throws(()=>auditSemanticPreservation({...base,sourceClaims:null}),/must be arrays/);
});
