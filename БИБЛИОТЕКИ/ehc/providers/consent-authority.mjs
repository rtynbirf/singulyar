import {createHash, randomUUID} from 'node:crypto';
import {mkdir, open, readFile, rename} from 'node:fs/promises';
import {dirname} from 'node:path';

const canonical = value => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
};
const hash = value => createHash('sha256').update(value).digest('hex');
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));

async function withLock(path, fn, {timeoutMs=5000,staleMs=30000}={}) {
  await mkdir(dirname(path),{recursive:true});
  const lockPath=path+'.lock', deadline=Date.now()+timeoutMs;
  let handle;
  while (!handle) {
    try { handle=await open(lockPath,'wx',0o600); await handle.writeFile(JSON.stringify({pid:process.pid,at:Date.now()})); await handle.sync(); }
    catch(e) {
      if(e.code!=='EEXIST') throw e;
      try { const stat=await (await import('node:fs/promises')).stat(lockPath); if(Date.now()-stat.mtimeMs>staleMs) { await (await import('node:fs/promises')).unlink(lockPath); continue; } } catch {}
      if(Date.now()>deadline) throw new Error('CONSENT_STORE_LOCK_TIMEOUT');
      await sleep(15+Math.floor(Math.random()*35));
    }
  }
  try { return await fn(); }
  finally { await handle.close(); const {unlink}=await import('node:fs/promises'); await unlink(lockPath).catch(()=>{}); }
}

async function readState(path) {
  try {
    const state=JSON.parse(await readFile(path,'utf8'));
    if(!Array.isArray(state.events)) throw new Error('invalid consent journal');
    let previous='0'.repeat(64);
    for(const event of state.events) {
      const {hash:eventHash,...payload}=event;
      if(payload.previousHash!==previous || hash(canonical(payload))!==eventHash) throw new Error('consent journal hash-chain corrupt');
      previous=eventHash;
    }
    return state;
  } catch(e) { if(e.code==='ENOENT') return {protocol:'EHC-CONSENT-STORE/1.0',events:[]}; throw e; }
}
async function persist(path,state) {
  const tmp=path+'.tmp-'+process.pid+'-'+randomUUID();
  const h=await open(tmp,'wx',0o600);
  try { await h.writeFile(JSON.stringify(state)); await h.sync(); } finally { await h.close(); }
  await rename(tmp,path);
}

