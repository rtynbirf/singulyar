import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { WebSocket } from "ws";
import { createApp } from "../server/index.mjs";

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
function peer(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const messages = [];
  ws.on("message", data => messages.push(JSON.parse(data.toString())));
  return {
    ws, messages,
    open: () => new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); }),
    send: value => ws.send(JSON.stringify(value)),
    waitFor: async (predicate, timeout = 2500) => {
      const until = Date.now() + timeout;
      while (Date.now() < until) {
        const found = messages.find(predicate);
        if (found) return found;
        await pause(10);
      }
      throw new Error("timeout waiting for message; received: " + messages.map(x => x.type).join(","));
    },
    close: () => new Promise(resolve => {
      if (ws.readyState === WebSocket.CLOSED) return resolve();
      ws.once("close", resolve); ws.close();
    })
  };
}

test("LAB: HTTP health, config and static client", async t => {
  const app = createApp({ bridgesConfig: [] });
  const port = await app.listen(0, "127.0.0.1");
  t.after(() => app.close());
  const base = `http://127.0.0.1:${port}`;
  const health = await fetch(base + "/health");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok", rooms: 0, clients: 0 });
  const config = await fetch(base + "/config");
  assert.equal(config.status, 200);
  assert.ok((await config.json()).iceServers.length >= 1);
  const page = await fetch(base + "/");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  assert.match(await page.text(), /СИНГУЛЯР/);
});

test("LAB: two independent clients join, exchange messages and signal", async t => {
  const app = createApp({ bridgesConfig: [] });
  const port = await app.listen(0, "127.0.0.1");
  t.after(() => app.close());
  const a = peer(port), b = peer(port);
  t.after(async () => { await Promise.all([a.close(), b.close()]); });
  await Promise.all([a.open(), b.open()]);
  a.send({ type: "join", room: "LABROOM2026", name: "Лаборатория A" });
  const ja = await a.waitFor(m => m.type === "joined");
  b.send({ type: "join", room: "LABROOM2026", name: "Лаборатория B" });
  const jb = await b.waitFor(m => m.type === "joined");
  assert.equal(jb.peers.length, 1);
  a.send({ type: "chat", text: "LAB_MESSAGE_01" });
  assert.equal((await b.waitFor(m => m.type === "chat")).msg.text, "LAB_MESSAGE_01");
  b.send({ type: "signal", to: ja.id, payload: { type: "probe", nonce: "LAB_SIGNAL_02" } });
  assert.equal((await a.waitFor(m => m.type === "signal")).payload.nonce, "LAB_SIGNAL_02");
});

test("LAB: reconnection after transport loss restores room membership", async t => {
  const app = createApp({ bridgesConfig: [] });
  const port = await app.listen(0, "127.0.0.1");
  t.after(() => app.close());
  const a = peer(port), b = peer(port);
  t.after(async () => { await Promise.all([a.close(), b.close()]); });
  await Promise.all([a.open(), b.open()]);
  a.send({ type: "join", room: "RECONNECT26", name: "Узел A" });
  await a.waitFor(m => m.type === "joined");
  b.send({ type: "join", room: "RECONNECT26", name: "Узел B" });
  await b.waitFor(m => m.type === "joined");
  await b.close();
  assert.equal((await a.waitFor(m => m.type === "peer-left")).name, "Узел B");
  const b2 = peer(port);
  t.after(() => b2.close());
  await b2.open();
  b2.send({ type: "join", room: "RECONNECT26", name: "Узел B снова" });
  const restored = await b2.waitFor(m => m.type === "joined");
  assert.equal(restored.peers.length, 1);
  assert.equal(restored.peers[0].name, "Узел A");
});

test("LAB: TURN uses short-lived Coturn REST credentials, never the shared secret", async t => {
  const secret = "laboratory-only-turn-shared-secret";
  const app = createApp({ bridgesConfig: [], env: { PORT: "0", HOST: "127.0.0.1", STUN_URL: "stun:stun.example.test:3478", TURN_URL: "turn:turn.example.test:3478?transport=udp,turns:turn.example.test:5349", TURN_SECRET: secret } });
  const port = await app.listen(0, "127.0.0.1");
  t.after(() => app.close());
  const config = await (await fetch(`http://127.0.0.1:${port}/config`)).json();
  const turn = config.iceServers.find(x => x.urls.some(u => u.startsWith("turn:")));
  assert.ok(turn, "TURN server is advertised");
  // К28: регэксп-литерал был перебэкслэшнут (/^\\d+$/ — литеральный \d); цифрам хватает одного \d.
  assert.match(turn.username, /^\d+:singulyar$/);
  assert.ok(Number(turn.username.split(":")[0]) > Math.floor(Date.now()/1000));
  assert.equal(turn.credential, crypto.createHmac("sha1", secret).update(turn.username).digest("base64"));
  assert.equal(JSON.stringify(config).includes(secret), false, "shared secret is never returned to browsers");
  assert.equal(turn.urls.length, 2, "UDP and TLS/TCP TURN endpoints are both exposed");
});
