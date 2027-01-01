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
 const otherFp=await K.fingerprint(otherPub);\n await assert.rejects(()=>K.pin(pinned,'device-02',otherPub,otherFp),/другой ключ/);
});
test('private JWK material is never accepted for pinning',async()=>{
 const privateJwk=await webcrypto.subtle.exportKey('jwk',pair.privateKey);
 await assert.rejects(()=>K.fingerprint(privateJwk),/публичный/);
});
