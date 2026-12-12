import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createIdentityProvider} from '../БИБЛИОТЕКИ/ehc/providers/identity-provider.mjs';
import {createConsentAuthority} from '../БИБЛИОТЕКИ/ehc/providers/consent-authority.mjs';

const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
const b64=b=>Buffer.from(b).toString('base64');

test('IdentityProvider is wired into durable ConsentAuthority for real signed human grant, execution and subject-only revoke',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ehc-150-identity-consent-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const keys=generateKeyPairSync('ed25519'),publicKeyPem=keys.publicKey.export({type:'spki',format:'pem'});
 const now=Date.parse('2026-12-12T13:00:00.000Z');
 const identity=createIdentityProvider({
  replayDirectory:join(dir,'nonces'),clock:()=>now,
  resolveCredential:async({actorId,deviceId})=>actorId==='person:bob'&&deviceId==='device:bob'
   ?{actorId,deviceId,keyId:'bob-key',publicKeyPem,status:'active'}:null
 });
 let serial=0;
 const proof=(purpose,action,recipientId='person:alice')=>{
  const payload={protocol:'EHC-HUMAN-ACTION/1.0',proofId:'proof:'+purpose+':'+(++serial),actorId:'person:bob',deviceId:'device:bob',
   action,planDigest:'sha256:'+'a'.repeat(64),recipientId,purpose,scopes:['speech'],nonce:'unique-human-nonce-'+serial+'-123456',
   issuedAt:'2026-12-12T12:59:00.000Z',expiresAt:'2026-12-12T13:04:00.000Z',
   verifier:'ehc-human-action-verifier/1.0',verificationRef:'identity-key:bob-key'};
  return {...payload,signature:{algorithm:'Ed25519',keyId:'bob-key',value:b64(sign(null,Buffer.from(canonical(payload)),keys.privateKey))}};
 };
 const consent=createConsentAuthority({path:join(dir,'consent','journal.json'),clock:()=>now,verifyHumanAction:identity.verifyHumanAction});
 const granted=await consent.grant({subjectId:'person:bob',subjectDeviceId:'device:bob',recipientId:'person:alice',
  purpose:'speech-output',resource:'message:ehc-150-1',scopes:['speech'],humanActionProof:proof('speech-output','grant_own_consent')});
 assert.equal(granted.humanActionProofRef,'ehc-action:proof:speech-output:1');
 let executions=0;
 const result=await consent.authorizeAndRun({subjectId:'person:bob',recipientId:'person:alice',purpose:'speech-output',resource:'message:ehc-150-1',scopes:['speech']},async evidence=>{
  executions++;assert.deepEqual(evidence.records.map(x=>x.subjectId),['person:bob']);return {executed:true};
 });
 assert.equal(result.executed,true);assert.equal(executions,1);
 await assert.rejects(()=>consent.revoke(granted.consentId,1,proof('consent-revoke','revoke_own_consent','person:mallory')),/EHC_ACTION_INVALID/);
 const revoked=await consent.revoke(granted.consentId,1,proof('consent-revoke','revoke_own_consent'));
 assert.equal(revoked.decision,'revoked');assert.equal(revoked.version,2);
 assert.equal((await consent.get('person:bob','person:alice','speech-output','message:ehc-150-1',['speech'])).length,0);
});
