import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createAdapterManifestStore} from '../БИБЛИОТЕКИ/adapter-os/src/manifest-store.mjs';
import {AdapterRegistry} from '../БИБЛИОТЕКИ/adapter-os/src/core.mjs';
import {createCommunicationBridge} from '../БИБЛИОТЕКИ/adapter-os/src/communication-bridge.mjs';

const hash=bytes=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
async function fixture(t,adapterId='output.tts'){
 const root=await mkdtemp(join(tmpdir(),'adapter-manifest-store-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const dir=join(root,adapterId);await mkdir(dir,{recursive:true});
 const manifest={protocol:'EHC-ADAPTER-MANIFEST/1.0',adapterId,adapterVersion:'1.2.3',publisherId:'publisher:singulyar',languages:['ru','en'],loses:[],consent:[{party:'counterparty',scope:'speech-processing'}],latencyP50Ms:20,latencyP95Ms:80};
 const bytes=Buffer.from(JSON.stringify(manifest));
 await writeFile(join(dir,'manifest.json'),bytes);
 await writeFile(join(dir,'manifest.signature.json'),JSON.stringify({algorithm:'Ed25519',keyId:'adapter-key',value:'c2ln'}));
 await writeFile(join(dir,'certificate-chain.json'),JSON.stringify([{keyId:'adapter-key'}]));
 await writeFile(join(dir,'revocation-snapshot.json'),JSON.stringify({protocol:'EHC-REVOCATION/1.0',epoch:1}));
 return {root,bytes,manifest};
}

test('Adapter OS manifest store loads exact bytes and derives policy from the signed manifest body',async t=>{
 const f=await fixture(t),store=createAdapterManifestStore({directory:f.root}),adapter={id:'output.tts'};
 const evidence=await store.resolveTrustEvidence(adapter,adapter.id);
 const policy=await store.resolvePolicy(adapter,adapter.id);
 assert.deepEqual(evidence.manifestBytes,f.bytes);
 assert.equal(evidence.manifestDigest,hash(f.bytes));
 assert.equal(evidence.adapterVersion,'1.2.3');
 assert.equal(evidence.publisherId,'publisher:singulyar');
 assert.deepEqual(policy.languages,['ru','en']);
 assert.deepEqual(policy.consent,[{party:'counterparty',scope:'speech-processing'}]);
 assert.equal(policy.manifestDigest,evidence.manifestDigest);
});

test('manifest store refuses runtime adapter identity mismatch and path traversal',async t=>{
 const f=await fixture(t),store=createAdapterManifestStore({directory:f.root});
 await assert.rejects(store.resolveTrustEvidence({id:'input.camera'},'output.tts'),/RUNTIME_ADAPTER_MISMATCH/);
 await assert.rejects(store.resolve('../escape'),/invalid adapter id/);
});

test('manifest digest is computed externally over exact bytes, without a self-referential field',async t=>{
 const f=await fixture(t),dir=join(f.root,'output.tts');
 const changed={...f.manifest,adapterVersion:'1.2.4'};
 const bytes=Buffer.from(JSON.stringify(changed));
 await writeFile(join(dir,'manifest.json'),bytes);
 const store=createAdapterManifestStore({directory:f.root});
 const record=await store.resolve('output.tts');
 assert.equal(record.manifestDigest,hash(bytes));
 assert.notEqual(record.manifestDigest,hash(f.bytes));
 assert.equal(Object.hasOwn(record.manifest,'manifestDigest'),false);
});

test('manifest store fails closed when any trust artifact is absent',async t=>{
 const f=await fixture(t),dir=join(f.root,'output.tts');
 await rm(join(dir,'revocation-snapshot.json'));
 const store=createAdapterManifestStore({directory:f.root});
 await assert.rejects(store.resolve('output.tts'),/REVOCATION_MISSING/);
});

test('Adapter OS bridge awaits manifest policy and only plans digest-bound verified routes',async t=>{
 const f=await fixture(t),store=createAdapterManifestStore({directory:f.root});
 const registry=new AdapterRegistry();
 registry.register({id:'output.tts',kind:'output',status:()=>({state:'READY',privacy:'local'})});
 const provider={async verify(evidence){return {status:'verified',trusted:true,manifestDigest:evidence.manifestDigest,adapterId:evidence.adapterId};}};
 const bridge=createCommunicationBridge({registry,adapterTrustProvider:provider,adapterManifestStore:store});
 const refreshed=await bridge.refreshTrust();
 assert.equal(refreshed.verified,1);
 const result=bridge.plan({senderId:'alice',recipientId:'bob',counterpartyId:'bob',purpose:'communication',now:'2026-12-12T12:00:00.000Z',source:'text',target:'speech'});
 const route=result.routes.find(x=>x.adapterIds.includes('output.tts'));
 assert.ok(route);
 assert.equal(route.status,'needs_consent');
 assert.equal(route.adapterRequirements[0].manifestDigest,hash(f.bytes));
});
