import test from 'node:test';
import assert from 'node:assert/strict';
import {canonicalizeJCS,createEHCPlan,digestEHCPlan,verifyEHCPlan} from '../БИБЛИОТЕКИ/ehc/providers/ehc-plan.mjs';

const base=()=>({
 protocol:'EHC-PLAN/1.0',planId:'plan:140-test',createdAt:'2026-12-12T09:00:00.000Z',
 expiresAt:'2026-12-12T09:05:00.000Z',messageRef:{protocol:'SNG-MSG/1',id:'message:1'},
 senderId:'alice',recipientId:'bob',purpose:'communication',
 capabilitySnapshotRefs:['cap:alice:1'],adapterTrustEvidenceRefs:['trust:adapter:1'],
 routePlan:{protocol:'SNG-COMM-PLAN/0.1',messageRef:{id:'message:1'},routes:[]},
 selectedRouteId:null,consentRecordRefs:['consent:1'],humanActionProofRef:null,
 policyDigest:'sha256:'+'a'.repeat(64),digestAlgorithm:'sha-256+jcs-rfc8785'
});

test('JCS sorts object keys recursively and preserves array order',()=>{
 assert.equal(canonicalizeJCS({z:1,a:{y:2,b:3},items:[3,1]}),'{"a":{"b":3,"y":2},"items":[3,1],"z":1}');
});
test('JCS uses ECMAScript number serialization and canonicalizes negative zero',()=>{
 assert.equal(canonicalizeJCS([-0,1e-7,1e+21]),'[0,1e-7,1e+21]');
});
test('JCS rejects non-I-JSON values, invalid Unicode, cycles and accessors',()=>{
 assert.throws(()=>canonicalizeJCS({x:NaN}),/JCS_NON_FINITE_NUMBER/);
 assert.throws(()=>canonicalizeJCS({x:Infinity}),/JCS_NON_FINITE_NUMBER/);
 assert.throws(()=>canonicalizeJCS({x:undefined}),/JCS_UNSUPPORTED_VALUE/);
 assert.throws(()=>canonicalizeJCS({x:'\uD800'}),/JCS_INVALID_UNICODE/);
 const cyclic={};cyclic.self=cyclic;
 assert.throws(()=>canonicalizeJCS(cyclic),/JCS_CYCLIC_VALUE/);
 const getter={};Object.defineProperty(getter,'x',{enumerable:true,get(){return 1;}});
 assert.throws(()=>canonicalizeJCS(getter),/JCS_ACCESSOR/);
});
test('EHCPlan creation computes SHA-256 over JCS with planDigest omitted',()=>{
 const plan=createEHCPlan(base());
 assert.match(plan.planDigest,/^sha256:[0-9a-f]{64}$/);
 assert.equal(verifyEHCPlan(plan).valid,true);
 const {planDigest,...payload}=plan;
 assert.equal(planDigest,digestEHCPlan(payload));
 assert.equal(Object.isFrozen(plan),true);
});
test('EHCPlan verifier detects mutation of every digest-bound field',()=>{
 const plan=createEHCPlan(base());
 for(const field of ['recipientId','purpose','selectedRouteId','policyDigest','expiresAt','humanActionProofRef']) {
  const changed={...plan,[field]:field==='selectedRouteId'?'route:changed':'changed'};
  assert.equal(verifyEHCPlan(changed).valid,false,field);
 }
});
test('EHCPlan rejects a supplied digest during creation and unsupported algorithm',()=>{
 const withDigest={...base(),planDigest:'sha256:'+'0'.repeat(64)};
 assert.throws(()=>digestEHCPlan(withDigest),/EHC_PLAN_DIGEST_MUST_BE_OMITTED/);
 assert.throws(()=>digestEHCPlan({...base(),digestAlgorithm:'sha-256'}),/EHC_PLAN_DIGEST_ALGORITHM_UNSUPPORTED/);
});
test('EHCPlan verifier fails closed on absent or malformed digest',()=>{
 assert.equal(verifyEHCPlan(base()).valid,false);
 const plan=createEHCPlan(base());
 assert.equal(verifyEHCPlan({...plan,planDigest:'not-a-digest'}).valid,false);
});

test('EHCPlan enforces v1 required fields and rejects unknown fields before digesting',()=>{
 const incomplete=base();delete incomplete.recipientId;
 assert.throws(()=>createEHCPlan(incomplete),/EHC_PLAN_REQUIRED_FIELD_MISSING/);
 assert.throws(()=>createEHCPlan({...base(),surprise:true}),/EHC_PLAN_UNKNOWN_FIELD/);
 assert.throws(()=>createEHCPlan({...base(),expiresAt:'2026-12-12T08:59:00.000Z'}),/EHC_PLAN_INVALID_LIFETIME/);
});
