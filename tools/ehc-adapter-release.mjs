import {
  createHash, generateKeyPairSync, randomUUID, sign as signBytes
} from 'node:crypto';
import {mkdir,open,readFile,rename,chmod,lstat,rm} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {readdir} from 'node:fs/promises';

const canonical=value=>{
  if(value===null||typeof value!=='object')return JSON.stringify(value);
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
};
const sha256=bytes=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const b64=bytes=>Buffer.from(bytes).toString('base64');
const nowIso=()=>new Date().toISOString();
const safeId=id=>typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id);

async function writeAtomic(path,bytes,mode=0o600){
  await mkdir(dirname(path),{recursive:true});
  const tmp=path+'.tmp-'+process.pid+'-'+Date.now();
  const h=await open(tmp,'wx',mode);
  try{await h.writeFile(bytes);await h.sync();}finally{await h.close();}
  await rename(tmp,path);await chmod(path,mode);
}
async function readPrivateKey(path){
  if(typeof path!=='string'||!path)throw new TypeError('private key path required');
  return await readFile(path,'utf8');
}
function signCanonical(payload,privateKey){
  return {algorithm:'Ed25519',value:b64(signBytes(null,Buffer.from(canonical(payload)),privateKey))};
}

/**
 * Offline EHC adapter release authority.
 * Keep authority private keys outside the repository and outside runtime containers.
 */
