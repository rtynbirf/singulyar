import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { webcrypto } from 'node:crypto';
const require=createRequire(import.meta.url);
globalThis.SingulyarTrustedDeviceKeys=require('../js/trusted-device-keys.js');
const T=require('../js/wallet-transaction-protocol.js');
async function identity(){
 const pair=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
 return {deviceId:'',privateKey:pair.privateKey,publicJwk:await webcrypto.subtle.exportKey('jwk',pair.publicKey)};
}
const sender=await identity(); sender.deviceId='sender-01';
const receiver=await identity(); receiver.deviceId='receiver-02';
const registry={
 'sender-01':{fingerprint:await SingulyarTrustedDeviceKeys.fingerprint(sender.publicJwk),publicJwk:sender.publicJwk},
 'receiver-02':{fingerprint:await SingulyarTrustedDeviceKeys.fingerprint(receiver.publicJwk),publicJwk:receiver.publicJwk}
};
const input={id:'offer-1',fromDeviceId:sender.deviceId,toDeviceId:receiver.deviceId,amountMinor:2000,currency:'EUR',createdAt:1000,expiresAt:9000};
async function roundTrip(){
 const offer=await T.createOffer(input,sender,sender.privateKey,sender.publicJwk);
 const ack=await T.acceptOffer(offer,receiver,2000,receiver.privateKey,receiver.publicJwk,registry);
 const commit=await T.finalizeOffer(offer,ack,sender,2100,sender.privateKey,sender.publicJwk,registry);
 return {offer,ack,commit};
}
test('signed offer → recipient ACK → sender commit validates end-to-end',async()=>{
 const x=await roundTrip();
 const result=await T.verifyCommit(x.commit,registry,2200);
 assert.equal(result.ok,true);
 assert.equal(result.offer.amountMinor,2000);
 assert.equal(result.offer.currency,'EUR');
});
test('untrusted sender, wrong recipient and expiry are rejected',async()=>{
 const x=await roundTrip();
 assert.equal(await T.verifyEnvelope(x.offer,{}),false);
 await assert.rejects(()=>T.acceptOffer(x.offer,{deviceId:'stranger'},2000,receiver.privateKey,receiver.publicJwk,registry),/wrong recipient/);
 await assert.rejects(()=>T.acceptOffer(x.offer,receiver,9001,receiver.privateKey,receiver.publicJwk,registry),/expired/);
});
test('tampered amount and acknowledgement are rejected',async()=>{
 const x=await roundTrip();
 const tampered={...x.commit,payload:{...x.commit.payload,offer:{...x.offer,payload:{...x.offer.payload,amountMinor:1}}}};
 assert.equal((await T.verifyCommit(tampered,registry,2200)).ok,false);
 const wrongAck={...x.ack,payload:{...x.ack.payload,amountMinor:1999}};
 await assert.rejects(()=>T.finalizeOffer(x.offer,wrongAck,sender,2100,sender.privateKey,sender.publicJwk,registry),/untrusted|mismatch/);
});
test('fractional amount and non-ISO currency are rejected',async()=>{
 await assert.rejects(()=>T.createOffer({...input,amountMinor:2.5},sender,sender.privateKey,sender.publicJwk),/amountMinor/);
 await assert.rejects(()=>T.createOffer({...input,currency:'eur'},sender,sender.privateKey,sender.publicJwk),/currency/);
});
