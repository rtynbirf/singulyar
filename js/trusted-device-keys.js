/* СИНГУЛЯР ·25 — закрепление ключа устройства по сверяемому fingerprint. */
(function(root){
  'use strict';
  function cryptoApi(){
    var c=root.crypto || (typeof require==='function' ? require('node:crypto').webcrypto : null);
    if(!c || !c.subtle) throw new Error('WebCrypto недоступен');
    return c;
  }
  function canonical(jwk){
    if(!jwk || jwk.kty!=='EC' || jwk.crv!=='P-256' ||
       typeof jwk.x!=='string' || typeof jwk.y!=='string' || jwk.d!==undefined)
      throw new TypeError('Ожидается публичный ECDSA P-256 JWK без закрытого ключа');
    return JSON.stringify({crv:jwk.crv,kty:jwk.kty,x:jwk.x,y:jwk.y});
  }
  function hex(bytes){return Array.from(new Uint8Array(bytes)).map(function(x){return x.toString(16).padStart(2,'0');}).join('');}
  async function fingerprint(jwk){
    return hex(await cryptoApi().subtle.digest('SHA-256',new TextEncoder().encode(canonical(jwk))));
  }
  async function createCard(deviceId,jwk,displayName){
    if(typeof deviceId!=='string' || !deviceId.trim()) throw new TypeError('deviceId обязателен');
    return Object.freeze({protocol:'singulyar.device-key-card/1',deviceId:deviceId.trim(),displayName:typeof displayName==='string'?displayName.trim():'',publicJwk:Object.freeze({kty:jwk.kty,crv:jwk.crv,x:jwk.x,y:jwk.y}),fingerprint:await fingerprint(jwk)});
  }
  async function pin(registry,deviceId,jwk,confirmed){
    if(typeof deviceId!=='string' || !deviceId.trim()) throw new TypeError('deviceId обязателен');
    var fp=await fingerprint(jwk);
    if(typeof confirmed!=='string' || confirmed.trim().toLowerCase()!==fp)
      throw new Error('fingerprint не совпадает: закрепление отклонено');
    var next=Object.assign({},registry||{});
    var old=next[deviceId.trim()];
    if(old && old.fingerprint!==fp) throw new Error('для устройства уже закреплён другой ключ; сначала выполните явную процедуру смены ключа');
    next[deviceId.trim()]=Object.freeze({fingerprint:fp,publicJwk:Object.freeze({kty:jwk.kty,crv:jwk.crv,x:jwk.x,y:jwk.y})});
    return Object.freeze(next);
  }
  async function verify(registry,deviceId,jwk){
    if(!registry || !registry[deviceId] || !jwk) return false;
    try{return registry[deviceId].fingerprint===await fingerprint(jwk);}catch(_){return false;}
  }
  async function verifySignature(registry,deviceId,jwk,message,signature64){
    if(!await verify(registry,deviceId,jwk) || typeof signature64!=='string') return false;
    try {
      var c=cryptoApi();
      var key=await c.subtle.importKey('jwk',jwk,{name:'ECDSA',namedCurve:'P-256'},true,['verify']);
      var raw=typeof atob==='function' ? atob(signature64) : Buffer.from(signature64,'base64').toString('binary');
      var sig=new Uint8Array(raw.length);
      for(var i=0;i<raw.length;i++) sig[i]=raw.charCodeAt(i);
      return await c.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,sig,new TextEncoder().encode(String(message)));
    } catch(_) { return false; }
  }
  var api=Object.freeze({fingerprint:fingerprint,createCard:createCard,pin:pin,verify:verify,verifySignature:verifySignature});
  if(typeof module!=='undefined' && module.exports) module.exports=api;
  else root.SingulyarTrustedDeviceKeys=api;
})(typeof globalThis!=='undefined'?globalThis:this);
