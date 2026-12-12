import {createHash,timingSafeEqual} from 'node:crypto';

const ALGORITHM='sha-256+jcs-rfc8785';
const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);

function assertUnicodeScalarString(value,label='string') {
  for(let i=0;i<value.length;i++) {
    const c=value.charCodeAt(i);
    if(c>=0xD800&&c<=0xDBFF) {
      const next=value.charCodeAt(i+1);
      if(!(next>=0xDC00&&next<=0xDFFF)) throw new TypeError('JCS_INVALID_UNICODE: '+label);
      i++;
    } else if(c>=0xDC00&&c<=0xDFFF) throw new TypeError('JCS_INVALID_UNICODE: '+label);
  }
  return value;
}

/** RFC 8785 JSON Canonicalization Scheme for I-JSON values. */
export function canonicalizeJCS(value) {
  const seen=new Set();
  function encode(v,path) {
    if(v===null)return 'null';
    if(typeof v==='string')return JSON.stringify(assertUnicodeScalarString(v,path));
    if(typeof v==='boolean')return v?'true':'false';
    if(typeof v==='number') {
      if(!Number.isFinite(v))throw new TypeError('JCS_NON_FINITE_NUMBER: '+path);
      return JSON.stringify(v); // ECMAScript NumberToString; also canonicalizes -0 to 0.
    }
    if(typeof v!=='object')throw new TypeError('JCS_UNSUPPORTED_VALUE: '+path);
    if(seen.has(v))throw new TypeError('JCS_CYCLIC_VALUE: '+path);
    if(Object.getOwnPropertySymbols(v).length)throw new TypeError('JCS_SYMBOL_KEY: '+path);
    seen.add(v);
    try {
      if(Array.isArray(v)) {
        const parts=[];
        for(let i=0;i<v.length;i++) {
          if(!own(v,String(i)))throw new TypeError('JCS_SPARSE_ARRAY: '+path);
          const d=Object.getOwnPropertyDescriptor(v,String(i));
          if(!d||!('value'in d))throw new TypeError('JCS_ACCESSOR: '+path);
          parts.push(encode(d.value,path+'['+i+']'));
        }
        const extra=Object.keys(v).filter(k=>!/^(0|[1-9][0-9]*)$/.test(k)||Number(k)>=v.length);
        if(extra.length)throw new TypeError('JCS_ARRAY_EXTRA_PROPERTY: '+path);
        return '['+parts.join(',')+']';
      }
      const proto=Object.getPrototypeOf(v);
      if(proto!==Object.prototype&&proto!==null)throw new TypeError('JCS_NON_PLAIN_OBJECT: '+path);
      const keys=Object.keys(v);
      for(const key of keys)assertUnicodeScalarString(key,path+' key');
      // JS default sort compares UTF-16 code units, as required by RFC 8785.
      keys.sort();
      const parts=[];
      for(const key of keys) {
        const d=Object.getOwnPropertyDescriptor(v,key);
        if(!d||!('value'in d))throw new TypeError('JCS_ACCESSOR: '+path+'.'+key);
        parts.push(JSON.stringify(key)+':'+encode(d.value,path+'.'+key));
      }
      return '{'+parts.join(',')+'}';
    } finally {seen.delete(v);}
  }
  return encode(value,'$');
}