/** Durable file-backed authority. Use a single shared filesystem with atomic create/rename semantics. */
export function createConsentAuthority({path,providerId='ehc-consent-authority/1.0',clock=()=>Date.now(),verifyHumanAction}={}) {
  if(typeof path!=='string'||!path) throw new TypeError('durable consent path required');
  if(typeof verifyHumanAction!=='function') throw new TypeError('production HumanActionVerifier required');
  const now=()=>new Date(clock()).toISOString();
  async function append(payload) {
    return withLock(path,async()=>{
      const state=await readState(path);
      const event={...payload,previousHash:state.events.at(-1)?.hash||'0'.repeat(64)};
      event.hash=hash(canonical(event));
      state.events.push(event);
      await persist(path,state);
      return event;
    });
  }
  async function get(subjectId,recipientId,purpose,resource,scopes) {
    if(![subjectId,recipientId,purpose,resource].every(x=>typeof x==='string'&&x) || !Array.isArray(scopes)||!scopes.length)
      throw new TypeError('exact consent query required');
    const state=await readState(path), latest=new Map();
    for(const e of state.events) if(e.type==='consent_record') {
      const old=latest.get(e.record.consentId);
      if(!old||e.record.version>old.version) latest.set(e.record.consentId,e.record);
    }
    return [...latest.values()].filter(r=>r.subjectId===subjectId&&r.recipientId===recipientId&&r.purpose===purpose&&r.resource===resource&&
      scopes.every(s=>r.scopes.includes(s))&&r.decision==='granted'&&(!r.expiresAt||Date.parse(r.expiresAt)>clock()));
  }
  async function grant(input) {
    if(input.planDigest!==undefined&&!/^sha256:[0-9a-f]{64}$/.test(input.planDigest)) throw new TypeError('valid planDigest required');
    if(typeof input.resource!=='string'||!input.resource) throw new TypeError('exact consent resource required');
    if(input.planDigest!==undefined&&input.resource!=='ehc-plan:'+input.planDigest) throw new Error('CONSENT_RESOURCE_PLAN_BINDING_MISMATCH');
    const proof=await verifyHumanAction(input.humanActionProof,{actorId:input.subjectId,deviceId:input.subjectDeviceId,recipientId:input.recipientId,purpose:input.purpose,action:'grant_own_consent',planDigest:input.planDigest,scopes:input.scopes});
    if(!proof||proof.status!=='VALID') throw new Error('EHC_ACTION_INVALID');
    if(input.subjectDeviceId&&proof.deviceId!==input.subjectDeviceId) throw new Error('EHC_ACTION_DEVICE_MISMATCH');
    return withLock(path,async()=>{
      const state=await readState(path), records=new Map();
      for(const e of state.events) if(e.type==='consent_record') records.set(e.record.consentId,e.record);
      const id=input.consentId||randomUUID(), old=records.get(id);
      if(old && (old.subjectId!==input.subjectId||old.recipientId!==input.recipientId||old.purpose!==input.purpose||old.resource!==input.resource))
        throw new Error('CONSENT_ID_BINDING_CONFLICT');
      const record={protocol:'EHC-CONSENT/1.0',consentId:id,version:(old?.version||0)+1,subjectId:input.subjectId,
        ...(input.subjectDeviceId?{subjectDeviceId:input.subjectDeviceId}:{}),recipientId:input.recipientId,purpose:input.purpose,resource:input.resource,
        scopes:[...new Set(input.scopes)].sort(),decision:'granted',grantedAt:now(),expiresAt:input.expiresAt||null,revokedAt:null,
        policyVersion:input.policyVersion||'1',humanActionProofRef:proof.proofRef||null,provider:providerId,auditEventRef:'pending'};
      record.auditEventRef='consent-event:'+randomUUID();
      const event={type:'consent_record',record,previousHash:state.events.at(-1)?.hash||'0'.repeat(64)};
      event.hash=hash(canonical(event));
      state.events.push(event); await persist(path,state); return record;
    });
  }
  async function authorizeAndRunMany(queries, sideEffect) {
    if(!Array.isArray(queries)||!queries.length) throw new TypeError('at least one exact consent query required');
    if(typeof sideEffect!=='function') throw new TypeError('sideEffect callback required');
    return withLock(path,async()=>{
      const state=await readState(path), latest=new Map();
      for(const event of state.events) if(event.type==='consent_record') {
        const old=latest.get(event.record.consentId);
        if(!old||event.record.version>old.version) latest.set(event.record.consentId,event.record);
      }
      const evidence=[];
      for(const query of queries) {
        if(![query.subjectId,query.recipientId,query.purpose,query.resource].every(x=>typeof x==='string'&&x)||
           !Array.isArray(query.scopes)||!query.scopes.length) throw new TypeError('exact consent query required');
        const active=[...latest.values()].filter(r=>r.subjectId===query.subjectId&&r.recipientId===query.recipientId&&
          r.purpose===query.purpose&&r.resource===query.resource&&query.scopes.every(s=>r.scopes.includes(s))&&
          r.decision==='granted'&&(!r.expiresAt||Date.parse(r.expiresAt)>clock()));
        if(!active.length) throw new Error('EHC_CONSENT_REQUIRED');
        evidence.push(...active.map(x=>({consentId:x.consentId,version:x.version,subjectId:x.subjectId,recipientId:x.recipientId,purpose:x.purpose,resource:x.resource,scopes:[...x.scopes]})));
      }
      // One lock covers every party/scope and the protected side effect.
      return sideEffect(Object.freeze({records:Object.freeze(evidence),consentIds:Object.freeze(evidence.map(x=>x.consentId)),versions:Object.freeze(evidence.map(x=>x.version))}));
    });
  }
  async function authorizeAndRun(query, sideEffect) {
    return authorizeAndRunMany([query],sideEffect);
  }
  async function revoke(consentId,expectedVersion,humanActionProof) {
    // Resolve the current subject/recipient binding before checking the human proof.
    // The version is checked again under the write lock to close the TOCTOU window.
    const initial=await readState(path), initialLatest=new Map();
    for(const event of initial.events) if(event.type==='consent_record') {
      const old=initialLatest.get(event.record.consentId);
      if(!old||event.record.version>old.version) initialLatest.set(event.record.consentId,event.record);
    }
    const initialRecord=initialLatest.get(consentId);
    if(!initialRecord) throw new Error('CONSENT_NOT_FOUND');
    if(initialRecord.version!==expectedVersion) throw new Error('CONSENT_VERSION_CONFLICT');
    const proof=await verifyHumanAction(humanActionProof,{
      actorId:initialRecord.subjectId,recipientId:initialRecord.recipientId,
      purpose:'consent-revoke',action:'revoke_own_consent',consentId
    });
    if(!proof||proof.status!=='VALID') throw new Error('EHC_ACTION_INVALID');
    return withLock(path,async()=>{
      const state=await readState(path), records=new Map();
      for(const e of state.events) if(e.type==='consent_record') records.set(e.record.consentId,e.record);
      const old=records.get(consentId);
      if(!old) throw new Error('CONSENT_NOT_FOUND');
      if(old.version!==expectedVersion) throw new Error('CONSENT_VERSION_CONFLICT');
      if(old.subjectId!==initialRecord.subjectId||old.recipientId!==initialRecord.recipientId)
        throw new Error('CONSENT_SUBJECT_BINDING_CHANGED');
      if(old.decision==='revoked') return old;
      const record={...old,version:old.version+1,decision:'revoked',revokedAt:now(),humanActionProofRef:proof.proofRef||null,auditEventRef:'pending'};
      record.auditEventRef='consent-event:'+randomUUID();
      const event={type:'consent_record',record,previousHash:state.events.at(-1)?.hash||'0'.repeat(64)};
      event.hash=hash(canonical(event));
      state.events.push(event); await persist(path,state); return record;
    });
  }
  return Object.freeze({get,grant,revoke,authorizeAndRun,authorizeAndRunMany,verifyJournal:()=>readState(path)});
}
