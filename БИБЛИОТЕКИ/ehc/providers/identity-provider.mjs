import {createHash,createPublicKey,verify as verifySignature} from 'node:crypto';
import {mkdir,open} from 'node:fs/promises';
import {join} from 'node:path';
const canonical=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?'['+v.map(canonical).join(',')+']':'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
const sha256=v=>createHash('sha256').update(v).digest('hex');
const out=(status,reason,extra={})=>({status,reason,...extra});
function decode64(v){if(typeof v!=='string'||!/^[A-Za-z0-9+/]+={0,2}$/.test(v))throw Error('invalid base64');return Buffer.from(v,'base64');}
export function createIdentityProvider({resolveCredential,replayDirectory,providerId='ehc-human-action-verifier/1.0',clock=()=>Date.now(),maxProofLifetimeMs=300000,allowedClockSkewMs=30000,requireIssuerVerified=false,verifyChallenge,requireChallengeVerified=false}={}){
 if(typeof resolveCredential!=='function')throw TypeError('canonical resolveCredential is required');
 if(typeof replayDirectory!=='string'||!replayDirectory)throw TypeError('durable replayDirectory is required');
 if(requireChallengeVerified&&typeof verifyChallenge!=='function')throw TypeError('server-issued challenge verifier required');
 if(!Number.isSafeInteger(maxProofLifetimeMs)||maxProofLifetimeMs<1000)throw TypeError('invalid maxProofLifetimeMs');
 async function resolveActor(actorId,deviceId){
  if(typeof actorId!=='string'||!actorId||typeof deviceId!=='string'||!deviceId)return out('UNKNOWN','actor and device identifiers are required');
  const credential=await resolveCredential({actorId,deviceId});
  if(!credential)return out('UNKNOWN','identity credential not found');
  if(credential.status!=='active')return out('INVALID','identity credential is not active');
  if(credential.actorId!==actorId||credential.deviceId!==deviceId)return out('INVALID','identity binding mismatch');
  if(requireIssuerVerified&&credential.issuerVerified!==true)return out('INVALID','identity credential was not verified against the pinned issuer');
  return {status:'VALID',actorId,deviceId,credential};
 }
 async function verifyHumanAction(proof,expected={}){
  try{
   if(!proof||proof.protocol!=='EHC-HUMAN-ACTION/1.0')return out('INVALID','unsupported proof protocol');
   const required=['proofId','actorId','deviceId','action','planDigest','recipientId','purpose','scopes','nonce','issuedAt','expiresAt','verifier','verificationRef'];
   if(required.some(k=>proof[k]===undefined||proof[k]===null))return out('INVALID','required proof field missing');
   if(!Array.isArray(proof.scopes)||!proof.scopes.length||new Set(proof.scopes).size!==proof.scopes.length)return out('INVALID','invalid scopes');
   if(!/^sha256:[0-9a-f]{64}$/.test(proof.planDigest))return out('INVALID','invalid plan digest');
   if(typeof proof.nonce!=='string'||proof.nonce.length<16)return out('INVALID','nonce too short');
   if(proof.verifier!==providerId)return out('INVALID','unexpected verifier identifier');
   if(proof.signature?.algorithm!=='Ed25519'||typeof proof.signature.keyId!=='string')return out('INVALID','Ed25519 signature metadata required');
   const issued=Date.parse(proof.issuedAt),expires=Date.parse(proof.expiresAt),now=clock();
   if(!Number.isFinite(issued)||!Number.isFinite(expires))return out('INVALID','invalid proof timestamps');
   if(issued>now+allowedClockSkewMs)return out('INVALID','proof issued in the future');
   if(expires<=now)return out('EXPIRED','proof expired');
   if(expires<=issued||expires-issued>maxProofLifetimeMs)return out('INVALID','proof lifetime exceeds policy');
   for(const field of ['actorId','deviceId','recipientId','purpose','planDigest','action','consentId'])if(expected[field]!==undefined&&proof[field]!==expected[field])return out('INVALID','proof '+field+' does not match expected action');
   if(expected.scopes&&(!Array.isArray(expected.scopes)||expected.scopes.some(s=>!proof.scopes.includes(s))))return out('INVALID','proof scopes do not cover requested scopes');
   const identity=await resolveActor(proof.actorId,proof.deviceId);
   if(identity.status!=='VALID')return identity;
   const credential=identity.credential;
   if(credential.keyId!==proof.signature.keyId)return out('INVALID','signing key is not bound to device identity');
   if(proof.verificationRef!=='device-key:'+credential.keyId)return out('INVALID','verification reference is not bound to device identity');
   if(createPublicKey(credential.publicKeyPem).asymmetricKeyType!=='ed25519')return out('INVALID','device identity key is not Ed25519');
   const {signature,...payload}=proof;
   if(!verifySignature(null,Buffer.from(canonical(payload)),createPublicKey(credential.publicKeyPem),decode64(signature.value)))return out('INVALID','human action signature verification failed');
   if(requireChallengeVerified){if(typeof proof.challengeId!=='string'||!proof.challengeId)return out('INVALID','server-issued challenge ID required');if(await verifyChallenge(proof)!==true)return out('INVALID','server-issued challenge missing, expired, mismatched or already consumed');}
   await mkdir(replayDirectory,{recursive:true});
   const noncePath=join(replayDirectory,sha256(proof.actorId+'\0'+proof.deviceId+'\0'+proof.nonce)+'.used');
   let handle;
   try{handle=await open(noncePath,'wx',0o600);await handle.writeFile(JSON.stringify({proofId:proof.proofId,expiresAt:proof.expiresAt,consumedAt:new Date(now).toISOString()}));await handle.sync();}
   catch(e){if(e.code==='EEXIST')return out('REPLAYED','proof nonce has already been consumed');throw e;}
   finally{await handle?.close();}
   return out('VALID','signature, identity, action binding and one-time nonce verified',{proofRef:'ehc-action:'+proof.proofId,actorId:proof.actorId,deviceId:proof.deviceId,planDigest:proof.planDigest,recipientId:proof.recipientId,purpose:proof.purpose,scopes:[...proof.scopes],verifiedAt:new Date(now).toISOString(),verifier:providerId});
  }catch(e){return out('UNKNOWN',e?.message||'identity verification unavailable');}
 }
 return Object.freeze({resolveActor,verifyHumanAction,providerId});
}
