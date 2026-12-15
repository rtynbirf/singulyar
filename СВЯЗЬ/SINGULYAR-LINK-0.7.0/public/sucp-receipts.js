import { canonicalize, signIdentity, verifyIdentitySignature } from "./sucp-crypto.js";

export const RECEIPT_PROTOCOL = "SUCP-RECEIPT/1";
export const RECEIPT_STATES = Object.freeze(["RECEIVED", "ACKNOWLEDGED", "UNDERSTOOD"]);
const VERIFIED_RECEIPTS = new WeakSet();

function required(value, field) {
  if (typeof value !== "string" || !value.trim() || value.length > 256) {
    throw new TypeError(field + " must be a non-empty string of at most 256 characters");
  }
  return value;
}

function validIso(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value;
}

export function createReceiptPayload({
  conversationId, messageId, fromDevice, toDevice, state, at = new Date().toISOString()
} = {}) {
  required(conversationId, "conversationId");
  required(messageId, "messageId");
  required(fromDevice, "fromDevice");
  required(toDevice, "toDevice");
  if (fromDevice === toDevice) throw new TypeError("receipt sender and recipient must differ");
  if (!RECEIPT_STATES.includes(state)) throw new TypeError("unsupported receipt state");
  if (!validIso(at)) throw new TypeError("at must be a canonical ISO-8601 timestamp");
  return Object.freeze({
    protocol: RECEIPT_PROTOCOL, conversationId, messageId,
    fromDevice, toDevice, state, at
  });
}

export async function signReceipt(identity, payload) {
  const checked = createReceiptPayload(payload);
  return Object.freeze({ payload: checked, proof: await signIdentity(identity, checked) });
}


export function toSngCommReceiptEvent(receipt) {
  if (!receipt || typeof receipt !== "object" || !VERIFIED_RECEIPTS.has(receipt)
    || !receipt.payload || !receipt.proof?.signature) {
    throw new TypeError("receipt must pass verifyReceipt in this runtime");
  }
  const p = receipt.payload;
  if (p.protocol !== RECEIPT_PROTOCOL || !RECEIPT_STATES.includes(p.state)) {
    throw new TypeError("unsupported SUCP receipt");
  }
  if (p.state !== "RECEIVED") {
    throw new Error("SNG witness for non-RECEIVED states requires a separate explicit perceived event: a state-specific human acknowledgement/perceived event; do not synthesize device delivery");
  }
  return Object.freeze({
    type: "delivered",
    at: p.at,
    actorId: p.fromDevice,
    evidence: Object.freeze({
      kind: "device-receipt",
      ref: "ed25519:" + receipt.proof.signature
    })
  });
}

export async function verifyReceipt(receipt, {
  peer, localDevice, conversationId, messageId, expectedState
} = {}) {
  try {
    if (!receipt || typeof receipt !== "object" || !receipt.payload || !receipt.proof) return false;
    const p = receipt.payload;
    if (p.protocol !== RECEIPT_PROTOCOL) return false;
    const normalized = createReceiptPayload(p);
    if (canonicalize(normalized) !== canonicalize(p)) return false;
    if (p.conversationId !== conversationId || p.messageId !== messageId
      || p.fromDevice !== peer?.device || p.toDevice !== localDevice) return false;
    if (expectedState && p.state !== expectedState) return false;
    if (!peer?.signingPublicKey
      || canonicalize(receipt.proof.publicKey) !== canonicalize(peer.signingPublicKey)) return false;
    const valid = await verifyIdentitySignature(p, receipt.proof);
    if (valid) VERIFIED_RECEIPTS.add(receipt);
    return valid;
  } catch {
    return false;
  }
}
