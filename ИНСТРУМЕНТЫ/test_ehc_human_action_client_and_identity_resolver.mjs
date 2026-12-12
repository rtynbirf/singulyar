import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,verify} from 'node:crypto';
import {createSignedHttpIdentityCredentialResolver} from '../БИБЛИОТЕКИ/ehc/providers/signed-http-identity-resolver.mjs';
import {createHumanActionProofClient,createEd25519TestSigner} from '../БИБЛИОТЕКИ/ehc/client/human-action-proof-client.mjs';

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
  signer:createEd25519TestSigner({privateKey,keyId:'bob-key'}),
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
  signer:createEd25519TestSigner({privateKey:keys.privateKey,keyId:'bob-key'}),
  requestChallenge:async request=>({protocol:'EHC-HUMAN-ACTION-CHALLENGE/1.0',challengeId:'challenge:2',...request,
   nonce:'server-issued-nonce-for-decline-123',issuedAt:'2026-12-12T12:59:00.000Z',expiresAt:'2026-12-12T13:04:00.000Z'}),
  confirmAction:async()=>false,clock:()=>Date.parse('2026-12-12T13:00:00.000Z')});
 await assert.rejects(()=>client.createProof({action:'grant_own_consent',planDigest:'sha256:'+'d'.repeat(64),recipientId:'person:alice',purpose:'speech-output',scopes:['speech']}),/EHC_HUMAN_ACTION_NOT_CONFIRMED/);
});
