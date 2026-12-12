import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createIdentityProvider} from '../БИБЛИОТЕКИ/ehc/providers/identity-provider.mjs';
import {createConsentAuthority} from '../БИБЛИОТЕКИ/ehc/providers/consent-authority.mjs';
import {initializeEhcReleaseAuthority,issueAdapterRelease} from '../tools/ehc-adapter-release.mjs';
import {createEhcProductionSecurityRuntime} from '../БИБЛИОТЕКИ/ehc/providers/production-runtime.mjs';
import {createSignedHttpIdentityCredentialResolver} from '../БИБЛИОТЕКИ/ehc/providers/signed-http-identity-resolver.mjs';
import {createSignedHttpHumanActionChallengeVerifier} from '../БИБЛИОТЕКИ/ehc/providers/signed-http-human-action-challenge-verifier.mjs';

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
 const proof=(purpose,action,recipientId='person:alice',consentId)=>{
  const payload={protocol:'EHC-HUMAN-ACTION/1.0',proofId:'proof:'+purpose+':'+(++serial),actorId:'person:bob',deviceId:'device:bob',
   action,planDigest:'sha256:'+'a'.repeat(64),recipientId,purpose,...(consentId?{consentId}:{}),scopes:['speech'],nonce:'unique-human-nonce-'+serial+'-123456',
   issuedAt:'2026-12-12T12:59:00.000Z',expiresAt:'2026-12-12T13:04:00.000Z',
   verifier:'ehc-human-action-verifier/1.0',verificationRef:'device-key:bob-key'};
  return {...payload,signature:{algorithm:'Ed25519',keyId:'bob-key',value:b64(sign(null,Buffer.from(canonical(payload)),keys.privateKey))}};
 };
 const wrongKeyReference=proof('speech-output','grant_own_consent');wrongKeyReference.verificationRef='device-key:attacker';
 const wrongKeyResult=await identity.verifyHumanAction(wrongKeyReference,{actorId:'person:bob',recipientId:'person:alice',purpose:'speech-output',action:'grant_own_consent',scopes:['speech']});
 assert.equal(wrongKeyResult.status,'INVALID');
 const consent=createConsentAuthority({path:join(dir,'consent','journal.json'),clock:()=>now,verifyHumanAction:identity.verifyHumanAction});
 const granted=await consent.grant({subjectId:'person:bob',subjectDeviceId:'device:bob',recipientId:'person:alice',
  purpose:'speech-output',resource:'message:ehc-150-1',scopes:['speech'],humanActionProof:proof('speech-output','grant_own_consent')});
 assert.equal(granted.humanActionProofRef,'ehc-action:proof:speech-output:2');
 let executions=0;
 const result=await consent.authorizeAndRun({subjectId:'person:bob',recipientId:'person:alice',purpose:'speech-output',resource:'message:ehc-150-1',scopes:['speech']},async evidence=>{
  executions++;assert.deepEqual(evidence.records.map(x=>x.subjectId),['person:bob']);return {executed:true};
 });
 assert.equal(result.executed,true);assert.equal(executions,1);
 await assert.rejects(()=>consent.revoke(granted.consentId,1,proof('consent-revoke','revoke_own_consent','person:mallory',granted.consentId)),/EHC_ACTION_INVALID/);
 const revoked=await consent.revoke(granted.consentId,1,proof('consent-revoke','revoke_own_consent','person:alice',granted.consentId));
 assert.equal(revoked.decision,'revoked');assert.equal(revoked.version,2);
 assert.equal((await consent.get('person:bob','person:alice','speech-output','message:ehc-150-1',['speech'])).length,0);
});

