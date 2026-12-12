import { canonicalize } from "./sucp-crypto.js";

const encoder = new TextEncoder();
const digestHex = bytes => [...new Uint8Array(bytes)].map(x=>x.toString(16).padStart(2,"0")).join("");

function assertJCSValue(value, seen=new Set(), path="$") {
  if(typeof value==="string"){
    for(let i=0;i<value.length;i++){
      const c=value.charCodeAt(i);
      if(c>=0xD800&&c<=0xDBFF){const n=value.charCodeAt(i+1);if(!(n>=0xDC00&&n<=0xDFFF))throw new TypeError("JCS_INVALID_UNICODE: "+path);i++;}
      else if(c>=0xDC00&&c<=0xDFFF)throw new TypeError("JCS_INVALID_UNICODE: "+path);
    }
    return;
  }
  if(value===null||typeof value==="boolean"||typeof value==="number")return;
  if(typeof value!=="object")throw new TypeError("JCS_UNSUPPORTED_VALUE: "+path);
  if(seen.has(value))throw new TypeError("JCS_CYCLIC_VALUE: "+path);
  if(Object.getOwnPropertySymbols(value).length)throw new TypeError("JCS_SYMBOL_KEY: "+path);
  seen.add(value);
  try{
    if(Array.isArray(value)){
      for(let i=0;i<value.length;i++){
        if(!Object.prototype.hasOwnProperty.call(value,String(i)))throw new TypeError("JCS_SPARSE_ARRAY: "+path);
        const d=Object.getOwnPropertyDescriptor(value,String(i));
        if(!d||!("value" in d))throw new TypeError("JCS_ACCESSOR: "+path);
        assertJCSValue(d.value,seen,path+"["+i+"]");
      }
      if(Object.keys(value).some(k=>!/^(0|[1-9][0-9]*)$/.test(k)||Number(k)>=value.length))throw new TypeError("JCS_ARRAY_EXTRA_PROPERTY: "+path);
    }else{
      const proto=Object.getPrototypeOf(value);
      if(proto!==Object.prototype&&proto!==null)throw new TypeError("JCS_NON_PLAIN_OBJECT: "+path);
      for(const key of Object.keys(value)){
        assertJCSValue(key,seen,path+" key");
        const d=Object.getOwnPropertyDescriptor(value,key);
        if(!d||!("value" in d))throw new TypeError("JCS_ACCESSOR: "+path+"."+key);
        assertJCSValue(d.value,seen,path+"."+key);
      }
    }
  }finally{seen.delete(value);}
}

export async function verifyEHCPlan(plan) {
  try {
    if (!plan || typeof plan !== "object" || Array.isArray(plan) || typeof plan.planDigest !== "string") return { valid:false, reason:"EHC_PLAN_DIGEST_MISSING" };
    assertJCSValue(plan);
    if (plan.protocol !== "EHC-PLAN/1.0" || plan.digestAlgorithm !== "sha-256+jcs-rfc8785") return { valid:false, reason:"EHC_PLAN_PROTOCOL_UNSUPPORTED" };
    const required=["protocol","planId","createdAt","expiresAt","messageRef","senderId","recipientId","purpose","capabilitySnapshotRefs","adapterTrustEvidenceRefs","routePlan","selectedRouteId","consentRecordRefs","humanActionProofRef","policyDigest","digestAlgorithm"];
    const allowed=new Set([...required,"planDigest"]);
    if(required.some(key=>!Object.prototype.hasOwnProperty.call(plan,key))||Object.keys(plan).some(key=>!allowed.has(key))) return {valid:false,reason:"EHC_PLAN_SHAPE_INVALID"};
    if(!plan.messageRef||plan.messageRef.protocol!=="SNG-MSG/1"||typeof plan.messageRef.id!=="string"||!plan.messageRef.id) return {valid:false,reason:"EHC_PLAN_MESSAGE_REF_INVALID"};
    if(!Array.isArray(plan.capabilitySnapshotRefs)||!plan.capabilitySnapshotRefs.length||plan.capabilitySnapshotRefs.some(x=>typeof x!=="string"||!x)) return {valid:false,reason:"EHC_PLAN_CAPABILITY_REFS_INVALID"};
    if(!Array.isArray(plan.adapterTrustEvidenceRefs)||!Array.isArray(plan.consentRecordRefs)) return {valid:false,reason:"EHC_PLAN_EVIDENCE_REFS_INVALID"};
    if(typeof plan.planId!=="string"||!plan.planId||typeof plan.senderId!=="string"||!plan.senderId||typeof plan.recipientId!=="string"||!plan.recipientId||typeof plan.purpose!=="string"||!plan.purpose) return {valid:false,reason:"EHC_PLAN_IDENTITY_FIELDS_INVALID"};
    if(typeof plan.policyDigest!=="string"||!/^sha256:[0-9a-f]{64}$/.test(plan.policyDigest)) return {valid:false,reason:"EHC_PLAN_POLICY_DIGEST_INVALID"};
    if(!Number.isFinite(Date.parse(plan.createdAt))||!Number.isFinite(Date.parse(plan.expiresAt))||Date.parse(plan.expiresAt)<=Date.parse(plan.createdAt)) return {valid:false,reason:"EHC_PLAN_LIFETIME_INVALID"};
    const { planDigest, ...payload } = plan;
    const digest = "sha256:" + digestHex(await crypto.subtle.digest("SHA-256", encoder.encode(canonicalize(payload))));
    return digest === planDigest ? { valid:true, planDigest:digest } : { valid:false, reason:"EHC_PLAN_DIGEST_MISMATCH" };
  } catch (error) {
    return { valid:false, reason:error?.message || "EHC_PLAN_INVALID" };
  }
}

