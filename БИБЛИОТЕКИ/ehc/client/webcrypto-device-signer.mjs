/**
 * Browser signer adapter for a non-extractable Ed25519 CryptoKey supplied by
 * the platform's credential vault. Key creation, enrollment, attestation and
 * lifecycle are intentionally owned by the platform integration.
 */
export function createWebCryptoEd25519Signer({privateKey,keyId,subtle=globalThis.crypto?.subtle,encode=globalThis.btoa}={}){
 if(!privateKey||privateKey.type!=='private'||privateKey.algorithm?.name!=='Ed25519'||privateKey.extractable!==false)
  throw new TypeError('a non-extractable Ed25519 private CryptoKey is required');
 if(typeof keyId!=='string'||!keyId||!subtle||typeof subtle.sign!=='function'||typeof encode!=='function')
  throw new TypeError('keyId, WebCrypto subtle.sign and base64 encoder are required');
 return async bytes=>{
  const signature=new Uint8Array(await subtle.sign({name:'Ed25519'},privateKey,bytes));
  let binary='';for(const byte of signature)binary+=String.fromCharCode(byte);
  return {algorithm:'Ed25519',keyId,value:encode(binary)};
 };
}
