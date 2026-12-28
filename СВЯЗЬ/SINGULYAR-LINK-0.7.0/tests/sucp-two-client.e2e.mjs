import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { createApp } from "../server/index.mjs";

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const timeoutMs = 3000;

function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const inbox = [];
  ws.on("message", data => inbox.push(JSON.parse(data.toString())));
  return {
    ws,
    inbox,
    open: () => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("WebSocket open timeout")), timeoutMs);
      ws.once("open", () => { clearTimeout(timer); resolve(); });
      ws.once("error", error => { clearTimeout(timer); reject(error); });
    }),
    send: message => ws.send(JSON.stringify(message)),
    until: async predicate => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        const message = inbox.find(predicate);
        if (message) return message;
        await wait(10);
      }
      throw new Error("message timeout; inbox=" + JSON.stringify(inbox.map(message => message.type)));
    }
  };
}

const app = createApp({ bridgesConfig: [] });
const port = await app.listen(0, "127.0.0.1");
const a = client(port);
const b = client(port);
const isolated = client(port);
let cleaned = false;

async function cleanup() {
  if (cleaned) return;
  cleaned = true;
  for (const peer of [a, b, isolated]) {
    if (peer.ws.readyState === WebSocket.OPEN || peer.ws.readyState === WebSocket.CONNECTING) {
      peer.ws.close();
    }
  }
  await app.close();
}

try {
  await Promise.all([a.open(), b.open(), isolated.open()]);

  a.send({ type: "join", room: "SUCP-RTC-ROOM-A", name: "RTC-A" });
  const joinedA = await a.until(message => message.type === "joined");
  assert.equal(joinedA.peers.length, 0);

  b.send({ type: "join", room: "SUCP-RTC-ROOM-A", name: "RTC-B" });
  const joinedB = await b.until(message => message.type === "joined");
  assert.equal(joinedB.peers.length, 1);
  const peerJoinedA = await a.until(message => message.type === "peer-joined");
  assert.equal(peerJoinedA.peer.id, joinedB.id);

  isolated.send({ type: "join", room: "SUCP-RTC-ROOM-B", name: "ISOLATED" });
  const joinedIsolated = await isolated.until(message => message.type === "joined");
  assert.equal(joinedIsolated.peers.length, 0);

  const offerPayload = {
    sucpRtc: {
      kind: "offer",
      description: { type: "offer", sdp: "sucp-two-client-offer" }
    }
  };
  a.send({ type: "signal", to: joinedB.id, payload: offerPayload });
  const offer = await b.until(message => message.type === "signal" && message.payload?.sucpRtc?.kind === "offer");
  assert.equal(offer.from, joinedA.id, "offer must preserve the initiating peer identity");
  assert.deepEqual(offer.payload, offerPayload);

  const answerPayload = {
    sucpRtc: {
      kind: "answer",
      description: { type: "answer", sdp: "sucp-two-client-answer" }
    }
  };
  b.send({ type: "signal", to: joinedA.id, payload: answerPayload });
  const answer = await a.until(message => message.type === "signal" && message.payload?.sucpRtc?.kind === "answer");
  assert.equal(answer.from, joinedB.id, "answer must preserve the responding peer identity");
  assert.deepEqual(answer.payload, answerPayload);

  // A target in another room is not present in the sender's room member map.
  a.send({ type: "signal", to: joinedIsolated.id, payload: offerPayload });
  await wait(120);
  assert.equal(
    isolated.inbox.filter(message => message.type === "signal").length,
    0,
    "WebRTC signaling must not cross room boundaries"
  );

  console.log("SUCP two-client LINK/Relay integration: PASS");
} finally {
  await cleanup();
}
