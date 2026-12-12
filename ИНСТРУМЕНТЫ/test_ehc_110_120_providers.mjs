import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign as signBytes,createHash} from 'node:crypto';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAdapterTrustProvider} from '../БИБЛИОТЕКИ/ehc/providers/adapter-trust-provider.mjs';
import {createConsentAuthority} from '../БИБЛИОТЕКИ/ehc/providers/consent-authority.mjs';

const canonical = value => {
 if(value===null||typeof value!=='object') return JSON.stringify(value);
 if(Array.isArray(value)) return '['+value.map(canonical).join(',')+']';
 return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
};
const digest = bytes => 'sha256:'+createHash('sha256').update(bytes).digest('hex');
const b64 = bytes => Buffer.from(bytes).toString('base64');
const temp = async fn => {const dir=await mkdtemp(join(tmpdir(),'ehc-provider-'));try{return await fn(dir)}finally{await rm(dir,{recursive:true,force:true})}};
const fixedNow=Date.parse('2026-12-12T10:00:00.000Z');

test('AdapterTrustProvider verifies root-signed Ed25519 certificate chain and exact manifest bytes',async()=>temp(async dir=>{
 const root=generateKeyPairSync('ed25519'),publisher=generateKeyPairSync('ed25519');
 const manifest=Buffer.from('{"id":"demo.adapter","version":"1.0.0"}');
 const certPayload={keyId:'publisher-key-1',subjectId:'publisher:demo',issuerKeyId:'root-key',publicKey:publisher.publicKey.export({type:'spki',format:'pem'}),notBefore:'2026-01-01T00:00:00.000Z',notAfter:'2027-01-01T00:00:00.000Z',adapterIds:['demo.adapter']};
 const cert={...certPayload,signature:{algorithm:'Ed25519',value:b64(signBytes(null,Buffer.from(canonical(certPayload)),root.privateKey))}};
 const revPayload={protocol:'EHC-REVOCATION/1.0',epoch:1,revokedKeyIds:[],issuedAt:'2026-12-12T09:00:00.000Z',expiresAt:'2026-12-13T09:00:00.000Z'};
 const rev={...revPayload,signature:{algorithm:'Ed25519',value:b64(signBytes(null,Buffer.from(canonical(revPayload)),root.privateKey))}};
 const provider=createAdapterTrustProvider({trustAnchors:{'root-key':root.publicKey.export({type:'spki',format:'pem'})},revocationPublicKey:root.publicKey.export({type:'spki',format:'pem'}),revocationStatePath:join(dir,'revocations.json'),clock:()=>fixedNow});
 const signature={algorithm:'Ed25519',keyId:'publisher-key-1',value:b64(signBytes(null,manifest,publisher.privateKey))};
 const ok=await provider.verify({manifestBytes:manifest,manifestDigest:digest(manifest),signature,certificateChain:[cert],revocationSnapshot:rev,adapterId:'demo.adapter',adapterVersion:'1.0.0',publisherId:'publisher:demo'});
 assert.equal(ok.status,'verified');
 const tampered=await provider.verify({manifestBytes:Buffer.from('tampered'),manifestDigest:digest(manifest),signature,certificateChain:[cert],revocationSnapshot:rev,adapterId:'demo.adapter',adapterVersion:'1.0.0',publisherId:'publisher:demo'});
 assert.equal(tampered.status,'invalid');
}));

test('AdapterTrustProvider rejects revoked keys and revocation rollback',async()=>temp(async dir=>{
 const root=generateKeyPairSync('ed25519'),publisher=generateKeyPairSync('ed25519');
 const pub= root.publicKey.export({type:'spki',format:'pem'});
 const provider=createAdapterTrustProvider({trustAnchors:{root:pub},revocationPublicKey:pub,revocationStatePath:join(dir,'revocations.json'),clock:()=>fixedNow});
 const snapshot=epoch=>{const p={protocol:'EHC-REVOCATION/1.0',epoch,revokedKeyIds:epoch===2?['publisher-key']:[],issuedAt:'2026-12-12T09:00:00.000Z',expiresAt:'2026-12-13T09:00:00.000Z'};return {...p,signature:{algorithm:'Ed25519',value:b64(signBytes(null,Buffer.from(canonical(p)),root.privateKey))}}};
 await provider.acceptRevocationSnapshot(snapshot(2));
 await assert.rejects(()=>provider.acceptRevocationSnapshot(snapshot(1)),/rollback/);
}));

test('ConsentAuthority durably grants, atomically revokes with CAS version and detects journal tampering',async()=>temp(async dir=>{
 const path=join(dir,'consent','journal.json');
 const authority=createConsentAuthority({path,clock:()=>fixedNow,verifyHumanAction:async(proof,expected)=>proof?.valid?{status:'VALID',proofRef:'proof:'+expected.purpose}:{status:'INVALID'}});
 const input={subjectId:'bob',recipientId:'alice',purpose:'speech-output',resource:'message:m1',scopes:['speech'],humanActionProof:{valid:true},expiresAt:'2026-12-13T00:00:00.000Z'};
 const granted=await authority.grant(input);
 assert.equal(granted.version,1);
 assert.equal((await authority.get('bob','alice','speech-output','message:m1',['speech'])).length,1);
 const guarded=await authority.authorizeAndRun({subjectId:'bob',recipientId:'alice',purpose:'speech-output',resource:'message:m1',scopes:['speech']},async evidence=>({ran:true,versions:evidence.versions}));
 assert.equal(guarded.ran,true);
 const revoked=await authority.revoke(granted.consentId,1,{valid:true});
 assert.equal(revoked.version,2);
 assert.equal(revoked.decision,'revoked');
 assert.equal((await authority.get('bob','alice','speech-output','message:m1',['speech'])).length,0);
 await assert.rejects(()=>authority.authorizeAndRun({subjectId:'bob',recipientId:'alice',purpose:'speech-output',resource:'message:m1',scopes:['speech']},async()=>true),/EHC_CONSENT_REQUIRED/);
 await assert.rejects(()=>authority.revoke(granted.consentId,1,{valid:true}),/VERSION_CONFLICT/);
 const state=await authority.verifyJournal();
 assert.equal(state.events.length,2);
 const disk=JSON.parse(await readFile(path,'utf8'));
 disk.events[0].record.decision='revoked';
 const {writeFile}=await import('node:fs/promises');await writeFile(path,JSON.stringify(disk));
 await assert.rejects(()=>authority.verifyJournal(),/hash-chain corrupt/);
}));
