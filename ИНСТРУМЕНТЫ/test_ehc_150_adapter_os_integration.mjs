import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AdapterRegistry} from '../БИБЛИОТЕКИ/adapter-os/src/core.mjs';
import {createCommunicationBridge} from '../БИБЛИОТЕКИ/adapter-os/src/communication-bridge.mjs';
import {createConsentAuthority} from '../БИБЛИОТЕКИ/ehc/providers/consent-authority.mjs';

const now='2026-12-12T12:00:00.000Z';
const common={senderId:'alice',recipientId:'bob',counterpartyId:'bob',purpose:'communication',now};
const manifestDigest='sha256:'+'a'.repeat(64);
function makeRegistry(){
 const registry=new AdapterRegistry();
 registry.register({id:'output.tts',kind:'output',status:()=>({state:'READY',privacy:'local'})});
 return registry;
}
function makeBridge({consentAuthority,trustStatus='verified'}={}){
 const registry=makeRegistry();
 const trustProvider={async verify(input){return {status:trustStatus,trusted:trustStatus==='verified',manifestDigest:input.manifestDigest,adapterId:input.adapterId};}};
 const bridge=createCommunicationBridge({
  registry,adapterTrustProvider:trustProvider,
  resolveAdapterTrustEvidence:async(adapter,id)=>({manifestBytes:Buffer.from(id),manifestDigest,signature:{},certificateChain:[],revocationSnapshot:{},adapterVersion:'1.0.0',publisherId:'publisher:test'}),
  resolveAdapterPolicy:(adapter,id)=>({manifestDigest,languages:['ru'],loses:[],consent:[{party:'counterparty',scope:'speech-processing'}]}),
  consentAuthority
 });
 return {bridge,registry};
}
const planInput={...common,source:'text',target:'speech'};
const executor=async()=>({status:'executed',adapterId:'output.tts'});

test('EHC-150 refreshes cryptographic trust before planning and fails closed on invalid evidence',async()=>{
 const good=makeBridge(); await good.bridge.refreshTrust();
 const route=good.bridge.plan(planInput).routes[0];
 assert.equal(route.status,'needs_consent');
 assert.equal(route.adapterRequirements[0].manifestDigest,manifestDigest);
 const bad=makeBridge({trustStatus:'invalid'}); await bad.bridge.refreshTrust();
 const blocked=bad.bridge.plan(planInput).routes[0];
 assert.equal(blocked.status,'unavailable');
 assert.ok(blocked.reasons.some(x=>x.includes('не доверен')));
});

test('EHC-150 obtains durable counterparty consent and guards Adapter OS execution',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ehc-150-consent-'));
 try{
  const authority=createConsentAuthority({path:join(dir,'journal.json'),clock:()=>Date.parse(now),verifyHumanAction:async()=>({status:'VALID',proofRef:'proof:test'})});
  await authority.grant({subjectId:'bob',recipientId:'alice',purpose:'communication',resource:'message:m150',scopes:['speech-processing'],humanActionProof:{signed:true},expiresAt:'2026-12-13T00:00:00.000Z'});
  const {bridge}=makeBridge({consentAuthority:authority}); await bridge.refreshTrust();
  const route=bridge.plan(planInput).routes[0];
  const result=await bridge.execute(route,{...common,consentResource:'message:m150'},executor);
  assert.equal(result.status,'executed');
  assert.equal(result.result.adapterId,'output.tts');
  await authority.revoke((await authority.get('bob','alice','communication','message:m150',['speech-processing']))[0].consentId,1,{signed:true});
  const afterRevoke=await bridge.execute(route,{...common,consentResource:'message:m150'},executor);
  assert.equal(afterRevoke.status,'blocked');
  assert.match(afterRevoke.reason,/EHC_CONSENT_REQUIRED/);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('EHC-120 multi-consent guard holds revocation until protected Adapter OS side effect completes',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ehc-150-atomic-'));
 try{
  const authority=createConsentAuthority({path:join(dir,'journal.json'),clock:()=>Date.parse(now),verifyHumanAction:async()=>({status:'VALID',proofRef:'proof:test'})});
  const record=await authority.grant({subjectId:'bob',recipientId:'alice',purpose:'communication',resource:'message:m150-atomic',scopes:['speech-processing'],humanActionProof:{signed:true},expiresAt:'2026-12-13T00:00:00.000Z'});
  const {bridge}=makeBridge({consentAuthority:authority}); await bridge.refreshTrust();
  const route=bridge.plan(planInput).routes[0];
  let release; const wait=new Promise(resolve=>{release=resolve;});
  let entered; const inExecutor=new Promise(resolve=>{entered=resolve;});
  const execution=bridge.execute(route,{...common,consentResource:'message:m150-atomic'},async()=>{entered();await wait;return {status:'executed'};});
  await inExecutor;
  let revokeFinished=false;
  const revocation=authority.revoke(record.consentId,1,{signed:true}).then(x=>{revokeFinished=true;return x;});
  await new Promise(resolve=>setTimeout(resolve,40));
  assert.equal(revokeFinished,false,'revocation must wait while side effect holds the consent transaction lock');
  release();
  assert.equal((await execution).status,'executed');
  assert.equal((await revocation).decision,'revoked');
 }finally{await rm(dir,{recursive:true,force:true});}
});
