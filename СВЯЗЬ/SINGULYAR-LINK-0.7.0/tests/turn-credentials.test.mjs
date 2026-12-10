import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { createApp } from "../server/index.mjs";

const fetchConfig = async port => new Promise((resolve, reject) => {
  http.get({ host: "127.0.0.1", port, path: "/config" }, res => {
    let body = ""; res.on("data", c => body += c); res.on("end", () => resolve(JSON.parse(body)));
  }).on("error", reject);
});
const turnEntry = cfg => cfg.iceServers.find(s => String(Array.isArray(s.urls) ? s.urls[0] : s.urls).startsWith("turn:"));

test("TURN REST API: короткоживущие подписанные креды от control-plane", async () => {
  const app = createApp({ bridgesConfig: [], env: {
    STUN_URL: "stun:lab.invalid:1", TURN_URL: "turn:lab.invalid:3478?transport=udp",
    SUCP_TURN_SECRET: "operator-secret", SUCP_TURN_TTL: "600"
  } });
  const port = await app.listen(0, "127.0.0.1");
  try {
    const cfg = await fetchConfig(port);
    const turn = turnEntry(cfg);
    assert.ok(turn, "TURN entry present in /config");
    assert.ok(/^\d{10}$/.test(turn.username), "username is a unix expiry timestamp (coturn REST API)");
    const expiry = Number(turn.username);
    const now = Math.floor(Date.now() / 1000);
    assert.ok(expiry > now && expiry <= now + 601, "expiry is short-lived within the TTL window");
    const expected = crypto.createHmac("sha1", "operator-secret").update(turn.username).digest("base64");
    assert.equal(turn.credential, expected, "credential = base64(HMAC-SHA1(secret, username))");
    assert.ok(!JSON.stringify(cfg).includes("operator-secret"), "shared secret never leaves the operator control plane");
    assert.ok(!JSON.stringify(cfg).includes("SUCP_TURN_SECRET"), "no secret material in the client payload");
  } finally { await app.close(); }
});

test("TURN REST API: expiry ротируется между запросами при коротком TTL", async () => {
  const app = createApp({ bridgesConfig: [], env: { TURN_URL: "turn:lab.invalid:3478", SUCP_TURN_SECRET: "s", SUCP_TURN_TTL: "2" } });
  const port = await app.listen(0, "127.0.0.1");
  try {
    const first = turnEntry(await fetchConfig(port)).username;
    await new Promise(r => setTimeout(r, 1100));
    const second = turnEntry(await fetchConfig(port)).username;
    assert.notEqual(first, second, "each /config issues fresh short-lived credentials");
  } finally { await app.close(); }
});

test("TURN статические креды сохраняются без SUCP_TURN_SECRET (обратная совместимость)", async () => {
  const app = createApp({ bridgesConfig: [], env: { TURN_URL: "turn:lab.invalid:3478", TURN_USER: "static-user", TURN_PASS: "static-pass" } });
  const port = await app.listen(0, "127.0.0.1");
  try {
    const turn = turnEntry(await fetchConfig(port));
    assert.deepEqual({ username: turn.username, credential: turn.credential }, { username: "static-user", credential: "static-pass" });
  } finally { await app.close(); }
});

test("без TURN_URL в /config только STUN", async () => {
  const app = createApp({ bridgesConfig: [], env: {} });
  const port = await app.listen(0, "127.0.0.1");
  try {
    const cfg = await fetchConfig(port);
    assert.ok(!turnEntry(cfg), "no TURN entry without TURN_URL");
    assert.ok(cfg.iceServers.some(s => String(Array.isArray(s.urls) ? s.urls[0] : s.urls).startsWith("stun:")));
  } finally { await app.close(); }
});
