import {createHash} from 'node:crypto';
import {readFile,realpath} from 'node:fs/promises';
import {join,resolve as pathResolve,sep} from 'node:path';

const digest=bytes=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const safeId=id=>typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id);

async function readJson(path,label){
  let raw;
  try{raw=await readFile(path);}catch(error){if(error.code==='ENOENT')throw new Error('EHC_MANIFEST_'+label+'_MISSING');throw error;}
  try{return {raw,value:JSON.parse(raw.toString('utf8'))};}
  catch{throw new Error('EHC_MANIFEST_'+label+'_INVALID_JSON');}
}

/**
 * Read-only Adapter OS trust-material store.
 *
 * Layout per adapter:
 *   <root>/<adapterId>/manifest.json
 *   <root>/<adapterId>/manifest.signature.json
 *   <root>/<adapterId>/certificate-chain.json
 *   <root>/<adapterId>/revocation-snapshot.json
 *
 * The operator provisions this directory from the signed adapter release process.
 * This module never creates, edits, or blesses trust material.
 */
export function createAdapterManifestStore({directory}={}){
  if(typeof directory!=='string'||!directory)throw new TypeError('Adapter OS manifest store directory required');
  const root=pathResolve(directory);
  let rootReal;
  async function resolve(adapterId){
    if(!safeId(adapterId))throw new TypeError('invalid adapter id');
    rootReal ||= await realpath(root);
    const dir=join(root,adapterId);
    const dirReal=await realpath(dir);
    if(dirReal!==rootReal&&!dirReal.startsWith(rootReal+sep))throw new Error('EHC_MANIFEST_PATH_ESCAPE');
    const [manifest,signature,chain,localRevocation,globalRevocation]=await Promise.all([
      readJson(join(dirReal,'manifest.json'),'BODY'),
      readJson(join(dirReal,'manifest.signature.json'),'SIGNATURE'),
      readJson(join(dirReal,'certificate-chain.json'),'CERTIFICATE_CHAIN'),
      readJson(join(dirReal,'revocation-snapshot.json'),'REVOCATION'),
      readJson(join(rootReal,'revocation-snapshot.json'),'GLOBAL_REVOCATION').catch(error=>{
        if(error.message==='EHC_MANIFEST_GLOBAL_REVOCATION_MISSING')return null;
        throw error;
      })
    ]);
    const revocation=globalRevocation||localRevocation;
    const m=manifest.value,s=signature.value,c=chain.value,r=revocation.value;
    if(!m||m.protocol!=='EHC-ADAPTER-MANIFEST/1.0'||m.adapterId!==adapterId||
       typeof m.adapterVersion!=='string'||typeof m.publisherId!=='string')
      throw new Error('EHC_MANIFEST_IDENTITY_MISMATCH');
    if(!s||!Array.isArray(c)||!r)throw new Error('EHC_MANIFEST_TRUST_MATERIAL_INVALID');
    const manifestDigest=digest(manifest.raw);
    return Object.freeze({
      adapterId,
      manifestBytes:manifest.raw,
      manifestDigest,
      signature:s,
      certificateChain:c,
      revocationSnapshot:r,
      adapterVersion:m.adapterVersion,
      publisherId:m.publisherId,
      manifest:Object.freeze(m)
    });
  }
  async function resolveTrustEvidence(adapter,adapterId){
    if(!adapter||adapter.id!==adapterId)throw new Error('EHC_MANIFEST_RUNTIME_ADAPTER_MISMATCH');
    const record=await resolve(adapterId);
    return {
      manifestBytes:record.manifestBytes,manifestDigest:record.manifestDigest,
      signature:record.signature,certificateChain:record.certificateChain,
      revocationSnapshot:record.revocationSnapshot,adapterVersion:record.adapterVersion,
      publisherId:record.publisherId
    };
  }
  async function resolvePolicy(adapter,adapterId){
    if(!adapter||adapter.id!==adapterId)throw new Error('EHC_MANIFEST_RUNTIME_ADAPTER_MISMATCH');
    const record=await resolve(adapterId),m=record.manifest;
    return {
      manifestDigest:record.manifestDigest,
      languages:Array.isArray(m.languages)?m.languages:[],
      loses:Array.isArray(m.loses)?m.loses:[],
      consent:Array.isArray(m.consent)?m.consent:[],
      ...(Number.isFinite(m.latencyP50Ms)?{latencyP50Ms:m.latencyP50Ms}:{}),
      ...(Number.isFinite(m.latencyP95Ms)?{latencyP95Ms:m.latencyP95Ms}:{}),
      ...(Number.isFinite(m.cost)?{cost:m.cost}:{}),
      ...(Number.isFinite(m.accuracyEstimate)?{accuracyEstimate:m.accuracyEstimate}:{})
    };
  }
  return Object.freeze({resolve,resolveTrustEvidence,resolvePolicy,directory:root});
}
