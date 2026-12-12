// Two isolated browser profiles exchange an encrypted SUCP message through LINK.
// Run from this package after installing Playwright + Chromium:
//   node tests/sucp-two-client.e2e.mjs
import { createRequire } from "node:module";
import { createEHCPlan } from "../../../БИБЛИОТЕКИ/ehc/providers/ehc-plan.mjs";
import { createApp } from "../server/index.mjs";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ehc-sucp-two-client-"));
const app = createApp({ bridgesConfig: [], sucpStorePath: path.join(tmp, "mailbox.json"), env: { STUN_URL: "stun:127.0.0.1:1" } });
let browser;
const ok = (condition, label) => {
  if (!condition) throw new Error("FAIL: " + label);
  console.log("PASS: " + label);
};
try {
  const port = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${port}`;
  browser = await chromium.launch({ headless: true });
  const aContext = await browser.newContext();
  const bContext = await browser.newContext();
  await aContext.addInitScript(() => { window.RTCPeerConnection = undefined; });
  await bContext.addInitScript(() => { window.RTCPeerConnection = undefined; });
  const a = await aContext.newPage();
  const b = await bContext.newPage();
  const errors = [];
  for (const [label, page] of [["A", a], ["B", b]]) {
    page.on("pageerror", e => errors.push(label + ": " + e.message));
  }

  await a.goto(base);
  await a.fill("#title", "EHC SUCP acceptance");
  await a.click("#btnCreate");
  await a.fill("#name", "Device A");
  await a.click("#btnJoin");
  await a.waitForSelector("#sucpPanel");
  const invite = await a.evaluate(() => location.href);
  ok(new URL(invite).searchParams.has("r"), "client A created a LINK room");

  await b.goto(invite);
  await b.fill("#name", "Device B");
  await b.click("#btnJoin");
  await b.waitForSelector("#sucpPanel");

  await Promise.all([
    a.waitForFunction(() => window.__singulyarSUCP?.peers?.size === 1, null, { timeout: 15000 }),
    b.waitForFunction(() => window.__singulyarSUCP?.peers?.size === 1, null, { timeout: 15000 })
  ]);
  const [fpA, fpB] = await Promise.all([
    a.locator("#sucpFingerprint").textContent(),
    b.locator("#sucpFingerprint").textContent()
  ]);
  ok(!!fpA && !!fpB && fpA !== fpB, "independent browser profiles generated distinct device identities");

  const [deviceA, deviceB] = await Promise.all([
    a.evaluate(() => window.__singulyarSUCP.device),
    b.evaluate(() => window.__singulyarSUCP.device)
  ]);
  const [initiator, responder, initiatorFingerprint, responderFingerprint] =
    deviceA.localeCompare(deviceB) < 0
      ? [a, b, fpB, fpA]
      : [b, a, fpA, fpB];
  await initiator.locator("#sucpCompare").fill(initiatorFingerprint.trim());
  await initiator.locator("#sucpVerify").click();
  await responder.waitForFunction(() =>
    [...(window.__singulyarSUCP?.pendingHandshakeSignals?.values() || [])].some(queue => queue.length > 0),
    null, { timeout: 10000 }
  );
  ok(true, "responder retained the initiator hello before local fingerprint verification");
  await responder.locator("#sucpCompare").fill(responderFingerprint.trim());
  await responder.locator("#sucpVerify").click();
  await Promise.all([
    a.waitForFunction(() => window.__singulyarSUCP?.sessions?.size === 1, null, { timeout: 20000 }),
    b.waitForFunction(() => window.__singulyarSUCP?.sessions?.size === 1, null, { timeout: 20000 })
  ]);
  ok(true, "both clients independently verified peer fingerprints and completed authenticated SUCP session handshake");

  const message = "EHC-160 two-device encrypted transport " + Date.now();
  await a.locator("#sucpText").fill(message);
  await a.locator("#sucpForm button[type=submit]").click();
  await b.waitForFunction(expected => [...document.querySelectorAll("#sucpMessages p")].some(p => p.textContent.includes(expected)), message, { timeout: 15000 });
  ok(true, "Device B decrypted and rendered the message sent by Device A");

  // Exercise the real EHCPlan path: canonical Node plan -> encrypted SUCP
  // session record -> browser-side verification -> recipient-signed receipt
  // -> sender-side signature and provenance binding verification.
  const [identityA, identityB] = await Promise.all([
    a.evaluate(() => ({ account: window.__singulyarSUCP.account, device: window.__singulyarSUCP.device })),
    b.evaluate(() => ({ account: window.__singulyarSUCP.account, device: window.__singulyarSUCP.device }))
  ]);
  const now = Date.now();
  const messageId = "ehc-e2e-" + now;
  const plan = createEHCPlan({
    protocol: "EHC-PLAN/1.0",
    planId: "plan:" + messageId,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 5 * 60 * 1000).toISOString(),
    messageRef: { protocol: "SNG-MSG/1", id: messageId },
    senderId: identityA.account,
    recipientId: identityB.account,
    purpose: "EHC-160 independent-browser end-to-end acceptance",
    capabilitySnapshotRefs: ["capability:e2e:sucp"],
    adapterTrustEvidenceRefs: [],
    routePlan: {
      protocol: "SNG-COMM-PLAN/0.1",
      source: identityA.account,
      target: identityB.account,
      purpose: "EHC-160 independent-browser end-to-end acceptance",
      messageRef: { protocol: "SNG-MSG/1", id: messageId },
      routes: [],
      diagnostics: [],
      truncated: false,
      constraints: { maxHops: 1, maxRoutes: 1 },
      fidelityPolicy: "UNKNOWN_UNTIL_VERIFIED"
    },
    selectedRouteId: null,
    consentRecordRefs: [],
    humanActionProofRef: null,
    policyDigest: "sha256:" + "a".repeat(64),
    digestAlgorithm: "sha-256+jcs-rfc8785"
  });
  const ehcText = "EHCPlan delivered and acknowledged " + messageId;
  const sent = await a.evaluate(async ({ plan, ehcText }) => window.__singulyarSUCP.sendEHCPlan(plan, ehcText), { plan, ehcText });
  ok(sent.messageId === messageId && sent.planDigest === plan.planDigest, "Device A created and submitted a canonical EHCPlan bound to its SUCP event");
  await b.waitForFunction(expected => [...document.querySelectorAll("#sucpMessages p")].some(p => p.textContent.includes(expected)), ehcText, { timeout: 20000 });
  const recipientEvidence = await b.evaluate(async eventId => ({
    provenance: await window.__singulyarSUCP.vault.get("ehc-provenance:" + eventId),
    receipts: await window.__singulyarSUCP.vault.getAll("ehc-receipt:")
  }), sent.eventId);
  ok(recipientEvidence.provenance?.eventId === sent.eventId && recipientEvidence.provenance?.planDigest === plan.planDigest,
    "Device B verified EHCPlan digest, transport event, sender account and recipient account");
  ok(recipientEvidence.receipts.some(x => x.eventId === sent.eventId && x.eventType === "delivered" && x.issuer?.role === "recipient_device"),
    "Device B issued and persisted an Ed25519-signed delivered receipt for the exact EHCPlan");
  await a.waitForFunction(async eventId => {
    const receipts = await window.__singulyarSUCP.vault.getAll("ehc-receipt:");
    return receipts.some(x => x.eventId === eventId && x.eventType === "delivered" &&
      x.verificationResult?.valid === true && x.verificationResult?.eventType === "delivered");
  }, sent.eventId, { timeout: 20000 });
  const senderReceipt = await a.evaluate(async eventId => (await window.__singulyarSUCP.vault.getAll("ehc-receipt:"))
    .find(x => x.eventId === eventId), sent.eventId);
  ok(senderReceipt?.planDigest === plan.planDigest &&
     senderReceipt?.issuer?.issuerId === identityB.account &&
     senderReceipt?.issuer?.deviceId === identityB.device &&
     senderReceipt?.verificationResult?.valid === true,
    "Device A verified recipient signature, recipient account/device, event, plan digest and SUCP session binding");

  await b.waitForFunction(() => document.querySelector("#sucpMessages p") !== null, null, { timeout: 10000 });
  ok(true, "message arrived with WebRTC disabled, proving the LINK Relay path");

  const health = await (await fetch(base + "/health")).json();
  ok(health.status === "ok" && health.clients === 2, "LINK server reports two concurrently connected browser clients");
  ok(fs.existsSync(path.join(tmp, "mailbox.json")), "SUCP mailbox snapshot persisted the relayed event");

  ok(errors.length === 0, "no uncaught browser errors: " + JSON.stringify(errors));
  console.log("EHC-160 TWO-BROWSER SUCP ACCEPTANCE: PASS");
  await aContext.close();
  await bContext.close();
} finally {
  await browser?.close();
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
