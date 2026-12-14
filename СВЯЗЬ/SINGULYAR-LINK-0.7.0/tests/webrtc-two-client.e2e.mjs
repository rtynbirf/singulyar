import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { RTCPeerConnection } from "werift";
import { createApp } from "../server/index.mjs";

const ROOM = "RTC202612";
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function client(port) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const inbox = [];
  ws.on("message", data => inbox.push(JSON.parse(data.toString())));
  return {
    ws, inbox,
    open: () => new Promise((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); }),
    send: value => ws.send(JSON.stringify(value)),
    until: async (predicate, timeout = 5000) => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        const value = inbox.find(predicate);
        if (value) return value;
        await wait(10);
      }
      throw new Error("WebSocket event timeout: " + JSON.stringify(inbox.map(x => x.type)));
    }
  };
}
async function closePeer(pc) {
  try { await pc.close(); } catch {}
}

test("two real WebRTC peers signal over two WebSockets; data channel, simultaneous close and durable restart", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-webrtc-e2e-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ledgerPath = path.join(dir, "room-evidence.jsonl");
  const env = { ROOM_EVIDENCE_LEDGER_PATH: ledgerPath };
  let app = createApp({ bridgesConfig: [], env });
  let port = await app.listen(0, "127.0.0.1");
  const a = client(port), b = client(port);
  const pcA = new RTCPeerConnection({ iceServers: [] });
  const pcB = new RTCPeerConnection({ iceServers: [] });
  t.after(async () => { await closePeer(pcA); await closePeer(pcB); try { a.ws.close(); b.ws.close(); } catch {} if (app) await app.close(); });
  await Promise.all([a.open(), b.open()]);
  a.send({ type: "join", room: ROOM, name: "RTC-A" });
  const ja = await a.until(x => x.type === "joined");
  b.send({ type: "join", room: ROOM, name: "RTC-B" });
  const jb = await b.until(x => x.type === "joined");

  a.send({ type: "webrtc:call", to: jb.id });
  const started = await a.until(x => x.type === "webrtc:call-started");
  const incoming = await b.until(x => x.type === "webrtc:incoming");
  const callId = started.call.logicalCallId;
  assert.equal(incoming.call.logicalCallId, callId);
  assert.notEqual(callId, started.call.sessionId);

  let resolveChannel;
  const channelReady = new Promise(resolve => { resolveChannel = resolve; });
  let resolveMessage;
  const messageReceived = new Promise(resolve => { resolveMessage = resolve; });
  pcB.ondatachannel.subscribe(({ channel }) => {
    channel.onmessage = event => resolveMessage(event.data);
    if (channel.readyState === "open") resolveChannel(channel);
    else channel.onopen = () => resolveChannel(channel);
  });
  const dataChannel = pcA.createDataChannel("human-communicator");
  const offer = await pcA.createOffer();
  await pcA.setLocalDescription(offer);
  const offerCandidates = pcA.localDescription.sdp.split(/\r?\n/).filter(x => x.startsWith("a=candidate:"));
  const offerSdp = pcA.localDescription.sdp.split(/\r?\n/).filter(x => !x.startsWith("a=candidate:") && x !== "a=end-of-candidates").join("\r\n");
  a.send({ type: "webrtc:offer", logicalCallId: callId, data: { type: "offer", sdp: offerSdp } });
  const receivedOffer = await b.until(x => x.type === "webrtc:offer" && x.logicalCallId === callId);
  await pcB.setRemoteDescription(receivedOffer.data);
  for (const line of offerCandidates) {
    const data = { candidate: line.slice(2), sdpMid: "0", sdpMLineIndex: 0 };
    a.send({ type: "webrtc:ice", logicalCallId: callId, data });
    const candidate = await b.until(x => x.type === "webrtc:ice" && x.logicalCallId === callId && x.data?.candidate === data.candidate);
    await pcB.addIceCandidate(candidate.data);
  }

  const answer = await pcB.createAnswer();
  await pcB.setLocalDescription(answer);
  const answerCandidates = pcB.localDescription.sdp.split(/\r?\n/).filter(x => x.startsWith("a=candidate:"));
  const answerSdp = pcB.localDescription.sdp.split(/\r?\n/).filter(x => !x.startsWith("a=candidate:") && x !== "a=end-of-candidates").join("\r\n");
  b.send({ type: "webrtc:answer", logicalCallId: callId, data: { type: "answer", sdp: answerSdp } });
  const receivedAnswer = await a.until(x => x.type === "webrtc:answer" && x.logicalCallId === callId);
  await pcA.setRemoteDescription(receivedAnswer.data);
  for (const line of answerCandidates) {
    const data = { candidate: line.slice(2), sdpMid: "0", sdpMLineIndex: 0 };
    b.send({ type: "webrtc:ice", logicalCallId: callId, data });
    const candidate = await a.until(x => x.type === "webrtc:ice" && x.logicalCallId === callId && x.data?.candidate === data.candidate);
    await pcA.addIceCandidate(candidate.data);
  }

  await Promise.race([channelReady, wait(15000).then(() => { throw new Error("WebRTC data channel did not open"); })]);
  dataChannel.send("communicator-e2e-payload");
  assert.equal(await Promise.race([messageReceived, wait(5000).then(() => { throw new Error("peer data was not delivered"); })]), "communicator-e2e-payload");
  a.send({ type: "webrtc:connected", logicalCallId: callId });
  b.send({ type: "webrtc:connected", logicalCallId: callId });
  await wait(100);

  // Both endpoints race to end the same logical call. Exactly one terminal
  // event may be committed, regardless of which WebSocket message wins.
  a.send({ type: "webrtc:end", logicalCallId: callId, reason: "simultaneous-close-A" });
  b.send({ type: "webrtc:end", logicalCallId: callId, reason: "simultaneous-close-B" });
  await wait(150);
  const firstEvidence = app.webRTCCalls.replay(ROOM);
  assert.equal(firstEvidence.filter(x => x.logicalCallId === callId && x.status === "CALL_ENDED").length, 1);
  assert.ok(firstEvidence.some(x => x.logicalCallId === callId && x.status === "SIGNAL_OFFER"));
  assert.ok(firstEvidence.some(x => x.logicalCallId === callId && x.status === "SIGNAL_ANSWER"));
  assert.ok(firstEvidence.some(x => x.logicalCallId === callId && x.status === "SIGNAL_ICE_CANDIDATE"));
  assert.ok(!firstEvidence.some(x => ["HUMAN_ACKNOWLEDGED", "HUMAN_UNDERSTOOD"].includes(x.status)));

  dataChannel.close();
  await closePeer(pcA); await closePeer(pcB);
  a.ws.close(); b.ws.close();
  await app.close();

  // A fresh server process-equivalent reopens the same durable journal.
  app = createApp({ bridgesConfig: [], env });
  port = await app.listen(0, "127.0.0.1");
  const restoredClient = client(port);
  await restoredClient.open();
  restoredClient.send({ type: "join", room: ROOM, name: "Recovery-check" });
  const restoredJoin = await restoredClient.until(x => x.type === "joined");
  const restored = restoredJoin.evidence.filter(x => x.logicalCallId === callId);
  assert.deepEqual(restored.map(x => x.status), firstEvidence.filter(x => x.logicalCallId === callId).map(x => x.status));
  assert.equal(restored.filter(x => x.status === "CALL_ENDED").length, 1);
  assert.ok(restored.some(x => x.status === "SIGNAL_ICE_CANDIDATE"));
  restoredClient.ws.close();
  await app.close();
  app = null;
  assert.ok(ja.id && jb.id);
});