test('production composition root loads signed adapter trust and wires IdentityProvider directly into ConsentAuthority',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'ehc-150-runtime-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const authorityDirectory=join(dir,'authority'),storeDirectory=join(dir,'manifest-store');
 const authority=await initializeEhcReleaseAuthority({directory:authorityDirectory});
 const clock=()=>Date.parse('2026-12-12T13:00:00.000Z');
 await issueAdapterRelease({manifest:{adapterId:'output.tts',adapterVersion:'1.0.0',publisherId:'singulyar-adapter-publisher',languages:['en','ru'],loses:[],consent:[]},authorityDirectory,outputDirectory:storeDirectory,clock});
 const keys=generateKeyPairSync('ed25519'),publicKeyPem=keys.publicKey.export({type:'spki',format:'pem'});
 const identityIssuer=generateKeyPairSync('ed25519');
 const deviceCredential={protocol:'EHC-DEVICE-CREDENTIAL/1.0',credentialId:'credential:bob:device-1',actorId:'person:bob',deviceId:'device:bob',keyId:'bob-key',publicKeyPem,status:'active',issuedAt:'2026-12-12T12:00:00.000Z',expiresAt:'2026-12-12T14:00:00.000Z'};
 const credentialEnvelope={credential:deviceCredential,signature:{algorithm:'Ed25519',keyId:'identity-root-test',value:b64(sign(null,Buffer.from(canonical(deviceCredential)),identityIssuer.privateKey))}};
 const identityResolveCredential=createSignedHttpIdentityCredentialResolver({endpoint:'https://identity.test/credentials/resolve',issuerKeyId:'identity-root-test',issuerPublicKeyPem:identityIssuer.publicKey.export({type:'spki',format:'pem'}),clock:()=>Date.parse('2026-12-12T13:00:00.000Z'),fetchImpl:async()=>new Response(JSON.stringify(credentialEnvelope),{status:200,headers:{'content-type':'application/json'}})});
 const runtime=await createEhcProductionSecurityRuntime({
  manifestDirectory:storeDirectory,trustAnchorsPath:authority.trustAnchorsPath,
  revocationPublicKeyPath:authority.revocationPublicKeyPath,revocationStatePath:join(dir,'runtime','revocations.json'),
  identityReplayDirectory:join(dir,'runtime','nonces'),consentJournalPath:join(dir,'runtime','consent.json'),
  clock:()=>Date.parse('2026-12-12T13:00:00.000Z'),
  identityResolveCredential,
  identityVerifyHumanActionChallenge:async proof=>proof.challengeId==='challenge:runtime-1'||proof.challengeId==='challenge:runtime-2'
 });
 const trust=await runtime.adapterTrustProvider.verify({...await runtime.manifestStore.resolveTrustEvidence({id:'output.tts'},'output.tts'),adapterId:'output.tts'});
 assert.equal(trust.status,'verified');
 const payload={protocol:'EHC-HUMAN-ACTION/1.0',challengeId:'challenge:runtime-1',proofId:'runtime-proof-1',actorId:'person:bob',deviceId:'device:bob',
  action:'grant_own_consent',planDigest:'sha256:'+'b'.repeat(64),recipientId:'person:alice',purpose:'speech-output',
  scopes:['speech'],nonce:'runtime-human-nonce-123456789',issuedAt:'2026-12-12T12:59:00.000Z',
  expiresAt:'2026-12-12T13:04:00.000Z',verifier:'ehc-human-action-verifier/1.0',verificationRef:'device-key:bob-key'};
 const humanActionProof={...payload,signature:{algorithm:'Ed25519',keyId:'bob-key',value:b64(sign(null,Buffer.from(canonical(payload)),keys.privateKey))}};
 const proofCheck=await runtime.identityProvider.verifyHumanAction(humanActionProof,{actorId:'person:bob',recipientId:'person:alice',purpose:'speech-output',action:'grant_own_consent',scopes:['speech']});
 assert.equal(proofCheck.status,'VALID',JSON.stringify(proofCheck));
 const grantPayload={...payload,challengeId:'challenge:runtime-2',proofId:'runtime-proof-2',nonce:'runtime-human-nonce-second-123456'};
 const grantProof={...grantPayload,signature:{algorithm:'Ed25519',keyId:'bob-key',value:b64(sign(null,Buffer.from(canonical(grantPayload)),keys.privateKey))}};
 const granted=await runtime.consentAuthority.grant({subjectId:'person:bob',subjectDeviceId:'device:bob',recipientId:'person:alice',
  purpose:'speech-output',resource:'message:runtime',scopes:['speech'],humanActionProof:grantProof});
 assert.equal(granted.decision,'granted');
});

test('production challenge verifier consumes and checks exact server-issued action context',async()=>{
 const proof={challengeId:'ehc-challenge:production-test',actorId:'person:bob',deviceId:'device:bob',action:'grant_own_consent',
  planDigest:'sha256:'+'f'.repeat(64),recipientId:'person:alice',purpose:'speech-output',scopes:['speech'],
  nonce:'server-issued-nonce-production-123',expiresAt:'2026-12-12T13:04:00.000Z'};
 let calls=0;
 const verifier=createSignedHttpHumanActionChallengeVerifier({endpoint:'https://identity.test/v1/human-action/challenges/consume',
  clock:()=>Date.parse('2026-12-12T13:00:00.000Z'),fetchImpl:async(_url,options)=>{
   calls++;assert.equal(options.redirect,'error');assert.deepEqual(JSON.parse(options.body),{challengeId:proof.challengeId});
   return new Response(JSON.stringify({protocol:'EHC-HUMAN-ACTION-CHALLENGE/1.0',...proof,issuedAt:'2026-12-12T12:59:00.000Z'}),{status:200});
  }});
 assert.equal(await verifier(proof),true);assert.equal(calls,1);
 assert.equal(await verifier({...proof,nonce:'invented-nonce-production-12345'}),false);assert.equal(calls,2);
});