const PLAN_REQUIRED=['protocol','planId','createdAt','expiresAt','messageRef','senderId','recipientId','purpose','capabilitySnapshotRefs','adapterTrustEvidenceRefs','routePlan','selectedRouteId','consentRecordRefs','humanActionProofRef','policyDigest','digestAlgorithm'];
const PLAN_ALLOWED=new Set([...PLAN_REQUIRED,'planDigest']);
function assertEHCPlanShape(plan) {
  for(const key of PLAN_REQUIRED) if(!own(plan,key)) throw new TypeError('EHC_PLAN_REQUIRED_FIELD_MISSING: '+key);
  for(const key of Object.keys(plan)) if(!PLAN_ALLOWED.has(key)) throw new TypeError('EHC_PLAN_UNKNOWN_FIELD: '+key);
  for(const key of ['planId','senderId','recipientId','purpose']) if(typeof plan[key]!=='string'||!plan[key]) throw new TypeError('EHC_PLAN_INVALID_FIELD: '+key);
  if(!plan.messageRef||plan.messageRef.protocol!=='SNG-MSG/1'||typeof plan.messageRef.id!=='string'||!plan.messageRef.id) throw new TypeError('EHC_PLAN_INVALID_MESSAGE_REF');
  if(!Array.isArray(plan.capabilitySnapshotRefs)||!plan.capabilitySnapshotRefs.length||plan.capabilitySnapshotRefs.some(x=>typeof x!=='string'||!x)) throw new TypeError('EHC_PLAN_INVALID_CAPABILITY_REFS');
  for(const key of ['adapterTrustEvidenceRefs','consentRecordRefs']) if(!Array.isArray(plan[key])||plan[key].some(x=>typeof x!=='string'||!x)) throw new TypeError('EHC_PLAN_INVALID_FIELD: '+key);
  if(!plan.routePlan||typeof plan.routePlan!=='object'||Array.isArray(plan.routePlan)) throw new TypeError('EHC_PLAN_INVALID_ROUTE_PLAN');
  if(plan.selectedRouteId!==null&&(typeof plan.selectedRouteId!=='string'||!plan.selectedRouteId)) throw new TypeError('EHC_PLAN_INVALID_SELECTED_ROUTE');
  if(plan.humanActionProofRef!==null&&(typeof plan.humanActionProofRef!=='string'||!plan.humanActionProofRef)) throw new TypeError('EHC_PLAN_INVALID_HUMAN_ACTION_REF');
  if(typeof plan.policyDigest!=='string'||!/^sha256:[0-9a-f]{64}$/.test(plan.policyDigest)) throw new TypeError('EHC_PLAN_INVALID_POLICY_DIGEST');
  const created=Date.parse(plan.createdAt),expires=Date.parse(plan.expiresAt);
  if(typeof plan.createdAt!=='string'||typeof plan.expiresAt!=='string'||!Number.isFinite(created)||!Number.isFinite(expires)||expires<=created) throw new TypeError('EHC_PLAN_INVALID_LIFETIME');
}
export function digestEHCPlan(planWithoutDigest) {
  if(!planWithoutDigest||typeof planWithoutDigest!=='object'||Array.isArray(planWithoutDigest))
    throw new TypeError('EHC_PLAN_INVALID');
  if(own(planWithoutDigest,'planDigest'))throw new TypeError('EHC_PLAN_DIGEST_MUST_BE_OMITTED');
  if(planWithoutDigest.protocol!=='EHC-PLAN/1.0')throw new TypeError('EHC_PLAN_PROTOCOL_UNSUPPORTED');
  if(planWithoutDigest.digestAlgorithm!==ALGORITHM)throw new TypeError('EHC_PLAN_DIGEST_ALGORITHM_UNSUPPORTED');
  assertEHCPlanShape(planWithoutDigest);
  const bytes=Buffer.from(canonicalizeJCS(planWithoutDigest),'utf8');
  return 'sha256:'+createHash('sha256').update(bytes).digest('hex');
}

export function createEHCPlan(planWithoutDigest) {
  const planDigest=digestEHCPlan(planWithoutDigest);
  return Object.freeze({...planWithoutDigest,planDigest});
}

export function verifyEHCPlan(plan) {
  try {
    if(!plan||typeof plan!=='object'||Array.isArray(plan)||typeof plan.planDigest!=='string')
      return {valid:false,status:'INVALID',reason:'EHC_PLAN_DIGEST_MISSING'};
    const {planDigest,...payload}=plan;
    const expected=digestEHCPlan(payload);
    const actualBytes=Buffer.from(planDigest,'utf8'),expectedBytes=Buffer.from(expected,'utf8');
    const matches=actualBytes.length===expectedBytes.length&&timingSafeEqual(actualBytes,expectedBytes);
    return matches
      ?{valid:true,status:'VALID',planDigest:expected,algorithm:ALGORITHM}
      :{valid:false,status:'INVALID',reason:'EHC_PLAN_DIGEST_MISMATCH',expectedDigest:expected};
  } catch(error) {
    return {valid:false,status:'INVALID',reason:error?.message||'EHC_PLAN_INVALID'};
  }
}

export const EHC_PLAN_DIGEST_ALGORITHM=ALGORITHM;
