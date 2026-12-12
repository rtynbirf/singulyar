import {createPublicKey,verify as verifySignature} from 'node:crypto';

const canonical=value=>value===null||typeof value!=='object'?JSON.stringify(value):Array.isArray(value)?'['+value.map(canonical).join(',')+']':'{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
const decode64=value=>{
 if(typeof value!=='string'||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))throw new Error('EHC_IDENTITY_BAD_BASE64');
 return Buffer.from(value,'base64');
};

/**
 * Resolve device credentials from the canonical identity authority.
 * The HTTPS response is authenticated independently with a pinned Ed25519 issuer key.
 * The endpoint must return {credential, signature:{algorithm,keyId,value}} where
 * signature covers canonical(credential). No unsigned status or key field is trusted.
 */
export function createSignedHttpIdentityCredentialResolver({
 endpoint,issuerKeyId,issuerPublicKeyPem,fetchImpl=globalThis.fetch,
 clock=()=>Date.now(),timeoutMs=5000,maxResponseBytes=32768
}={}){
 const url=new URL(endpoint);
 if(url.protocol!=='https:')throw new TypeError('identity authority endpoint must use HTTPS');
 if(!issuerKeyId||!issuerPublicKeyPem||typeof fetchImpl!=='function')throw new TypeError('pinned issuer key and fetch implementation required');
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<100||!Number.isSafeInteger(maxResponseBytes)||maxResponseBytes<1024)throw new TypeError('invalid resolver limits');
 const issuerKey=createPublicKey(issuerPublicKeyPem);
 return async function resolveCredential({actorId,deviceId}={}){
  if(typeof actorId!=='string'||!actorId||typeof deviceId!=='string'||!deviceId)throw new TypeError('actorId and deviceId required');
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
   const response=await fetchImpl(url,{method:'POST',headers:{'content-type':'application/json','accept':'application/json'},body:JSON.stringify({actorId,deviceId}),signal:controller.signal,redirect:'error'});
   if(!response.ok)throw new Error('EHC_IDENTITY_AUTHORITY_HTTP_'+response.status);
   const declared=Number(response.headers?.get?.('content-length')||0);
   if(declared>maxResponseBytes)throw new Error('EHC_IDENTITY_RESPONSE_TOO_LARGE');
   const raw=await response.text();
   if(Buffer.byteLength(raw)>maxResponseBytes)throw new Error('EHC_IDENTITY_RESPONSE_TOO_LARGE');
   const envelope=JSON.parse(raw),credential=envelope.credential,signature=envelope.signature;
   if(!credential||signature?.algorithm!=='Ed25519'||signature.keyId!==issuerKeyId)throw new Error('EHC_IDENTITY_ENVELOPE_INVALID');
   if(!verifySignature(null,Buffer.from(canonical(credential)),issuerKey,decode64(signature.value)))throw new Error('EHC_IDENTITY_ISSUER_SIGNATURE_INVALID');
   if(credential.protocol!=='EHC-DEVICE-CREDENTIAL/1.0'||credential.actorId!==actorId||credential.deviceId!==deviceId)throw new Error('EHC_IDENTITY_BINDING_INVALID');
   if(credential.status!=='active')return credential;
   const issued=Date.parse(credential.issuedAt),expires=Date.parse(credential.expiresAt),now=clock();
   if(!Number.isFinite(issued)||!Number.isFinite(expires)||issued>now+30000||expires<=now||expires<=issued)throw new Error('EHC_IDENTITY_CREDENTIAL_EXPIRED_OR_INVALID');
   if(typeof credential.keyId!=='string'||!credential.keyId||typeof credential.publicKeyPem!=='string')throw new Error('EHC_IDENTITY_DEVICE_KEY_MISSING');
   const deviceKey=createPublicKey(credential.publicKeyPem);
   if(deviceKey.asymmetricKeyType!=='ed25519')throw new Error('EHC_IDENTITY_DEVICE_KEY_ALGORITHM_INVALID');
   return Object.freeze({...credential,issuerKeyId,issuerVerified:true});
  }finally{clearTimeout(timer);}
 };
}
