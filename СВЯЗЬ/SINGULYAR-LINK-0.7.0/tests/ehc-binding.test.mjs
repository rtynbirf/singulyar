import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createEHCPlanMessage, verifyEHCPlanMessage } from "../public/ehc-binding.js";
import { canonicalize } from "../public/sucp-crypto.js";
import { createEHCPlan, verifyEHCPlan } from "../../../БИБЛИОТЕКИ/ehc/providers/ehc-plan.mjs";
globalThis.crypto ||= webcrypto;

const basePlan=async()=>{
 const payload={protocol:"EHC-PLAN/1.0",planId:"plan:160",createdAt:"2026-12-12T10:00:00.000Z",expiresAt:"2026-12-12T10:05:00.000Z",messageRef:{protocol:"SNG-MSG/1",id:"message:160"},senderId:"alice",recipientId:"bob",purpose:"communication",capabilitySnapshotRefs:["cap:1"],adapterTrustEvidenceRefs:[],routePlan:{protocol:"SNG-COMM-PLAN/0.1",source:"alice",target:"bob",purpose:"communication",messageRef:{protocol:"SNG-MSG/1",id:"message:160"},routes:[],diagnostics:[],truncated:false,constraints:{maxHops:1,maxRoutes:1},fidelityPolicy:"UNKNOWN_UNTIL_VERIFIED"},selectedRouteId:null,consentRecordRefs:[],humanActionProofRef:null,policyDigest:"sha256:"+"a".repeat(64),digestAlgorithm:"sha-256+jcs-rfc8785"};
 const digest=[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalize(payload))))].map(x=>x.toString(16).padStart(2,"0")).join("");
 return {...payload,planDigest:"sha256:"+digest};
};

test("EHC-160 binds a verified EHCPlan digest and messageRef to one SUCP transport event",async()=>{
 const plan=await basePlan();
 const serialized=await createEHCPlanMessage(plan,"Привет","evt_transport_160");
 const result=await verifyEHCPlanMessage(serialized,"evt_transport_160");
 assert.equal(result.valid,true);
 assert.equal(result.message.messageId,"message:160");
 assert.equal(result.planDigest,plan.planDigest);
 assert.equal((await verifyEHCPlanMessage(serialized,"evt_other")).reason,"EHC_TRANSPORT_EVENT_MISMATCH");
});

test("EHC-160 rejects altered plan, digest and message reference",async()=>{
 const plan=await basePlan();
 const serialized=JSON.parse(await createEHCPlanMessage(plan,"hello","evt_160"));
 serialized.plan.purpose="exfiltration";
 assert.equal((await verifyEHCPlanMessage(serialized,"evt_160")).valid,false);
 const valid=JSON.parse(await createEHCPlanMessage(plan,"hello","evt_160"));
 valid.messageId="message:spoofed";
 assert.equal((await verifyEHCPlanMessage(valid,"evt_160")).reason,"EHC_MESSAGE_REF_MISMATCH");
});

test("EHC-160 refuses an unbound or malformed plan before encryption",async()=>{
 const plan=await basePlan();plan.planDigest="sha256:"+"0".repeat(64);
 await assert.rejects(()=>createEHCPlanMessage(plan,"hello","evt_160"),/EHC_PLAN_DIGEST_MISMATCH/);
});

test("EHC-160 rejects non-I-JSON Unicode before digest verification",async()=>{
 const plan=await basePlan();
 plan.purpose="invalid-\uD800";
 assert.equal((await verifyEHCPlanMessage({protocol:"EHC-SUCP-MESSAGE/1.0",messageId:plan.messageRef.id,transportEventId:"evt_160",planDigest:plan.planDigest,plan,text:"hello"})).reason,"JCS_INVALID_UNICODE: $.purpose");
});

test("EHC-160 browser binding digest is byte-identical to the canonical Node EHCPlan provider",async()=>{
 const plan=await basePlan();
 const {planDigest,...payload}=plan;
 const canonicalPlan=createEHCPlan(payload);
 assert.equal(canonicalPlan.planDigest,planDigest);
 assert.equal(verifyEHCPlan(canonicalPlan).valid,true);
 assert.equal((await verifyEHCPlanMessage(await createEHCPlanMessage(canonicalPlan,"cross-runtime","evt_cross"),"evt_cross")).valid,true);
});

test("EHC-160 binds plan sender and recipient to authenticated SUCP identities",async()=>{
 const plan=await basePlan();
 const serialized=await createEHCPlanMessage(plan,"identity-bound","evt_identity");
 assert.equal((await verifyEHCPlanMessage(serialized,"evt_identity",{senderId:"alice",recipientId:"bob"})).valid,true);
 assert.equal((await verifyEHCPlanMessage(serialized,"evt_identity",{senderId:"mallory",recipientId:"bob"})).reason,"EHC_PLAN_SENDER_MISMATCH");
 assert.equal((await verifyEHCPlanMessage(serialized,"evt_identity",{senderId:"alice",recipientId:"mallory"})).reason,"EHC_PLAN_RECIPIENT_MISMATCH");
});
