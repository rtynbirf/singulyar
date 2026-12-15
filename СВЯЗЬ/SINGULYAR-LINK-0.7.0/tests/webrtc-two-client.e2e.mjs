import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import { RTCPeerConnection, MediaStreamTrack } from "werift";

const ROOM = "RTC202612";
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const fixture = fileURLToPath(new URL("./fixtures/webrtc-relay-process.mjs", import.meta.url));
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function startRelay(port, ledgerPath) {
  const child = spawn(process.execPath, [fixture], {
    env: { ...process.env, PORT: String(port), ROOM_EVIDENCE_LEDGER_PATH: ledgerPath },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let output = "";
  let errors = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { errors += chunk; });
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const line = output.split(/\r?\n/).find(value => value.includes('"ready":true'));
    if (line) return child;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error("Relay exited during startup: " + errors);
    await wait(20);
  }
  child.kill("SIGKILL");
  throw new Error("Relay startup timeout: " + errors);
}
async function exited(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => child.once("exit", resolve));
}
function readJournal(filePath) {
  return fs.readFileSync(filePath, "utf8").trim().split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
}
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
  const port = await freePort();
  let relay = await startRelay(port, ledgerPath);
  const a = client(port), b = client(port);
  const pcA = new RTCPeerConnection({ iceServers: [] });
  const pcB = new RTCPeerConnection({ iceServers: [] });
  const audioSourceA = new MediaStreamTrack({ kind: "audio" });
  const audioSourceB = new MediaStreamTrack({ kind: "audio" });
  pcA.addTrack(audioSourceA);
  pcB.addTrack(audioSourceB);
  let resolveAudioA, resolveAudioB;
  const audioReceivedA = new Promise(resolve => { resolveAudioA = resolve; });
  const audioReceivedB = new Promise(resolve => { resolveAudioB = resolve; });
  // werift: PC.onTrack эмитит сам MediaStreamTrack (не RTCTrackEvent-обёртку).
  pcB.onTrack.subscribe((track) => {
    if (track.kind === "audio") track.onReceiveRtp.subscribe(packet => resolveAudioA(packet));
  });
  pcA.onTrack.subscribe((track) => {
    if (track.kind === "audio") track.onReceiveRtp.subscribe(packet => resolveAudioB(packet));
  });
  t.after(async () => {
    await closePeer(pcA); await closePeer(pcB);
    try { a.ws.close(); b.ws.close(); } catch {}
    if (relay && relay.exitCode === null && relay.signalCode === null) { relay.kill("SIGTERM"); await exited(relay); }
  });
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
  // werift: onDataChannel эмитит сам RTCDataChannel.
  pcB.onDataChannel.subscribe((channel) => {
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
  // Feed deterministic 20 ms Opus silence frames into the local audio track.
  // werift packetizes them as SRTP over the negotiated peer connection.
  for (let sequence = 0; sequence < 5; sequence++) {
    const makeOpusSilenceRtp = ssrc => {
      const header = Buffer.alloc(12);
      header[0] = 0x80;
      header[1] = 111;
      header.writeUInt16BE(sequence, 2);
      header.writeUInt32BE(sequence * 960, 4);
      header.writeUInt32BE(ssrc, 8);
      return Buffer.concat([header, Buffer.from([0xf8, 0xff, 0xfe])]);
    };
    audioSourceA.writeRtp(makeOpusSilenceRtp(0x51a7cafe));
    audioSourceB.writeRtp(makeOpusSilenceRtp(0x51a7caff));
    await wait(20);
  }
  const [receivedAudioPacketA, receivedAudioPacketB] = await Promise.all([
    Promise.race([audioReceivedA, wait(5000).then(() => { throw new Error("RTP audio A-to-B was not received"); })]),
    Promise.race([audioReceivedB, wait(5000).then(() => { throw new Error("RTP audio B-to-A was not received"); })])
  ]);
  assert.ok(receivedAudioPacketA.payload.length > 0, "peer B must receive non-empty RTP audio");
  assert.ok(receivedAudioPacketB.payload.length > 0, "peer A must receive non-empty RTP audio");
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
  const firstEvidence = readJournal(ledgerPath).filter(event => event.type === "call-evidence").map(event => event.payload);
  assert.equal(firstEvidence.filter(x => x.logicalCallId === callId && x.status === "CALL_ENDED").length, 1);
  assert.ok(firstEvidence.some(x => x.logicalCallId === callId && x.status === "SIGNAL_OFFER"));
  assert.ok(firstEvidence.some(x => x.logicalCallId === callId && x.status === "SIGNAL_ANSWER"));
  assert.ok(firstEvidence.some(x => x.logicalCallId === callId && x.status === "SIGNAL_ICE_CANDIDATE"));
  assert.ok(!firstEvidence.some(x => ["HUMAN_ACKNOWLEDGED", "HUMAN_UNDERSTOOD"].includes(x.status)));

  dataChannel.close();
  await closePeer(pcA); await closePeer(pcB);
  a.ws.close(); b.ws.close();
  const beforeCrash = fs.readFileSync(ledgerPath);
  relay.kill("SIGKILL");
  await exited(relay);
  relay = await startRelay(port, ledgerPath);

  // A genuinely new OS process reopens the same durable journal after SIGKILL.
  const restoredClient = client(port);
  await restoredClient.open();
  restoredClient.send({ type: "join", room: ROOM, name: "Recovery-check" });
  const restoredJoin = await restoredClient.until(x => x.type === "joined");
  const restored = restoredJoin.evidence.filter(x => x.logicalCallId === callId);
  const afterRestart = fs.readFileSync(ledgerPath);
  assert.deepEqual(afterRestart, beforeCrash, "SIGKILL recovery must not rewrite or lose journal bytes");
  assert.deepEqual(restored.map(x => x.status), firstEvidence.filter(x => x.logicalCallId === callId).map(x => x.status));
  assert.equal(restored.filter(x => x.status === "CALL_ENDED").length, 1);
  assert.ok(restored.some(x => x.status === "SIGNAL_ICE_CANDIDATE"));
  restoredClient.ws.close();
  restoredClient.ws.close();
  relay.kill("SIGTERM");
  await exited(relay);
  relay = null;
  assert.ok(ja.id && jb.id);
});
