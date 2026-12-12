import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createAdapterManifestStore} from '../БИБЛИОТЕКИ/adapter-os/src/manifest-store.mjs';
import {createAdapterTrustProvider} from '../БИБЛИОТЕКИ/ehc/providers/adapter-trust-provider.mjs';
import {initializeEhcReleaseAuthority,issueAdapterRelease} from '../tools/ehc-adapter-release.mjs';

test('offline release → installed manifest store → production trust verifier accepts a real Ed25519 chain',async t=>{
 const root=await mkdtemp(join(tmpdir(),'ehc-release-e2e-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const authorityDirectory=join(root,'authority'),storeDirectory=join(root,'manifest-store');
 const authority=await initializeEhcReleaseAuthority({directory:authorityDirectory});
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
