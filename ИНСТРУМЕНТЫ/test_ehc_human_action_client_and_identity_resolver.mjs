import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,verify} from 'node:crypto';
import {createSignedHttpIdentityCredentialResolver} from '../БИБЛИОТЕКИ/ehc/providers/signed-http-identity-resolver.mjs';
import {createSignedHttpHumanActionChallengeVerifier} from '../БИБЛИОТЕКИ/ehc/providers/signed-http-human-action-challenge-verifier.mjs';
import {createHumanActionProofClient} from '../БИБЛИОТЕКИ/ehc/client/human-action-proof-client.mjs';
import {createWebCryptoEd25519Signer} from '../БИБЛИОТЕКИ/ehc/client/webcrypto-device-signer.mjs';
const createTestSigner=({privateKey,keyId})=>async bytes=>({algorithm:'Ed25519',keyId,value:b64(sign(null,bytes,privateKey))});

const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
const b64=v=>Buffer.from(v).toString('base64');

test('signed HTTP identity resolver accepts only a pinned issuer signature and exact active device binding',async()=>{
 const issuer=generateKeyPairSync('ed25519'),device=generateKeyPairSync('ed25519');
 const publicKeyPem=device.publicKey.export({type:'spki',format:'pem'});
 const credential={protocol:'EHC-DEVICE-CREDENTIAL/1.0',credentialId:'cred:bob:1',actorId:'person:bob',deviceId:'device:bob',keyId:'bob-key',
  publicKeyPem,status:'active',issuedAt:'2026-12-12T12:00:00.000Z',expiresAt:'2026-12-12T14:00:00.000Z'};
 const signature={algorithm:'Ed25519',keyId:'identity-root-1',value:b64(sign(null,Buffer.from(canonical(credential)),issuer.privateKey))};
 const fetchImpl=async(_url,options)=>{
  assert.equal(options.method,'POST');
  assert.deepEqual(JSON.parse(options.body),{actorId:'person:bob',deviceId:'device:bob'});
  return new Response(JSON.stringify({credential,signature}),{status:200,headers:{'content-type':'application/json'}});
 };
 const resolve=createSignedHttpIdentityCredentialResolver({endpoint:'https://identity.example.test/v1/device-credential',issuerKeyId:'identity-root-1',
  issuerPublicKeyPem:issuer.publicKey.export({type:'spki',format:'pem'}),fetchImpl,clock:()=>Date.parse('2026-12-12T13:00:00.000Z')});
 const result=await resolve({actorId:'person:bob',deviceId:'device:bob'});
 assert.equal(result.issuerVerified,true);assert.equal(result.keyId,'bob-key');
});

test('signed HTTP identity resolver rejects a forged credential envelope',async()=>{
 const issuer=generateKeyPairSync('ed25519'),attacker=generateKeyPairSync('ed25519'),device=generateKeyPairSync('ed25519');
 const credential={protocol:'EHC-DEVICE-CREDENTIAL/1.0',credentialId:'cred:bob:1',actorId:'person:bob',deviceId:'device:bob',keyId:'bob-key',
  publicKeyPem:device.publicKey.export({type:'spki',format:'pem'}),status:'active',issuedAt:'2026-12-12T12:00:00.000Z',expiresAt:'2026-12-12T14:00:00.000Z'};
 const signature={algorithm:'Ed25519',keyId:'identity-root-1',value:b64(sign(null,Buffer.from(canonical(credential)),attacker.privateKey))};
 const resolve=createSignedHttpIdentityCredentialResolver({endpoint:'https://identity.example.test/v1/credential',issuerKeyId:'identity-root-1',
  issuerPublicKeyPem:issuer.publicKey.export({type:'spki',format:'pem'}),fetchImpl:async()=>new Response(JSON.stringify({credential,signature}),{status:200}),
  clock:()=>Date.parse('2026-12-12T13:00:00.000Z')});
 await assert.rejects(()=>resolve({actorId:'person:bob',deviceId:'device:bob'}),/EHC_IDENTITY_ISSUER_SIGNATURE_INVALID/);
});

