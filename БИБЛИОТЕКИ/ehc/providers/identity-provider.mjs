import {createHash,createPublicKey,verify as verifySignature} from 'node:crypto';
import {mkdir,open,readFile} from 'node:fs/promises';
import {join} from 'node:path';

const canonical = value => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
};
const sha256 = value => createHash('sha256').update(value).digest('hex');
const decode64 = value => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('invalid base64');
  return Buffer.from(value,'base64');
};
const result = (status,reason,extra={}) => ({status,reason,...extra});

/**
 * EHC identity/action verifier.
 *
 * resolveCredential(actorId, deviceId, keyId) MUST query the canonical identity
 * authority and return {actorId, deviceId, keyId, publicKeyPem, status:'active'}.
 * This module deliberately does not create identities or trust self-asserted keys.
 */
export function createIdentityProvider({
  resolveCredential,
  replayDirectory,
  providerId='ehc-human-action-verifier/1.0',
  clock=()=>Date.now(),
  maxProofLifetimeMs=5*60*1000,
  allowedClockSkewMs=30*1000
}={}) {
  if(typeof resolveCredential!=='function') throw new TypeError('canonical resolveCredential is required');
  if(typeof replayDirectory!=='string'||!replayDirectory) throw new TypeError('durable replayDirectory is required');
  if(!Number.isSafeInteger(maxProofLifetimeMs)||maxProofLifetimeMs<1000) throw new TypeError('invalid maxProofLifetimeMs');

  async function resolveActor(actorId,deviceId) {
    if(typeof actorId!=='string'||!actorId||typeof deviceId!=='string'||!deviceId)
      return result('UNKNOWN','actor and device identifiers are required');
    const credential=await resolveCredential({actorId,deviceId});
    if(!credential) return result('UNKNOWN','identity credential not found');
    if(credential.status!=='active') return result('INVALID','identity credential is not active');
    if(credential.actorId!==actorId||credential.deviceId!==deviceId)
      return result('INVALID','identity binding mismatch');
    return {status:'VALID',actorId,deviceId,credential};
  }

  async function verifyHumanAction(proof,expected={}) {
    try {
      if(!proof||proof.protocol!=='EHC-HUMAN-ACTION/1.0') return result('INVALID','unsupported proof protocol');
      const required=['proofId','actorId','deviceId','action','planDigest','recipientId','purpose','scopes','nonce','issuedAt','expiresAt','verifier','verificationRef'];
      if(required.some(k=>proof[k]===undefined||proof[k]===null)) return result('INVALID','required proof field missing');
      if(!Array.isArray(proof.scopes)||proof.scopes.length===0||new Set(proof.scopes).size!==proof.scopes.length)
        return result('INVALID','invalid scopes');
      if(!/^sha256:[0-9a-f]{64}$/.test(proof.planDigest)) return result('INVALID','invalid plan digest');
      if(typeof proof.nonce!=='string'||proof.nonce.length<16) return result('INVALID','nonce too short');
      if(proof.verifier!==providerId) return result('INVALID','unexpected verifier identifier');
      if(proof.signature?.algorithm!=='Ed25519'||typeof proof.signature.keyId!=='string')
        return result('INVALID','Ed25519 signature metadata required');

      const issued=Date.parse(proof.issuedAt), expires=Date.parse(proof.expiresAt), now=clock();
      if(!Number.isFinite(issued)||!Number.isFinite(expires)) return result('INVALID','invalid proof timestamps');
      if(issued>now+allowedClockSkewMs) return result('INVALID','proof issued in the future');
      if(expires<=now) return result('EXPIRED','proof expired');
      if(expires<=issued||expires-issued>maxProofLifetimeMs) return result('INVALID','proof lifetime exceeds policy');

      const checks=[
        ['actorId','actorId'],['recipientId','recipientId'],['purpose','purpose'],
        ['planDigest','planDigest'],['action','action']
      ];
      for(const [field,key] of checks) if(expected[key]!==undefined&&proof[field]!==expected[key])
        return result('INVALID','proof '+field+' does not match expected action');
      if(expected.scopes && (!Array.isArray(expected.scopes)||expected.scopes.some(s=>!proof.scopes.includes(s))))
        return result('INVALID','proof scopes do not cover requested scopes');

      const identity=await resolveActor(proof.actorId,proof.deviceId);
      if(identity.status!=='VALID') return identity;
      const credential=identity.credential;
      if(credential.keyId!==proof.signature.keyId) return result('INVALID','signing key is not bound to device identity');
      const publicKey=createPublicKey(credential.publicKeyPem);
      const {signature,...signedPayload}=proof;
      if(!verifySignature(null,Buffer.from(canonical(signedPayload)),publicKey,decode64(signature.value)))
        return result('INVALID','human action signature verification failed');

      // O_EXCL makes nonce consumption atomic across processes sharing this local filesystem.
      await mkdir(replayDirectory,{recursive:true});
      const nonceId=sha256(proof.actorId+'\0'+proof.deviceId+'\0'+proof.nonce);
      const noncePath=join(replayDirectory,nonceId+'.used');
      let handle;
      try {
        handle=await open(noncePath,'wx',0o600);
        await handle.writeFile(JSON.stringify({proofId:proof.proofId,issuedAt:proof.issuedAt,expiresAt:proof.expiresAt,consumedAt:new Date(now).toISOString()}));
        await handle.sync();
      } catch(error) {
        if(error.code==='EEXIST') return result('REPLAYED','proof nonce has already been consumed');
        throw error;
      } finally { await handle?.close(); }

      return result('VALID','signature, identity, action binding and one-time nonce verified',{
        proofRef:'ehc-action:'+proof.proofId,
        actorId:proof.actorId,deviceId:proof.deviceId,planDigest:proof.planDigest,
        recipientId:proof.recipientId,purpose:proof.purpose,scopes:[...proof.scopes],
        verifiedAt:new Date(now).toISOString(),verifier:providerId
      });
    } catch(error) {
      return result('UNKNOWN',error?.message||'identity verification unavailable');
    }
  }

  return Object.freeze({resolveActor,verifyHumanAction,providerId});
}
