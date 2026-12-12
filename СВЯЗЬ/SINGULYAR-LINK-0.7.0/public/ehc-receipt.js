import { signIdentity, verifyIdentitySignature } from "./sucp-crypto.js";

export async function createEHCDeliveredReceipt(identity, {eventId,messageId,planDigest,recipientId,sessionRef,issuerId,deviceId,now=new Date().toISOString()}) {
  if(!/^sha256:[0-9a-f]{64}$/.test(planDigest||"")) throw new TypeError("EHC_RECEIPT_PLAN_DIGEST_INVALID");
  for(const [key,value] of Object.entries({eventId,messageId,recipientId,sessionRef,issuerId,deviceId})) if(typeof value!=="string"||!value) throw new TypeError("EHC_RECEIPT_FIELD_INVALID: "+key);
  const receiptId="receipt:"+crypto.randomUUID();
  const receipt={
    protocol:"EHC-TRANSPORT-RECEIPT/1.0",
    receiptId,eventId,messageId,planDigest,recipientId,eventType:"delivered",
    issuer:{issuerId,deviceId,role:"recipient_device"},
    sessionRef,occurredAt:now,issuedAt:now,
    evidence:{kind:"recipient_device_ack",proofRef:"sucp:"+eventId,signatureRef:"sucp-signature:"+receiptId},
    verification:{status:"verified",verifierId:deviceId,verifiedAt:now,resultRef:"local-verification:"+receiptId}
  };
  return {receipt,proof:await signIdentity(identity,receipt)};
}

export async function verifyEHCTransportReceipt(receipt,proof,trustedSigningKey,expected={}) {
  try {
    if(!receipt||receipt.protocol!=="EHC-TRANSPORT-RECEIPT/1.0"||receipt.eventType!=="delivered") return {valid:false,reason:"EHC_RECEIPT_PROTOCOL_UNSUPPORTED"};
    if(receipt.issuer?.role!=="recipient_device"||receipt.evidence?.kind!=="recipient_device_ack") return {valid:false,reason:"EHC_RECEIPT_ISSUER_INVALID"};
    if(receipt.verification?.status!=="verified") return {valid:false,reason:"EHC_RECEIPT_NOT_VERIFIED"};
    for(const key of ["eventId","messageId","planDigest","recipientId","sessionRef"]) if(expected[key]!==undefined&&receipt[key]!==expected[key]) return {valid:false,reason:"EHC_RECEIPT_BINDING_MISMATCH:"+key};
    if(expected.issuerId!==undefined&&receipt.issuer?.issuerId!==expected.issuerId) return {valid:false,reason:"EHC_RECEIPT_ISSUER_ACCOUNT_MISMATCH"};
    if(expected.issuerDevice!==undefined&&receipt.issuer?.deviceId!==expected.issuerDevice) return {valid:false,reason:"EHC_RECEIPT_ISSUER_DEVICE_MISMATCH"};
    if(proof?.algorithm!=="Ed25519"||JSON.stringify(proof.publicKey)!==JSON.stringify(trustedSigningKey)) return {valid:false,reason:"EHC_RECEIPT_SIGNER_MISMATCH"};
    if(!(await verifyIdentitySignature(receipt,proof))) return {valid:false,reason:"EHC_RECEIPT_SIGNATURE_INVALID"};
    return {valid:true,receiptId:receipt.receiptId,eventType:"delivered",issuerDevice:receipt.issuer.deviceId};
  } catch(error) {
    return {valid:false,reason:error?.message||"EHC_RECEIPT_INVALID"};
  }
}
