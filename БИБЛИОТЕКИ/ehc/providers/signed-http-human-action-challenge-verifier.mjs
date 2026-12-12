/**
 * Consumes and validates the server-issued one-time challenge before accepting a proof.
 * The HTTPS challenge authority is the source of truth; a locally invented nonce is rejected.
 */
export function createSignedHttpHumanActionChallengeVerifier({endpoint,fetchImpl=globalThis.fetch,timeoutMs=5000,clock=()=>Date.now()}={}){
 const url=new URL(endpoint);if(url.protocol!=='https:')throw new TypeError('challenge authority endpoint must use HTTPS');
 if(typeof fetchImpl!=='function'||!Number.isSafeInteger(timeoutMs)||timeoutMs<100)throw new TypeError('fetch implementation and valid timeout required');
 return async proof=>{
  if(!proof||typeof proof.challengeId!=='string'||!proof.challengeId)return false;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{
   const response=await fetchImpl(url,{method:'POST',headers:{'content-type':'application/json','accept':'application/json'},
    body:JSON.stringify({challengeId:proof.challengeId}),signal:controller.signal,redirect:'error'});
   if(!response.ok)return false;
   const challenge=await response.json();
   const fields=['actorId','deviceId','action','planDigest','recipientId','purpose'];
   if(challenge.protocol!=='EHC-HUMAN-ACTION-CHALLENGE/1.0'||challenge.challengeId!==proof.challengeId||fields.some(k=>challenge[k]!==proof[k]))return false;
   if(challenge.nonce!==proof.nonce||challenge.expiresAt!==proof.expiresAt)return false;
   if(!Array.isArray(challenge.scopes)||!Array.isArray(proof.scopes)||challenge.scopes.length!==proof.scopes.length||
    challenge.scopes.some((s,i)=>s!==[...proof.scopes].sort()[i]))return false;
   const issued=Date.parse(challenge.issuedAt),expires=Date.parse(challenge.expiresAt);
   return Number.isFinite(issued)&&Number.isFinite(expires)&&expires>clock()&&expires>issued;
  }catch{return false;}finally{clearTimeout(timer);}
 };
}