export async function createEHCPlanMessage(plan, text, transportEventId) {
  const verified = await verifyEHCPlan(plan);
  if (!verified.valid) throw new Error(verified.reason);
  if (typeof text !== "string" || !text.length) throw new TypeError("EHC_MESSAGE_TEXT_REQUIRED");
  if (typeof transportEventId !== "string" || !transportEventId) throw new TypeError("EHC_TRANSPORT_EVENT_ID_REQUIRED");
  if (plan.messageRef?.protocol !== "SNG-MSG/1" || typeof plan.messageRef.id !== "string" || !plan.messageRef.id) throw new TypeError("EHC_PLAN_MESSAGE_REF_INVALID");
  return JSON.stringify({
    protocol:"EHC-SUCP-MESSAGE/1.0",
    messageId:plan.messageRef.id,
    transportEventId,
    planDigest:verified.planDigest,
    plan,
    text
  });
}

export async function verifyEHCPlanMessage(serialized, expectedTransportEventId, expected={}) {
  try {
    const message = typeof serialized === "string" ? JSON.parse(serialized) : serialized;
    if (!message || message.protocol !== "EHC-SUCP-MESSAGE/1.0") return { valid:false, reason:"EHC_MESSAGE_PROTOCOL_UNSUPPORTED" };
    const verified = await verifyEHCPlan(message.plan);
    if (!verified.valid) return verified;
    if (message.planDigest !== verified.planDigest || message.plan.planDigest !== verified.planDigest) return { valid:false, reason:"EHC_MESSAGE_PLAN_DIGEST_MISMATCH" };
    if (message.messageId !== message.plan.messageRef?.id) return { valid:false, reason:"EHC_MESSAGE_REF_MISMATCH" };
    if (message.transportEventId !== expectedTransportEventId) return { valid:false, reason:"EHC_TRANSPORT_EVENT_MISMATCH" };
    if (expected.senderId!==undefined&&message.plan.senderId!==expected.senderId) return {valid:false,reason:"EHC_PLAN_SENDER_MISMATCH"};
    if (expected.recipientId!==undefined&&message.plan.recipientId!==expected.recipientId) return {valid:false,reason:"EHC_PLAN_RECIPIENT_MISMATCH"};
    if (typeof message.text !== "string" || !message.text.length) return { valid:false, reason:"EHC_MESSAGE_TEXT_INVALID" };
    return { valid:true, message, planDigest:verified.planDigest };
  } catch (error) {
    return { valid:false, reason:error?.message || "EHC_MESSAGE_INVALID" };
  }
}
