import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createConsentAuthority} from '../../providers/consent-authority.mjs';
import {createEhcBrowserExecutionGateway,digestEhcBrowserTtsPlan} from './execution-gateway.mjs';

const here=dirname(fileURLToPath(import.meta.url));
const plan=()=>({protocol:'EHC-BROWSER-TTS-PLAN/1.0',requestId:'request:one',actorId:'person:alice',deviceId:'device:alice',
 recipientId:'person:bob',purpose:'speech-output',text:'Привет',language:'ru-RU',voiceURI:null,scopes:['speech'],rate:1,pitch:1,volume:1});
async function fixture(t){
 const dir=await mkdtemp(join(tmpdir(),'ehc-browser-gateway-')),journalPath=join(dir,'execution.json'),consentPath=join(dir,'consent.json');
 const used=new Set();
 const identityProvider={async verifyHumanAction(proof,expected){
  if(!proof||proof.nonce==='revoked'||used.has(proof.proofId)||proof.actorId!==expected.actorId||proof.deviceId!==expected.deviceId||
   proof.recipientId!==expected.recipientId||proof.purpose!==expected.purpose||proof.action!==expected.action||
   proof.planDigest!==expected.planDigest||expected.scopes.some(s=>!proof.scopes.includes(s)))return {status:'INVALID'};
  used.add(proof.proofId);return {status:'VALID',proofRef:'ehc-action:'+proof.proofId,deviceId:proof.deviceId};
 }};
 const consentAuthority=createConsentAuthority({path:consentPath,verifyHumanAction:identityProvider.verifyHumanAction});
 const gateway=createEhcBrowserExecutionGateway({identityProvider,consentAuthority,journalPath,allowedOrigins:['https://acceptance.example.test']});
 const server=createServer((req,res)=>gateway.handle(req,res));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true});});
 const endpoint='http://127.0.0.1:'+server.address().port;
 return {endpoint,journalPath,consentPath,identityProvider,consentAuthority};
}
function proofFor(p,digest,proofId='proof:one'){return {protocol:'EHC-HUMAN-ACTION/1.0',proofId,challengeId:'challenge:one',
 actorId:p.actorId,deviceId:p.deviceId,action:'grant_own_consent',planDigest:digest,recipientId:p.recipientId,
 purpose:p.purpose,scopes:['speech'],nonce:'nonce-with-sufficient-length',issuedAt:new Date().toISOString(),
 expiresAt:new Date(Date.now()+120000).toISOString(),verifier:'ehc-human-action-verifier/1.0',verificationRef:'device-key:alice'};}
async function post(endpoint,path,body){return fetch(endpoint+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});}

test('gateway verifies plan-bound human proof, durably grants consent, and issues one-use browser TTS permit',async t=>{
 const f=await fixture(t),p=plan(),d= digestEhcBrowserTtsPlan(p),proof=proofFor(p,d);
 const response=await post(f.endpoint,'/v1/ehc/execute',{plan:p,proof});
 assert.equal(response.status,200);const result=await response.json();
 assert.equal(result.status,'AUTHORIZED');assert.equal(result.protocol,'EHC-BROWSER-TTS-AUTHORIZATION/1.0');
 assert.equal(result.consent.decision,'granted');assert.equal(result.assurance.humanPresence,'NOT_ATTESTED');
 const proofReplay=await post(f.endpoint,'/v1/ehc/execute',{plan:p,proof});assert.equal(proofReplay.status,403);
 assert.ok(result.authorization.permit);assert.ok(result.authorization.expiresAt);
 const state=JSON.parse(await readFile(f.consentPath,'utf8'));assert.equal(state.events.length,1);
 assert.equal(state.events[0].record.resource,'ehc-plan:'+d);
 const started=await post(f.endpoint,'/v1/ehc/receipt',{executionId:result.authorization.executionId,permit:result.authorization.permit,event:'started'});
 assert.equal((await started.json()).status,'RECORDED');
 const completed=await post(f.endpoint,'/v1/ehc/receipt',{executionId:result.authorization.executionId,permit:result.authorization.permit,event:'completed'});
 assert.equal((await completed.json()).status,'RECORDED');
 const replay=await post(f.endpoint,'/v1/ehc/receipt',{executionId:result.authorization.executionId,permit:result.authorization.permit,event:'completed'});
 assert.equal((await replay.json()).status,'DUPLICATE');
 const journal=JSON.parse(await readFile(f.journalPath,'utf8'));
 assert.deepEqual(journal.events.map(e=>e.type),['browser_tts_authorized','browser_tts_client_report','browser_tts_client_report']);
 assert.equal(journal.events.at(-1).evidenceClass,'UNTRUSTED_CLIENT_TELEMETRY');
});

test('gateway fails closed on a proof whose digest does not bind the exact speech text',async t=>{
 const f=await fixture(t),p=plan(),proof=proofFor(p,'sha256:'+'0'.repeat(64));
 const response=await post(f.endpoint,'/v1/ehc/execute',{plan:p,proof});
 assert.equal(response.status,403);assert.equal((await response.json()).error,'EHC_HUMAN_ACTION_PLAN_BINDING_MISMATCH');
 await assert.rejects(readFile(f.consentPath,'utf8'),{code:'ENOENT'});
});

test('gateway fails closed when ConsentAuthority rejects the proof',async t=>{
 const f=await fixture(t),p=plan(),d=digestEhcBrowserTtsPlan(p),proof=proofFor(p,d);
 proof.nonce='revoked';
 const response=await post(f.endpoint,'/v1/ehc/execute',{plan:p,proof});
 assert.equal(response.status,403);
 await assert.rejects(readFile(f.journalPath,'utf8'),{code:'ENOENT'});
});

test('consent record is bound to the exact unique speech plan resource',async t=>{
 const f=await fixture(t),p=plan(),d=digestEhcBrowserTtsPlan(p),proof=proofFor(p,d);
 const response=await post(f.endpoint,'/v1/ehc/execute',{plan:p,proof});
 assert.equal(response.status,200);
 const exact=await f.consentAuthority.get(p.actorId,p.recipientId,p.purpose,'ehc-plan:'+d,['speech']);
 const other=await f.consentAuthority.get(p.actorId,p.recipientId,p.purpose,'ehc-plan:sha256:0000000000000000000000000000000000000000000000000000000000000000',['speech']);
 assert.equal(exact.length,1);assert.equal(other.length,0);
});
