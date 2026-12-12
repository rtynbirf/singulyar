import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createIdentityProvider} from '../БИБЛИОТЕКИ/ehc/providers/identity-provider.mjs';

const canonical=value=>{
 if(value===null||typeof value!=='object') return JSON.stringify(value);
 if(Array.isArray(value)) return '['+value.map(canonical).join(',')+']';
 return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
};
const b64=b=>Buffer.from(b).toString('base64');
const now=Date.parse('2026-12-12T12:00:00.000Z');
const digest='sha256:'+'a'.repeat(64);
async function fixture(fn){
 const dir=await mkdtemp(join(tmpdir(),'ehc-130-'));
 try {
  const keys=generateKeyPairSync('ed25519');
  const publicKeyPem=keys.publicKey.export({type:'spki',format:'pem'});
  const provider=createIdentityProvider({
   replayDirectory:join(dir,'nonces'),
   clock:()=>now,
   resolveCredential:async({actorId,deviceId})=>actorId==='actor:1'&&deviceId==='device:1'
    ?{actorId,deviceId,keyId:'key:1',publicKeyPem,status:'active'}:null
  });
  const makeProof=(overrides={})=>{
   const base={protocol:'EHC-HUMAN-ACTION/1.0',proofId:'proof:'+Math.random(),actorId:'actor:1',deviceId:'device:1',
    action:'grant_own_consent',planDigest:digest,recipientId:'actor:2',purpose:'speech-output',scopes:['speech'],
    nonce:Buffer.from(cryptoRandom()).toString('hex'),issuedAt:'2026-12-12T11:59:00.000Z',expiresAt:'2026-12-12T12:02:00.000Z',
    verifier:'ehc-human-action-verifier/1.0',verificationRef:'identity-key:key:1',...overrides};
   const signature={algorithm:'Ed25519',keyId:'key:1',value:b64(sign(null,Buffer.from(canonical(base)),keys.privateKey))};
   return {...base,signature};
  };
  await fn({provider,makeProof,keys,dir});
 } finally {await rm(dir,{recursive:true,force:true})}
}
function cryptoRandom(){return Buffer.from(Array.from({length:24},()=>Math.floor(Math.random()*256)));}

test('EHC-130 validates Ed25519 proof bound to canonical identity and expected plan/action',async()=>fixture(async({provider,makeProof})=>{
 const proof=makeProof();
 const verified=await provider.verifyHumanAction(proof,{actorId:'actor:1',recipientId:'actor:2',purpose:'speech-output',scopes:['speech'],planDigest:digest,action:'grant_own_consent'});
 assert.equal(verified.status,'VALID');
 assert.equal(verified.deviceId,'device:1');
}));
test('EHC-130 rejects proof replay and altered payload',async()=>fixture(async({provider,makeProof})=>{
 const proof=makeProof();
 assert.equal((await provider.verifyHumanAction(proof)).status,'VALID');
 assert.equal((await provider.verifyHumanAction(proof)).status,'REPLAYED');
 const altered=makeProof({purpose:'different-purpose'});
 altered.purpose='speech-output';
 assert.equal((await provider.verifyHumanAction(altered)).status,'INVALID');
}));
test('EHC-130 rejects identity mismatch, expired proof and wrong expected plan',async()=>fixture(async({provider,makeProof})=>{
 const wrongIdentity=makeProof({actorId:'attacker'});
 assert.equal((await provider.verifyHumanAction(wrongIdentity)).status,'UNKNOWN');
 const expired=makeProof({proofId:'expired',nonce:'expired-nonce-0123456789',expiresAt:'2026-12-12T11:59:59.000Z'});
 assert.equal((await provider.verifyHumanAction(expired)).status,'EXPIRED');
 const mismatch=makeProof({proofId:'mismatch',nonce:'mismatch-nonce-0123456789'});
 assert.equal((await provider.verifyHumanAction(mismatch,{planDigest:'sha256:'+'b'.repeat(64)})).status,'INVALID');
}));
test('EHC-130 fails closed when canonical identity authority is unavailable',async()=>{
 const provider=createIdentityProvider({replayDirectory:'/tmp/ehc-130-unused',resolveCredential:async()=>{throw new Error('identity authority offline')}});
 const result=await provider.verifyHumanAction({protocol:'EHC-HUMAN-ACTION/1.0'});
 assert.equal(result.status,'INVALID');
});