test('client HumanActionProof requires explicit user confirmation and signs exact challenge-bound intent',async()=>{
 const keys=generateKeyPairSync('ed25519'),privateKey=keys.privateKey,publicKey=keys.publicKey;
 const context={action:'grant_own_consent',planDigest:'sha256:'+'c'.repeat(64),recipientId:'person:alice',purpose:'speech-output',scopes:['speech'],consentId:'consent:123'};
 let confirmed=0;
 const client=createHumanActionProofClient({actorId:'person:bob',deviceId:'device:bob',keyId:'bob-key',
  signer:createTestSigner({privateKey,keyId:'bob-key'}),
  requestChallenge:async request=>({protocol:'EHC-HUMAN-ACTION-CHALLENGE/1.0',challengeId:'challenge:1',...request,
   nonce:'server-issued-one-time-nonce-123456',issuedAt:'2026-12-12T12:59:00.000Z',expiresAt:'2026-12-12T13:04:00.000Z'}),
  confirmAction:async presented=>{confirmed++;assert.equal(presented.purpose,'speech-output');return true;},
  clock:()=>Date.parse('2026-12-12T13:00:00.000Z')});
 const proof=await client.createProof(context);
 const {signature,...payload}=proof;
 assert.equal(confirmed,1);assert.equal(proof.consentId,'consent:123');assert.equal(proof.nonce,'server-issued-one-time-nonce-123456');
 assert.equal(verify(null,Buffer.from(canonical(payload)),publicKey,Buffer.from(signature.value,'base64')),true);
});

test('client HumanActionProof emits no proof when the human declines',async()=>{
 const keys=generateKeyPairSync('ed25519');
 const client=createHumanActionProofClient({actorId:'person:bob',deviceId:'device:bob',keyId:'bob-key',
  signer:createTestSigner({privateKey:keys.privateKey,keyId:'bob-key'}),
  requestChallenge:async request=>({protocol:'EHC-HUMAN-ACTION-CHALLENGE/1.0',challengeId:'challenge:2',...request,
   nonce:'server-issued-nonce-for-decline-123',issuedAt:'2026-12-12T12:59:00.000Z',expiresAt:'2026-12-12T13:04:00.000Z'}),
  confirmAction:async()=>false,clock:()=>Date.parse('2026-12-12T13:00:00.000Z')});
 await assert.rejects(()=>client.createProof({action:'grant_own_consent',planDigest:'sha256:'+'d'.repeat(64),recipientId:'person:alice',purpose:'speech-output',scopes:['speech']}),/EHC_HUMAN_ACTION_NOT_CONFIRMED/);
});

test('WebCrypto signer refuses extractable keys and signs with non-extractable Ed25519 CryptoKey',async()=>{
 assert.throws(()=>createWebCryptoEd25519Signer({privateKey:{type:'private',algorithm:{name:'Ed25519'},extractable:true},keyId:'k1',subtle:{sign:async()=>new Uint8Array([1])},encode:x=>Buffer.from(x,'binary').toString('base64')}),/non-extractable/);
 const signer=createWebCryptoEd25519Signer({privateKey:{type:'private',algorithm:{name:'Ed25519'},extractable:false},keyId:'k1',
  subtle:{sign:async(algorithm,key,data)=>{assert.equal(algorithm.name,'Ed25519');assert.equal(key.extractable,false);assert.equal(Buffer.from(data).toString(),'payload');return new Uint8Array([1,2,3]);}},
  encode:x=>Buffer.from(x,'binary').toString('base64')});
 assert.deepEqual(await signer(Buffer.from('payload')),{algorithm:'Ed25519',keyId:'k1',value:'AQID'});
});

test('server challenge verifier consumes and checks exact proof-bound challenge',async()=>{
 const proof={challengeId:'ehc-challenge:1',actorId:'person:bob',deviceId:'device:bob',action:'grant_own_consent',
  planDigest:'sha256:'+'e'.repeat(64),recipientId:'person:alice',purpose:'speech-output',scopes:['speech'],
  nonce:'server-issued-nonce-123456789',expiresAt:'2026-12-12T13:04:00.000Z'};
 let called=0;
 const verifier=createSignedHttpHumanActionChallengeVerifier({endpoint:'https://identity.test/v1/human-action/challenges/consume',
  clock:()=>Date.parse('2026-12-12T13:00:00.000Z'),
  fetchImpl:async(_url,options)=>{called++;assert.equal(options.redirect,'error');assert.deepEqual(JSON.parse(options.body),{challengeId:proof.challengeId});
   return new Response(JSON.stringify({protocol:'EHC-HUMAN-ACTION-CHALLENGE/1.0',...proof,issuedAt:'2026-12-12T12:59:00.000Z'}),{status:200});}});
 assert.equal(await verifier(proof),true);assert.equal(called,1);
 assert.equal(await verifier({...proof,nonce:'attacker-chosen-nonce-123456'}),false);assert.equal(called,2);
});
