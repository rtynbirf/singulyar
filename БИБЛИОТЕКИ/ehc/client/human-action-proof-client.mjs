import {randomUUID,sign as signEd25519} from 'node:crypto';

const canonical=value=>value===null||typeof value!=='object'?JSON.stringify(value):Array.isArray(value)?'['+value.map(canonical).join(',')+']':'{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
const b64=value=>Buffer.from(value).toString('base64');

/**
 * Client-side HumanActionProof builder.
 * The application must supply a trusted, authenticated challenge channel, a real
 * user-presence/confirmation callback, and a device-key signer backed by OS secure
 * hardware/storage. This module deliberately does not generate or persist private keys.
 */
export function createHumanActionProofClient({
 actorId,deviceId,keyId,signer,requestChallenge,confirmAction,
 clock=()=>Date.now(),providerId='ehc-human-action-verifier/1.0'
}={}){
 for(const [name,value] of Object.entries({actorId,deviceId,keyId}))if(typeof value!=='string'||!value)throw new TypeError(name+' required');
 if(typeof signer!=='function'||typeof requestChallenge!=='function'||typeof confirmAction!=='function')throw new TypeError('secure device signer, authenticated challenge provider and human confirmation callback required');
 async function createProof(actionContext){
  const required=['action','planDigest','recipientId','purpose','scopes'];
  if(!actionContext||required.some(k=>actionContext[k]===undefined))throw new TypeError('complete human action context required');
  if(!/^sha256:[0-9a-f]{64}$/.test(actionContext.planDigest)||!Array.isArray(actionContext.scopes)||!actionContext.scopes.length)throw new TypeError('invalid plan digest or scopes');
  const challenge=await requestChallenge({actorId,deviceId,...actionContext});
  if(!challenge||challenge.protocol!=='EHC-HUMAN-ACTION-CHALLENGE/1.0'||challenge.actorId!==actorId||challenge.deviceId!==deviceId)throw new Error('EHC_CHALLENGE_BINDING_INVALID');
  for(const field of required)if(JSON.stringify(challenge[field])!==JSON.stringify(actionContext[field]))throw new Error('EHC_CHALLENGE_CONTEXT_MISMATCH');
  const issued=Date.parse(challenge.issuedAt),expires=Date.parse(challenge.expiresAt),now=clock();
  if(typeof challenge.nonce!=='string'||challenge.nonce.length<16||!Number.isFinite(issued)||!Number.isFinite(expires)||issued>now+30000||expires<=now||expires<=issued||expires-issued>300000)throw new Error('EHC_CHALLENGE_INVALID_OR_EXPIRED');
  const accepted=await confirmAction(Object.freeze({...actionContext,actorId,deviceId,challengeId:challenge.challengeId}));
  if(accepted!==true)throw new Error('EHC_HUMAN_ACTION_NOT_CONFIRMED');
  const payload={
   protocol:'EHC-HUMAN-ACTION/1.0',proofId:'ehc-proof:'+randomUUID(),actorId,deviceId,
   action:actionContext.action,planDigest:actionContext.planDigest,recipientId:actionContext.recipientId,
   purpose:actionContext.purpose,scopes:[...new Set(actionContext.scopes)].sort(),
   ...(actionContext.consentId?{consentId:actionContext.consentId}:{}),
   nonce:challenge.nonce,issuedAt:new Date(now).toISOString(),expiresAt:challenge.expiresAt,
   verifier:providerId,verificationRef:'device-key:'+keyId
  };
  const signature=await signer(Buffer.from(canonical(payload)));
  if(!signature||signature.algorithm!=='Ed25519'||signature.keyId!==keyId||typeof signature.value!=='string')throw new Error('EHC_DEVICE_SIGNER_RETURNED_INVALID_SIGNATURE');
  return Object.freeze({...payload,signature:{algorithm:'Ed25519',keyId,value:signature.value}});
 }
 return Object.freeze({createProof});
}

/** Adapter for a Node crypto KeyObject held by an OS keystore wrapper in tests only. */
export function createEd25519TestSigner({privateKey,keyId}={}){
 if(!privateKey||!keyId)throw new TypeError('privateKey and keyId required');
 return async bytes=>({algorithm:'Ed25519',keyId,value:b64(signEd25519(null,bytes,privateKey))});
}
