import {createHash, createPublicKey, verify as verifySignature} from 'node:crypto';
import {readFile, mkdir, open, rename, unlink, stat} from 'node:fs/promises';
import {dirname} from 'node:path';

const canonical = value => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
};
const sha256 = value => 'sha256:' + createHash('sha256').update(value).digest('hex');
const b64 = value => Buffer.from(value, 'base64');
const fail = (status, reason) => ({status, trusted:false, reason});
const safeTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));

async function withFileLock(path, fn) {
  await mkdir(dirname(path),{recursive:true});
  const lock=path+'.lock', deadline=Date.now()+5000;
  let handle;
  while(!handle) {
    try { handle=await open(lock,'wx',0o600); await handle.writeFile(String(process.pid)); await handle.sync(); }
    catch(e) {
      if(e.code!=='EEXIST') throw e;
      try { if(Date.now()-(await stat(lock)).mtimeMs>30000) await unlink(lock); } catch {}
      if(Date.now()>deadline) throw new Error('REVOCATION_STATE_LOCK_TIMEOUT');
      await new Promise(resolve=>setTimeout(resolve,25));
    }
  }
  try { return await fn(); }
  finally { await handle.close(); await unlink(lock).catch(()=>{}); }
}
async function atomicJson(path, value) {
  await mkdir(dirname(path), {recursive:true});
  const tmp = path + '.tmp-' + process.pid + '-' + Date.now();
  const h = await open(tmp, 'wx', 0o600);
  try { await h.writeFile(JSON.stringify(value)); await h.sync(); } finally { await h.close(); }
  await rename(tmp, path);
}

/**
 * Production trust verifier. Trust anchors are configured out-of-band by the operator.
 * Certificates are canonical JSON objects signed by their issuer; revocation snapshots
 * are signed by a configured revocation authority and monotonically persisted.
 */
export function createAdapterTrustProvider({trustAnchors, revocationPublicKey, revocationStatePath, clock=()=>Date.now()}={}) {
  if (!trustAnchors || typeof trustAnchors !== 'object' || !revocationPublicKey || !revocationStatePath)
    throw new TypeError('trustAnchors, revocationPublicKey and revocationStatePath are mandatory');
  const anchors = new Map(Object.entries(trustAnchors).map(([id,key])=>[id,createPublicKey(key)]));
  const revocationKey = createPublicKey(revocationPublicKey);

  async function acceptRevocationSnapshot(snapshot) {
    if (!snapshot || snapshot.protocol !== 'EHC-REVOCATION/1.0' || !Number.isSafeInteger(snapshot.epoch) || snapshot.epoch < 1 ||
        !Array.isArray(snapshot.revokedKeyIds) || !safeTime(snapshot.issuedAt) || !safeTime(snapshot.expiresAt))
      throw new TypeError('invalid revocation snapshot');
    const {signature, ...payload} = snapshot;
    if (!signature || signature.algorithm !== 'Ed25519' ||
        !verifySignature(null, Buffer.from(canonical(payload)), revocationKey, b64(signature.value)))
      throw new Error('revocation snapshot signature invalid');
    if (Date.parse(snapshot.expiresAt) <= clock() || Date.parse(snapshot.issuedAt) > clock())
      throw new Error('revocation snapshot expired or not yet valid');
    return withFileLock(revocationStatePath,async()=>{
      let previous = {epoch:0, revokedKeyIds:[]};
      try { previous = JSON.parse(await readFile(revocationStatePath,'utf8')); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (snapshot.epoch < previous.epoch) throw new Error('revocation rollback rejected');
      const snapshotDigest=sha256(Buffer.from(canonical(payload)));
      if (snapshot.epoch === previous.epoch && previous.snapshotDigest && previous.snapshotDigest!==snapshotDigest)
        throw new Error('revocation epoch equivocation rejected');
      if (snapshot.epoch === previous.epoch && canonical(snapshot.revokedKeyIds.slice().sort()) !== canonical((previous.revokedKeyIds||[]).slice().sort()))
        throw new Error('revocation epoch equivocation rejected');
      await atomicJson(revocationStatePath,{epoch:snapshot.epoch,revokedKeyIds:[...new Set(snapshot.revokedKeyIds)].sort(),snapshotDigest});
      return {epoch:snapshot.epoch,revokedKeyIds:new Set(snapshot.revokedKeyIds)};
    });
  }

  async function verify({manifestBytes, manifestDigest, signature, certificateChain, revocationSnapshot, adapterId, adapterVersion, publisherId}={}) {
    try {
      if (!Buffer.isBuffer(manifestBytes) && typeof manifestBytes !== 'string') return fail('invalid','manifest bytes required');
      const bytes = Buffer.isBuffer(manifestBytes) ? manifestBytes : Buffer.from(manifestBytes);
      if (sha256(bytes) !== manifestDigest) return fail('invalid','manifest digest mismatch');
      if (!Array.isArray(certificateChain) || certificateChain.length === 0) return fail('unknown','certificate chain missing');
      const revocation = await acceptRevocationSnapshot(revocationSnapshot);
      let issuerKey = null;
      let leaf = null;
      for (let i=certificateChain.length-1;i>=0;i--) {
        const cert = certificateChain[i];
        if (!cert || typeof cert.keyId !== 'string' || typeof cert.publicKey !== 'string' || !safeTime(cert.notBefore) || !safeTime(cert.notAfter))
          return fail('invalid','malformed certificate');
        if (Date.parse(cert.notBefore)>clock() || Date.parse(cert.notAfter)<=clock()) return fail('expired','certificate outside validity');
        if (revocation.revokedKeyIds.has(cert.keyId)) return fail('revoked','certificate key revoked');
        const key = createPublicKey(cert.publicKey);
        const {signature:certSig,...payload}=cert;
        if (i===certificateChain.length-1) {
          issuerKey = anchors.get(cert.issuerKeyId);
          if (!issuerKey) return fail('unknown','untrusted root issuer');
        }
        if (!certSig || certSig.algorithm!=='Ed25519' || !verifySignature(null,Buffer.from(canonical(payload)),issuerKey,b64(certSig.value)))
          return fail('invalid','certificate signature invalid');
        issuerKey=key;
        if (i===0) leaf=cert;
      }
      if (!leaf || leaf.subjectId!==publisherId || leaf.keyId!==signature?.keyId) return fail('invalid','publisher/key binding mismatch');
      if (leaf.adapterIds && !leaf.adapterIds.includes(adapterId)) return fail('invalid','publisher certificate not authorized for adapter');
      if (signature.algorithm!=='Ed25519' || !verifySignature(null,bytes,issuerKey,b64(signature.value)))
        return fail('invalid','adapter manifest signature invalid');
      return {status:'verified',trusted:true,protocol:'EHC-ADAPTER-TRUST/1.0',adapterId,adapterVersion,publisherId,manifestDigest,
        keyId:signature.keyId,revocationEpoch:revocation.epoch,verifiedAt:new Date(clock()).toISOString(),expiresAt:leaf.notAfter};
    } catch (error) {
      return fail('unknown',error?.message || 'trust verification failed closed');
    }
  }
  return Object.freeze({verify,acceptRevocationSnapshot});
}
