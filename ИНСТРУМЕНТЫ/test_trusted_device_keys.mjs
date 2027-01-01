import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
const require=createRequire(import.meta.url);
const K=require('../js/trusted-device-keys.js');
const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
const pub=await webcrypto.subtle.exportKey('jwk',pair.publicKey);

test('fingerprint stable; pin requires out-of-band exact confirmation',async()=>{
 const fp=await K.fingerprint(pub);
 const pinned=await K.pin({},'device-02',pub,fp);
 assert.equal(await K.verify(pinned,'device-02',pub),true);
 await assert.rejects(()=>K.pin({},'device-02',pub,'00'.repeat(32)),/fingerprint не совпадает/);
});
test('untrusted and different keys are rejected',async()=>{
 const other=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 const otherPub=await webcrypto.subtle.exportKey('jwk',other.publicKey);
 const pinned=await K.pin({},'device-02',pub,await K.fingerprint(pub));
 assert.equal(await K.verify(pinned,'device-03',pub),false);
 assert.equal(await K.verify(pinned,'device-02',otherPub),false);
 const otherFp=await K.fingerprint(otherPub);
 await assert.rejects(()=>K.pin(pinned,'device-02',otherPub,otherFp),/другой ключ/);
});
test('public pairing card contains device identity and no private key',async()=>{
 const card=await K.createCard('device-02',pub,'Grandma');
 assert.equal(card.protocol,'singulyar.device-key-card/1');
 assert.equal(card.deviceId,'device-02');
 assert.equal(card.displayName,'Grandma');
 assert.equal(card.fingerprint,await K.fingerprint(pub));
 assert.equal(card.publicJwk.d,undefined);
});
test('ledger signature is accepted only from the pinned device key',async()=>{
 const fp=await K.fingerprint(pub);
 const registry=await K.pin({},'device-02',pub,fp);
 const message='signed wallet fact: transfer 2000 minor units';
 const signature=await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,new TextEncoder().encode(message));
 const signature64=Buffer.from(signature).toString('base64');
 assert.equal(await K.verifySignature(registry,'device-02',pub,message,signature64),true);
 assert.equal(await K.verifySignature(registry,'device-03',pub,message,signature64),false);
 const other=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 const otherPub=await webcrypto.subtle.exportKey('jwk',other.publicKey);
 assert.equal(await K.verifySignature(registry,'device-02',otherPub,message,signature64),false);
 assert.equal(await K.verifySignature(registry,'device-02',pub,message+' changed',signature64),false);
});
test('private JWK material is never accepted for pinning',async()=>{
 const privateJwk=await webcrypto.subtle.exportKey('jwk',pair.privateKey);
 await assert.rejects(()=>K.fingerprint(privateJwk),/публичный/);
});
