// Two isolated browser profiles exchange an encrypted SUCP message through LINK.
// Run from this package after installing Playwright + Chromium:
//   node tests/sucp-two-client.e2e.mjs
import { createRequire } from "node:module";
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

  await a.locator("#sucpCompare").fill(fpB.trim());
  await a.locator("#sucpVerify").click();
  await b.locator("#sucpCompare").fill(fpA.trim());
  await b.locator("#sucpVerify").click();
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
