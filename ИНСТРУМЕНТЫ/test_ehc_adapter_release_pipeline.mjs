import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAdapterManifestStore} from '../БИБЛИОТЕКИ/adapter-os/src/manifest-store.mjs';
import {createAdapterTrustProvider} from '../БИБЛИОТЕКИ/ehc/providers/adapter-trust-provider.mjs';
import {initializeEhcReleaseAuthority,issueAdapterRelease,publishRevocationSnapshot} from '../tools/ehc-adapter-release.mjs';
import {AdapterRegistry} from '../БИБЛИОТЕКИ/adapter-os/src/core.mjs';
import {ttsOutput} from '../БИБЛИОТЕКИ/adapter-os/adapters/basic.mjs';
import {createEhcProductionCommunicationBridge} from '../БИБЛИОТЕКИ/ehc/providers/production-runtime.mjs';

test('offline release → installed manifest store → production trust verifier accepts a real Ed25519 chain',async t=>{
 const root=await mkdtemp(join(tmpdir(),'ehc-release-e2e-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const authorityDirectory=join(root,'authority'),storeDirectory=join(root,'manifest-store');
 const authority=await initializeEhcReleaseAuthority({directory:authorityDirectory});
 const revocationAuthority=JSON.parse(await readFile(join(authorityDirectory,'revocation-authority.json'),'utf8'));
 assert.equal(revocationAuthority.protocol,'EHC-REVOCATION-AUTHORITY/1.0');
 const manifest={
  adapterId:'output.braille',adapterVersion:'11.0.0',publisherId:'singulyar-adapter-publisher',
  languages:['en','ru'],loses:[],consent:[],latencyP50Ms:1,latencyP95Ms:2,
  capabilities:{from:'text',to:'braille',implementation:'deterministic-unicode-braille'}
 };
 const issued=await issueAdapterRelease({manifest,authorityDirectory,outputDirectory:storeDirectory});
 assert.equal(issued.adapterId,'output.braille');
 assert.equal(issued.ephemeralSigningKeyDiscarded,true);
 const anchors=JSON.parse(await readFile(authority.trustAnchorsPath,'utf8'));
 const revocationPublicKey=await readFile(authority.revocationPublicKeyPath,'utf8');
 const store=createAdapterManifestStore({directory:storeDirectory});
 const evidence=await store.resolveTrustEvidence({id:'output.braille'},'output.braille');
 const trust=createAdapterTrustProvider({
  trustAnchors:anchors,revocationPublicKey,
  revocationStatePath:join(root,'runtime','revocation-state.json')
 });
 const result=await trust.verify({...evidence,adapterId:'output.braille'});
 assert.equal(result.status,'verified');
 assert.equal(result.trusted,true);
 assert.equal(result.manifestDigest,issued.manifestDigest);
 assert.equal(result.keyId,issued.keyId);
 const policy=await store.resolvePolicy({id:'output.braille'},'output.braille');
 assert.equal(policy.manifestDigest,result.manifestDigest);
 assert.deepEqual(policy.languages,['en','ru']);
 await assert.rejects(()=>issueAdapterRelease({manifest,authorityDirectory,outputDirectory:storeDirectory}),/EHC_RELEASE_IMMUTABLE_TARGET_EXISTS/);
});

test('tampering with installed manifest after release fails cryptographic verification',async t=>{
 const root=await mkdtemp(join(tmpdir(),'ehc-release-tamper-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const authorityDirectory=join(root,'authority'),storeDirectory=join(root,'store');
 const authority=await initializeEhcReleaseAuthority({directory:authorityDirectory});
 await issueAdapterRelease({manifest:{adapterId:'output.braille',adapterVersion:'11.0.0',publisherId:'singulyar-adapter-publisher',languages:['en'],loses:[],consent:[]},authorityDirectory,outputDirectory:storeDirectory});
 const manifestPath=join(storeDirectory,'output.braille','manifest.json');
 const bytes=await readFile(manifestPath);
 await (await import('node:fs/promises')).writeFile(manifestPath,Buffer.concat([bytes,Buffer.from(' ')]));
 const anchors=JSON.parse(await readFile(authority.trustAnchorsPath,'utf8'));
 const trust=createAdapterTrustProvider({trustAnchors:anchors,revocationPublicKey:await readFile(authority.revocationPublicKeyPath,'utf8'),revocationStatePath:join(root,'state.json')});
 const store=createAdapterManifestStore({directory:storeDirectory});
 const evidence=await store.resolveTrustEvidence({id:'output.braille'},'output.braille');
 const result=await trust.verify({...evidence,adapterId:'output.braille'});
 assert.notEqual(result.status,'verified');
 assert.equal(result.trusted,false);
});

test('production bridge verifies the signed release against the actual Adapter OS TTS adapter identity',async t=>{
 const root=await mkdtemp(join(tmpdir(),'ehc-live-adapter-binding-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const authorityDirectory=join(root,'authority'),storeDirectory=join(root,'manifest-store');
 const authority=await initializeEhcReleaseAuthority({directory:authorityDirectory});
 await issueAdapterRelease({manifest:{adapterId:'output.tts',adapterVersion:'adapter-os-basic-1',publisherId:'singulyar-adapter-publisher',languages:[],loses:[],consent:[]},authorityDirectory,outputDirectory:storeDirectory});
 const registry=new AdapterRegistry();registry.register(ttsOutput);
 const runtime=await createEhcProductionCommunicationBridge({
  registry,manifestDirectory:storeDirectory,trustAnchorsPath:authority.trustAnchorsPath,
  revocationPublicKeyPath:authority.revocationPublicKeyPath,revocationStatePath:join(root,'runtime','revocations.json'),
  identityReplayDirectory:join(root,'runtime','nonces'),consentJournalPath:join(root,'runtime','consent.json'),
  identityResolveCredential:async()=>null,
  identityVerifyHumanActionChallenge:async()=>false
 });
 const refreshed=await runtime.communication.refreshTrust();
 assert.equal(refreshed.checked,1);
 assert.equal(refreshed.verified,1);
 const state=runtime.communication.getAdapterState('output.tts');
 assert.equal(state.trustState,'verified');
 // Node CI has no browser SpeechSynthesis API: the real adapter must remain unavailable,
 // not be promoted to READY by its signed manifest.
 assert.equal(state.status,'UNAVAILABLE');
 assert.equal(state.available,false);
});

test('global revocation publisher advances monotonically and store prefers the new signed snapshot',async t=>{
 const root=await mkdtemp(join(tmpdir(),'ehc-global-revocation-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const authorityDirectory=join(root,'authority'),storeDirectory=join(root,'store');
 const authority=await initializeEhcReleaseAuthority({directory:authorityDirectory});
 await issueAdapterRelease({manifest:{adapterId:'output.braille',adapterVersion:'1.0.0',publisherId:'singulyar-adapter-publisher',languages:['en'],loses:[],consent:[]},authorityDirectory,outputDirectory:storeDirectory});
 const published=await publishRevocationSnapshot({authorityDirectory,manifestStoreDirectory:storeDirectory,epoch:2,revokedKeyIds:['revoked-key'],validityDays:10});
 assert.equal(published.epoch,2);
 const store=createAdapterManifestStore({directory:storeDirectory});
 const record=await store.resolve('output.braille');
 assert.equal(record.revocationSnapshot.epoch,2);
 assert.deepEqual(record.revocationSnapshot.revokedKeyIds,['revoked-key']);
 await assert.rejects(()=>publishRevocationSnapshot({authorityDirectory,manifestStoreDirectory:storeDirectory,epoch:2}),/EHC_REVOCATION_EPOCH_MUST_INCREASE/);
 const anchors=JSON.parse(await readFile(authority.trustAnchorsPath,'utf8'));
 const trust=createAdapterTrustProvider({trustAnchors:anchors,revocationPublicKey:await readFile(authority.revocationPublicKeyPath,'utf8'),revocationStatePath:join(root,'state.json')});
 const verified=await trust.verify({...await store.resolveTrustEvidence({id:'output.braille'},'output.braille'),adapterId:'output.braille'});
 assert.equal(verified.status,'verified');
 assert.equal(verified.revocationEpoch,2);
});

test('release authority initialization refuses to overwrite an existing root of trust',async t=>{
 const root=await mkdtemp(join(tmpdir(),'ehc-authority-one-shot-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const directory=join(root,'authority');
 await initializeEhcReleaseAuthority({directory});
 await assert.rejects(()=>initializeEhcReleaseAuthority({directory}),/EHC_RELEASE_AUTHORITY_ALREADY_INITIALIZED/);
});
