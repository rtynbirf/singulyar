/* СИНГУЛЯР ·25 — подписанный двусторонний протокол offer / ACK / commit. */
(function(root){
  'use strict';
  function cryptoApi(){
    var c=root.crypto || (typeof require==='function'?require('node:crypto').webcrypto:null);
    if(!c||!c.subtle) throw new Error('WebCrypto недоступен');
    return c;
  }
  function canonical(value){
    if(value===null || typeof value!=='object') return JSON.stringify(value);
    if(Array.isArray(value)) return '['+value.map(canonical).join(',')+']';
    return '{'+Object.keys(value).sort().map(function(k){return JSON.stringify(k)+':'+canonical(value[k]);}).join(',')+'}';
  }
  function positiveInt(n){return Number.isSafeInteger(n)&&n>0;}
  function validateOffer(p){
    if(!p||typeof p.id!=='string'||!p.id.trim()) throw new TypeError('offer id required');
    if(typeof p.fromDeviceId!=='string'||!p.fromDeviceId.trim()||typeof p.toDeviceId!=='string'||!p.toDeviceId.trim()||p.fromDeviceId===p.toDeviceId) throw new TypeError('distinct sender and recipient device IDs required');
    if(!positiveInt(p.amountMinor)) throw new TypeError('amountMinor must be positive integer');
    if(typeof p.currency!=='string'||!/^[A-Z]{3}$/.test(p.currency)) throw new TypeError('currency must be ISO uppercase code');
    if(!Number.isSafeInteger(p.createdAt)||p.createdAt<0||!Number.isSafeInteger(p.expiresAt)||p.expiresAt<=p.createdAt) throw new TypeError('invalid offer expiry');
    if(typeof p.spendId!=='string'||!p.spendId.trim()) throw new TypeError('spendId required (device-bound spend slot against offline double-spend)');
  }
  async function sign(kind,payload,deviceId,privateKey,publicJwk){
    if(typeof deviceId!=='string'||!deviceId.trim()||!privateKey||!publicJwk) throw new TypeError('signing identity required');
    var unsigned={protocol:'singulyar.wallet-transaction/1',kind:kind,payload:payload,signerDeviceId:deviceId};
    var sig=await cryptoApi().subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,new TextEncoder().encode(canonical(unsigned)));
    var bytes=new Uint8Array(sig),binary=''; for(var i=0;i<bytes.length;i++) binary+=String.fromCharCode(bytes[i]);
    return Object.freeze(Object.assign({},unsigned,{publicJwk:publicJwk,signature:typeof btoa==='function'?btoa(binary):Buffer.from(binary,'binary').toString('base64')}));
  }
  async function verify(envelope,registry){
    if(!envelope||envelope.protocol!=='singulyar.wallet-transaction/1'||!['offer','ack','commit'].includes(envelope.kind)||!envelope.payload||!envelope.signerDeviceId||!envelope.publicJwk||!envelope.signature) return false;
    var trust=root.SingulyarTrustedDeviceKeys;
    if(!trust && typeof require==='function') trust=require('./trusted-device-keys.js');
    if(!trust) return false;
    var unsigned={protocol:envelope.protocol,kind:envelope.kind,payload:envelope.payload,signerDeviceId:envelope.signerDeviceId};
    return trust.verifySignature(registry,envelope.signerDeviceId,envelope.publicJwk,canonical(unsigned),envelope.signature);
  }
  async function createOffer(input,signer,privateKey,publicJwk){
    validateOffer(input);
    if(!signer||signer.deviceId!==input.fromDeviceId) throw new Error('offer signer must be sender device');
    var payload=Object.freeze({id:input.id,fromDeviceId:input.fromDeviceId,toDeviceId:input.toDeviceId,fromName:typeof input.fromName==='string'?input.fromName:'',toName:typeof input.toName==='string'?input.toName:'',note:typeof input.note==='string'?input.note.slice(0,200):'',amountMinor:input.amountMinor,currency:input.currency,createdAt:input.createdAt,expiresAt:input.expiresAt,spendId:String(input.spendId).trim()});
    return sign('offer',payload,signer.deviceId,privateKey,publicJwk);
  }
  async function acceptOffer(offer,receiver,now,privateKey,publicJwk,registry){
    if(!await verify(offer,registry)||offer.kind!=='offer') throw new Error('untrusted or invalid offer');
    var p=offer.payload;
    validateOffer(p);
    if(offer.signerDeviceId!==p.fromDeviceId) throw new Error('offer signer does not match sender device');
    if(!Number.isSafeInteger(now)||now<p.createdAt||now>p.expiresAt) throw new Error('offer expired or not yet valid');
    if(!receiver||receiver.deviceId!==p.toDeviceId) throw new Error('wrong recipient device');
    var ack=Object.freeze({offerId:p.id,fromDeviceId:receiver.deviceId,toDeviceId:p.fromDeviceId,amountMinor:p.amountMinor,currency:p.currency,acknowledgedAt:now});
    return sign('ack',ack,receiver.deviceId,privateKey,publicJwk);
  }
  async function finalizeOffer(offer,ack,sender,now,privateKey,publicJwk,registry){
    if(!await verify(offer,registry)||offer.kind!=='offer') throw new Error('untrusted or invalid offer');
    if(!await verify(ack,registry)||ack.kind!=='ack') throw new Error('untrusted or invalid acknowledgement');
    var p=offer.payload,a=ack.payload;
    validateOffer(p);
    if(!sender||sender.deviceId!==p.fromDeviceId||offer.signerDeviceId!==p.fromDeviceId) throw new Error('wrong sender');
    if(a.offerId!==p.id||a.fromDeviceId!==p.toDeviceId||a.toDeviceId!==p.fromDeviceId||ack.signerDeviceId!==p.toDeviceId||a.amountMinor!==p.amountMinor||a.currency!==p.currency) throw new Error('acknowledgement mismatch');
    if(!Number.isSafeInteger(now)||!Number.isSafeInteger(a.acknowledgedAt)||now<p.createdAt||now<a.acknowledgedAt||now>p.expiresAt||a.acknowledgedAt<p.createdAt||a.acknowledgedAt>p.expiresAt) throw new Error('invalid commit time');
    return sign('commit',Object.freeze({offer:offer,ack:ack,committedAt:now}),sender.deviceId,privateKey,publicJwk);
  }
  async function verifyCommit(commit,registry,now){
    if(!await verify(commit,registry)||commit.kind!=='commit') return {ok:false,reason:'invalid_commit_signature'};
    var p=commit.payload,offer=p&&p.offer,ack=p&&p.ack;
    if(!await verify(offer,registry)||offer.kind!=='offer'||!await verify(ack,registry)||ack.kind!=='ack') return {ok:false,reason:'invalid_nested_signature'};
    var o=offer.payload,a=ack.payload;
    try { validateOffer(o); } catch(_) { return {ok:false,reason:'invalid_offer_payload'}; }
    if(offer.signerDeviceId!==o.fromDeviceId||commit.signerDeviceId!==o.fromDeviceId||ack.signerDeviceId!==o.toDeviceId||
      a.offerId!==o.id||a.fromDeviceId!==o.toDeviceId||a.toDeviceId!==o.fromDeviceId||
      a.amountMinor!==o.amountMinor||a.currency!==o.currency) return {ok:false,reason:'transaction_mismatch'};
    if(!Number.isSafeInteger(p.committedAt)||!Number.isSafeInteger(a.acknowledgedAt)||a.acknowledgedAt<o.createdAt||a.acknowledgedAt>o.expiresAt||p.committedAt<a.acknowledgedAt||p.committedAt>o.expiresAt||
      (Number.isSafeInteger(now)&&now>o.expiresAt)) return {ok:false,reason:'expired_or_invalid_commit'};
    var spendId = typeof o.spendId === 'string' ? o.spendId.trim() : '';
    if (!spendId) return {ok:false,reason:'missing_spend_id'};
    return {ok:true,offer:o,ack:a,committedAt:p.committedAt,spendId:spendId,signerDeviceId:commit.signerDeviceId};
  }
  function factMatchesDevice(fact,deviceId,role){
    if(!fact || typeof deviceId!=='string' || !deviceId || (role!=='sender' && role!=='recipient')) return false;
    var party=role==='sender'?fact.fromDeviceId:fact.toDeviceId;
    if(!party && fact) {
      var nested=role==='sender'?fact.от:fact.кому;
      party=nested && nested.deviceId;
    }
    return typeof party==='string' && party===deviceId;
  }
  var api=Object.freeze({createOffer:createOffer,acceptOffer:acceptOffer,finalizeOffer:finalizeOffer,verifyCommit:verifyCommit,verifyEnvelope:verify,factMatchesDevice:factMatchesDevice});
  if(typeof module!=='undefined'&&module.exports) module.exports=api; else root.SingulyarWalletTransaction=api;
})(typeof globalThis!=='undefined'?globalThis:this);
