import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,verify} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const here=dirname(fileURLToPath(import.meta.url));
const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';

test('identity authority enrolls, signs, resolves, issues and consumes human action proofs, and revokes devices',async()=>{
 const issuer=generateKeyPairSync('ed25519'),device=generateKeyPairSync('ed25519'),dir=await mkdtemp(join(tmpdir(),'ehc-idp-'));
 const port=18000+Math.floor(Math.random()*20000),token='test-enrollment-token-'+'x'.repeat(32);
 const child=spawn(process.execPath,[join(here,'..','server.mjs')],{env:{...process.env,PORT:String(port),EHC_DATA_DIR:dir,
  EHC_IDENTITY_ISSUER_KEY_ID:'test-root',EHC_IDENTITY_ISSUER_PRIVATE_KEY_PEM:issuer.privateKey.export({type:'pkcs8',format:'pem'}),
  EHC_ENROLLMENT_TOKEN:token,EHC_ALLOWED_ORIGINS:'https://rtynbirf.github.io'},stdio:'ignore'});
 const base='http://127.0.0.1:'+port;
 async function call(path,body,auth=true){return fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:'Bearer '+token}:{})},body:JSON.stringify(body)});}
 try{
  let ready=false;for(let i=0;i<80;i++){try{const r=await fetch(base+'/health');if(r.ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,50));}
  assert.equal(ready,true,'service did not start');
  const preflight=await fetch(base+'/v1/human-action/challenges',{method:'OPTIONS',headers:{origin:'https://rtynbirf.github.io','access-control-request-method':'POST'}});
  assert.equal(preflight.status,204);assert.equal(preflight.headers.get('access-control-allow-origin'),'https://rtynbirf.github.io');
  const publicKeyPem=device.publicKey.export({type:'spki',format:'pem'});
  const denied=await call('/v1/device-credentials/enroll',{actorId:'person:test',deviceId:'device:test',keyId:'device-key',publicKeyPem},false);
  assert.equal(denied.status,401);
  const enrolled=await call('/v1/device-credentials/enroll',{actorId:'person:test',deviceId:'device:test',keyId:'device-key',publicKeyPem});
  assert.equal(enrolled.status,201);const envelope=await enrolled.json();
  assert.equal(envelope.signature.keyId,'test-root');
  assert.equal(verify(null,Buffer.from(canonical(envelope.credential)),issuer.publicKey,Buffer.from(envelope.signature.value,'base64')),true);
  const resolved=await call('/v1/device-credentials/resolve',{actorId:'person:test',deviceId:'device:test'},false);
  assert.equal(resolved.status,200);assert.deepEqual(await resolved.json(),envelope);

  const challengeResponse=await call('/v1/human-action/challenges',{actorId:'person:test',deviceId:'device:test',action:'grant_own_consent',
   planDigest:'sha256:'+'a'.repeat(64),recipientId:'person:other',purpose:'speech-output',scopes:['speech']},false);
  assert.equal(challengeResponse.status,201);const challenge=await challengeResponse.json();
  assert.equal(challenge.protocol,'EHC-HUMAN-ACTION-CHALLENGE/1.0');assert.ok(challenge.nonce.length>=32);
  const consumed=await call('/v1/human-action/challenges/consume',{challengeId:challenge.challengeId},false);
  assert.equal(consumed.status,200);assert.deepEqual(await consumed.json(),challenge);
  const replay=await call('/v1/human-action/challenges/consume',{challengeId:challenge.challengeId},false);
  assert.equal(replay.status,410);

  const challenge2Response=await call('/v1/human-action/challenges',{actorId:'person:test',deviceId:'device:test',action:'grant_own_consent',
   planDigest:'sha256:'+'b'.repeat(64),recipientId:'person:other',purpose:'speech-output',scopes:['speech']},false);
  const challenge2=await challenge2Response.json();
  const proofPayload={protocol:'EHC-HUMAN-ACTION/1.0',proofId:'proof:test:1',challengeId:challenge2.challengeId,
   actorId:challenge2.actorId,deviceId:challenge2.deviceId,action:challenge2.action,planDigest:challenge2.planDigest,
   recipientId:challenge2.recipientId,purpose:challenge2.purpose,scopes:challenge2.scopes,nonce:challenge2.nonce,
   issuedAt:new Date().toISOString(),expiresAt:challenge2.expiresAt,verifier:'ehc-human-action-verifier/1.0',
   verificationRef:'device-key:device-key'};
  const proof={...proofPayload,signature:{algorithm:'Ed25519',keyId:'device-key',
   value:Buffer.from(sign(null,Buffer.from(canonical(proofPayload)),device.privateKey)).toString('base64')}};
  const verified=await call('/v1/human-action/verify',proof,false);
  const receipt=await verified.json();assert.equal(verified.status,200,JSON.stringify(receipt));
  assert.equal(receipt.credential.protocol,'EHC-HUMAN-ACTION-VERIFICATION/1.0');
  assert.equal(receipt.credential.verificationMethod,'device-key-possession');assert.equal(receipt.credential.humanPresence,'NOT_ATTESTED');
  assert.equal(receipt.signature.keyId,'test-root');
  assert.equal(verify(null,Buffer.from(canonical(receipt.credential)),issuer.publicKey,Buffer.from(receipt.signature.value,'base64')),true);
  const replayProof=await call('/v1/human-action/verify',proof,false);
  assert.equal(replayProof.status,410);

  const revoked=await call('/v1/device-credentials/revoke',{actorId:'person:test',deviceId:'device:test'});
  assert.equal(revoked.status,200);assert.equal((await revoked.json()).credential.status,'revoked');
  const resolveRevoked=await call('/v1/device-credentials/resolve',{actorId:'person:test',deviceId:'device:test'},false);
  assert.equal((await resolveRevoked.json()).credential.status,'revoked');
 }finally{child.kill('SIGTERM');await rm(dir,{recursive:true,force:true});}
});