export async function initializeEhcReleaseAuthority({directory,rootKeyId='ehc-adapter-root-1',revocationKeyId='ehc-revocation-root-1'}={}){
  if(typeof directory!=='string'||!directory||!safeId(rootKeyId)||!safeId(revocationKeyId))throw new TypeError('directory and safe authority key IDs required');
  await mkdir(directory,{recursive:true,mode:0o700});
  await chmod(directory,0o700);
  for(const name of ['root-private.pem','revocation-private.pem','trust-anchors.json','revocation-public.pem','revocation-authority.json']){
    try{await lstat(join(directory,name));throw new Error('EHC_RELEASE_AUTHORITY_ALREADY_INITIALIZED');}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  const root=generateKeyPairSync('ed25519'),revocation=generateKeyPairSync('ed25519');
  const rootPrivate=root.privateKey.export({type:'pkcs8',format:'pem'});
  const rootPublic=root.publicKey.export({type:'spki',format:'pem'});
  const revocationPrivate=revocation.privateKey.export({type:'pkcs8',format:'pem'});
  const revocationPublic=revocation.publicKey.export({type:'spki',format:'pem'});
  await writeAtomic(join(directory,'root-private.pem'),rootPrivate,0o600);
  await writeAtomic(join(directory,'revocation-private.pem'),revocationPrivate,0o600);
  await writeAtomic(join(directory,'trust-anchors.json'),JSON.stringify({[rootKeyId]:rootPublic},null,2)+'\n',0o644);
  await writeAtomic(join(directory,'revocation-public.pem'),revocationPublic,0o644);
  await writeAtomic(join(directory,'revocation-authority.json'),JSON.stringify({protocol:'EHC-REVOCATION-AUTHORITY/1.0',keyId:revocationKeyId,publicKey:revocationPublic},null,2)+'\n',0o644);
  return {rootKeyId,revocationKeyId,trustAnchorsPath:join(directory,'trust-anchors.json'),revocationPublicKeyPath:join(directory,'revocation-public.pem'),privateKeysDirectory:directory};
}

/** Sign an adapter manifest and create the exact on-disk bundle consumed by AdapterManifestStore. */
export async function issueAdapterRelease({
  manifest,authorityDirectory,outputDirectory,rootKeyId='ehc-adapter-root-1',
  revocationEpoch=1,revokedKeyIds=[],validityDays=365,clock=()=>Date.now()
}={}){
  if(!manifest||!safeId(manifest.adapterId)||typeof manifest.adapterVersion!=='string'||typeof manifest.publisherId!=='string')
    throw new TypeError('manifest requires safe adapterId, adapterVersion and publisherId');
  if(typeof authorityDirectory!=='string'||typeof outputDirectory!=='string')throw new TypeError('authorityDirectory and outputDirectory required');
  if(!Number.isSafeInteger(revocationEpoch)||revocationEpoch<1||!Number.isSafeInteger(validityDays)||validityDays<1)
    throw new TypeError('invalid revocation epoch or certificate validity');
  const rootPrivate=await readPrivateKey(join(authorityDirectory,'root-private.pem'));
  const revocationPrivate=await readPrivateKey(join(authorityDirectory,'revocation-private.pem'));
  const leaf=generateKeyPairSync('ed25519');
  const leafPrivate=leaf.privateKey.export({type:'pkcs8',format:'pem'});
  const leafPublic=leaf.publicKey.export({type:'spki',format:'pem'});
  const keyId='adapter-'+manifest.adapterId+'-'+createHash('sha256').update(leafPublic).digest('hex').slice(0,16);
  const issuedAt=new Date(clock()).toISOString();
  const notAfter=new Date(clock()+validityDays*86400000).toISOString();
  const certificatePayload={
    protocol:'EHC-ADAPTER-CERTIFICATE/1.0',keyId,subjectId:manifest.publisherId,
    issuerKeyId:rootKeyId,publicKey:leafPublic,notBefore:issuedAt,notAfter,
    adapterIds:[manifest.adapterId]
  };
  const certificate={...certificatePayload,signature:signCanonical(certificatePayload,rootPrivate)};
  const snapshotPayload={
    protocol:'EHC-REVOCATION/1.0',epoch:revocationEpoch,
    revokedKeyIds:[...new Set(revokedKeyIds)].sort(),issuedAt,
    expiresAt:new Date(clock()+30*86400000).toISOString()
  };
  const revocationSnapshot={...snapshotPayload,signature:signCanonical(snapshotPayload,revocationPrivate)};
  const manifestObject={...manifest,protocol:'EHC-ADAPTER-MANIFEST/1.0'};
  delete manifestObject.manifestDigest;
  const manifestBytes=Buffer.from(JSON.stringify(manifestObject,null,2)+'\n');
  const signature={keyId,algorithm:'Ed25519',value:b64(signBytes(null,manifestBytes,leafPrivate))};
  const target=join(outputDirectory,manifest.adapterId);
  const staging=target+'.staging-'+randomUUID();
  await mkdir(outputDirectory,{recursive:true,mode:0o755});
  try { await lstat(target); throw new Error('EHC_RELEASE_IMMUTABLE_TARGET_EXISTS'); }
  catch(error) { if(error.code!=='ENOENT') throw error; }
  await mkdir(staging,{recursive:false,mode:0o755});
  try {
    await writeAtomic(join(staging,'manifest.json'),manifestBytes,0o644);
    await writeAtomic(join(staging,'manifest.signature.json'),JSON.stringify(signature,null,2)+'\\n',0o644);
    await writeAtomic(join(staging,'certificate-chain.json'),JSON.stringify([certificate],null,2)+'\\n',0o644);
    await writeAtomic(join(staging,'revocation-snapshot.json'),JSON.stringify(revocationSnapshot,null,2)+'\\n',0o644);
    await rename(staging,target);
  } catch(error) { await rm(staging,{recursive:true,force:true}); throw error; }
  // The ephemeral adapter signing private key is deliberately not written to disk.
  return {adapterId:manifest.adapterId,adapterVersion:manifest.adapterVersion,publisherId:manifest.publisherId,
    manifestDigest:sha256(manifestBytes),keyId,certificateExpiresAt:notAfter,revocationEpoch,
    installedDirectory:target,ephemeralSigningKeyDiscarded:true};
}

/** Publish one monotonic signed revocation snapshot for the whole manifest store. */
export async function publishRevocationSnapshot({authorityDirectory,manifestStoreDirectory,epoch,revokedKeyIds=[],validityDays=30,clock=()=>Date.now()}={}){
  if(typeof authorityDirectory!=='string'||typeof manifestStoreDirectory!=='string')throw new TypeError('authorityDirectory and manifestStoreDirectory required');
  if(!Number.isSafeInteger(epoch)||epoch<1||!Number.isSafeInteger(validityDays)||validityDays<1)throw new TypeError('invalid revocation epoch or validity');
  const privateKey=await readPrivateKey(join(authorityDirectory,'revocation-private.pem'));
  let previousEpoch=0;
  const globalPath=join(manifestStoreDirectory,'revocation-snapshot.json');
  try{previousEpoch=JSON.parse(await readFile(globalPath,'utf8')).epoch||0;}catch(error){if(error.code!=='ENOENT')throw error;}
  if(previousEpoch===0){
    const entries=await readdir(manifestStoreDirectory,{withFileTypes:true});
    for(const entry of entries)if(entry.isDirectory()&&safeId(entry.name)){
      try{const item=JSON.parse(await readFile(join(manifestStoreDirectory,entry.name,'revocation-snapshot.json'),'utf8'));previousEpoch=Math.max(previousEpoch,item.epoch||0);}
      catch(error){if(error.code!=='ENOENT')throw error;}
    }
  }
  if(epoch<=previousEpoch)throw new Error('EHC_REVOCATION_EPOCH_MUST_INCREASE');
  const issuedAt=new Date(clock()).toISOString();
  const payload={protocol:'EHC-REVOCATION/1.0',epoch,revokedKeyIds:[...new Set(revokedKeyIds)].sort(),issuedAt,expiresAt:new Date(clock()+validityDays*86400000).toISOString()};
  const snapshot={...payload,signature:signCanonical(payload,privateKey)};
  await writeAtomic(globalPath,JSON.stringify(snapshot,null,2)+'\\n',0o644);
  return {path:globalPath,epoch,revokedKeyCount:snapshot.revokedKeyIds.length,expiresAt:snapshot.expiresAt};
}

if(import.meta.url===`file://${process.argv[1]}`){
  const [command,...args]=process.argv.slice(2);
  if(command==='init'){
    const [directory,rootKeyId,revocationKeyId]=args;
    const result=await initializeEhcReleaseAuthority({directory,rootKeyId,revocationKeyId});
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
  }else if(command==='publish-revocations'){
    const [authorityDirectory,manifestStoreDirectory,epochText,revokedKeys='']=args;
    if(!authorityDirectory||!manifestStoreDirectory||!epochText)throw new Error('usage: publish-revocations <authority-dir> <manifest-store-dir> <epoch> [comma-separated-revoked-key-ids]');
    const result=await publishRevocationSnapshot({authorityDirectory,manifestStoreDirectory,epoch:Number(epochText),revokedKeyIds:revokedKeys?revokedKeys.split(',').filter(Boolean):[]});
    process.stdout.write(JSON.stringify(result,null,2)+'\\n');
  }else if(command==='issue'){
    const [manifestPath,authorityDirectory,outputDirectory,rootKeyId]=args;
    if(!manifestPath||!authorityDirectory||!outputDirectory)throw new Error('usage: issue <manifest.json> <authority-dir> <manifest-store-dir> [root-key-id]');
    const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
    const result=await issueAdapterRelease({manifest,authorityDirectory,outputDirectory,rootKeyId});
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
  }else{
    throw new Error('usage: node tools/ehc-adapter-release.mjs init <authority-dir> [root-key-id] [revocation-key-id] | publish-revocations <authority-dir> <manifest-store-dir> <epoch> [comma-separated-revoked-key-ids] | issue <manifest.json> <authority-dir> <manifest-store-dir> [root-key-id]');
  }
}
