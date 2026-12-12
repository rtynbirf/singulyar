import test from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { createIdentity } from "../public/sucp-crypto.js";
import { createEHCDeliveredReceipt, verifyEHCTransportReceipt } from "../public/ehc-receipt.js";
globalThis.crypto ||= webcrypto;

test("EHC-160 recipient receipt is signed and bound to the exact message and plan",async()=>{
 const recipient=await createIdentity();
 const fields={eventId:"evt_160",messageId:"message:160",planDigest:"sha256:"+"b".repeat(64),recipientId:"bob",sessionRef:"session:160",issuerId:"bob-account",deviceId:"bob-device",now:"2026-12-12T12:00:00.000Z"};
 const packet=await createEHCDeliveredReceipt(recipient,fields);
 const verified=await verifyEHCTransportReceipt(packet.receipt,packet.proof,recipient.signingPublicKey,{eventId:fields.eventId,messageId:fields.messageId,planDigest:fields.planDigest,recipientId:fields.recipientId,sessionRef:fields.sessionRef});
 assert.equal(verified.valid,true);
 assert.equal(verified.eventType,"delivered");
 assert.equal((await verifyEHCTransportReceipt(packet.receipt,packet.proof,recipient.signingPublicKey,{eventId:"evt_other"})).reason,"EHC_RECEIPT_BINDING_MISMATCH:eventId");
 assert.equal((await verifyEHCTransportReceipt(packet.receipt,packet.proof,recipient.signingPublicKey,{issuerId:"attacker-account"})).reason,"EHC_RECEIPT_ISSUER_ACCOUNT_MISMATCH");
 assert.equal((await verifyEHCTransportReceipt(packet.receipt,packet.proof,recipient.signingPublicKey,{issuerId:fields.issuerId,issuerDevice:fields.deviceId})).valid,true);
 assert.equal((await verifyEHCTransportReceipt(packet.receipt,packet.proof,recipient.signingPublicKey,{issuerDevice:"attacker-device"})).reason,"EHC_RECEIPT_ISSUER_DEVICE_MISMATCH");
});

test("EHC-160 receipt verifier rejects forged signature and signer substitution",async()=>{
 const recipient=await createIdentity(),attacker=await createIdentity();
 const packet=await createEHCDeliveredReceipt(recipient,{eventId:"evt",messageId:"msg",planDigest:"sha256:"+"c".repeat(64),recipientId:"bob",sessionRef:"session",issuerId:"bob",deviceId:"device"});
 assert.equal((await verifyEHCTransportReceipt(packet.receipt,packet.proof,attacker.signingPublicKey)).valid,false);
 const altered={...packet.receipt,messageId:"forged"};
 assert.equal((await verifyEHCTransportReceipt(altered,packet.proof,recipient.signingPublicKey)).valid,false);
});
