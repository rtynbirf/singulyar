// SUCP integration: two isolated browser profiles against the real LINK server.
// Run from this directory: node tests/sucp-two-client.e2e.mjs
// Requires Playwright to be installed and its Chromium browser available.
import { createRequire } from "node:module";
import { createApp } from "../server/index.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_PATH || "playwright");
const engine = process.env.SG_ENGINE || "chromium";
const identityWaitTimeout = engine === "webkit" ? 30000 : 15000;
const browser = await pw[engine].launch({ headless: true });
const mailboxDir = fs.mkdtempSync(path.join(os.tmpdir(), "singulyar-link-durable-e2e-"));
const mailboxPath = path.join(mailboxDir, "mailbox.json");
const mailboxKey = Buffer.alloc(32, 41).toString("base64");
const appOptions = { bridgesConfig: [], sucpStorePath: mailboxPath, env: { NODE_ENV: "production", SUCP_STORE_KEY: mailboxKey, STUN_URL: "stun:127.0.0.1:9" } };
let app = createApp(appOptions);
let port;
const contexts = [];
const check = (condition, message) => { if (!condition) throw new Error("FAIL: " + message); console.log("PASS: " + message); };
const waitFor = async (page, predicate, message, timeout=15000, arg=null) => {
  try {
    await page.waitForFunction(predicate, arg, { timeout });
  } catch (error) {
    const state = await page.evaluate(() => ({
      url: location.href,
      readyState: document.readyState,
      hasSUCP: !!window.__singulyarSUCP,
      hasFingerprint: !!window.__singulyarSUCP?.fingerprint,
      hasLinkId: !!window.__singulyarSUCP?.linkId
    })).catch(() => ({ diagnostics: "page evaluation unavailable" }));
    throw new Error(`${message}; browser state=${JSON.stringify(state)}; ${error.message}`);
  }
  console.log("PASS: " + message);
};
try {
  port = await app.listen(0, "127.0.0.1");
  const base = `http://127.0.0.1:${port}`;
  async function isolatedPage(name) {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    // Host candidates are sufficient for two local browser contexts; remove public STUN
    // so the test is deterministic and does not depend on third-party infrastructure.
    await page.route("**/config", route => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({ iceServers: [] })
    }));
    page.on("pageerror", error => console.error("PAGE ERROR", name, error.message));
    page.on("console", message => { if (message.type() === "error") console.error("PAGE CONSOLE ERROR", name, message.text()); });
    page.on("requestfailed", request => console.error("REQUEST FAILED", name, request.url(), request.failure()?.errorText));
    await page.goto(base);
    return page;
  }

  // Create a real LINK room using the same UI flow as the production client.
  const alice = await isolatedPage("alice");
  await alice.fill("#title", "SUCP Integration");
  await alice.click("#btnCreate");
  await alice.fill("#name", "SUCP Alice");
  await alice.click("#btnJoin");
  await alice.waitForSelector("#view-room:not(.hidden)");
  await waitFor(alice, () => !!window.__singulyarSUCP?.fingerprint && !!window.__singulyarSUCP?.linkId, "Alice SUCP identity and LINK route initialized", identityWaitTimeout);

  const invite = await alice.evaluate(() => location.href);
  check(/[?&]r=[A-Z0-9]{10}/.test(invite), "real LINK invite URL generated");
  const bob = await isolatedPage("bob");
  await bob.goto(invite);
  await bob.fill("#name", "SUCP Bob");
  await bob.click("#btnJoin");
  await bob.waitForSelector("#view-room:not(.hidden)");
  await waitFor(bob, () => !!window.__singulyarSUCP?.fingerprint && !!window.__singulyarSUCP?.linkId, "Bob SUCP identity and LINK route initialized", identityWaitTimeout);

  // Verify that IndexedDB structured-clones the hardened private CryptoKeys
  // and that persisted identity material is no longer exportable as JWK.
  for (const [page, label] of [[alice, "Alice"], [bob, "Bob"]]) {
    const keyState = await page.evaluate(async () => {
      const identity = await window.__singulyarSUCP.vault.get("identity:local");
      return {
        ecdhExtractable: identity?.privateKey?.extractable,
        signingExtractable: identity?.signingPrivateKey?.extractable,
        ecdhType: identity?.privateKey?.type,
        signingType: identity?.signingPrivateKey?.type
      };
    });
    check(keyState.ecdhType === "private" && keyState.ecdhExtractable === false,
      label + " ECDH identity private key is persisted as non-extractable CryptoKey");
    check(keyState.signingType === "private" && keyState.signingExtractable === false,
      label + " Ed25519 identity private key is persisted as non-extractable CryptoKey");
  }

  // Each context has its own browser storage, device identity and IndexedDB.
  const identities = await Promise.all([alice,bob].map(p => p.evaluate(() => ({
    account: window.__singulyarSUCP.account,
    device: window.__singulyarSUCP.device,
    fingerprint: window.__singulyarSUCP.fingerprint
  }))));
  check(identities[0].device !== identities[1].device, "isolated clients have independent device identities");
  await waitFor(alice, () => window.__singulyarSUCP.peers.size === 1, "Alice discovers Bob through LINK signaling/relay");
  await waitFor(bob, () => window.__singulyarSUCP.peers.size === 1, "Bob discovers Alice through LINK signaling/relay");

  // Human-verifiable fingerprint pinning starts the authenticated handshake.
  await alice.fill("#sucpCompare", identities[1].fingerprint);
  await alice.click("#sucpVerify");
  await bob.fill("#sucpCompare", identities[0].fingerprint);
  await bob.click("#sucpVerify");
  await waitFor(alice, () => window.__singulyarSUCP.sessions.size === 1, "Alice activates session only after FINISH_ACK");
  await waitFor(bob, () => window.__singulyarSUCP.sessions.size === 1, "Bob activates authenticated session");

  // Instrument the production event path without replacing its implementation.
  for (const page of [alice, bob]) await page.evaluate(() => {
    const client = window.__singulyarSUCP;
    client.__e2eSent = [];
    client.__e2eReceived = [];
    const transmit = client.transmitEnvelope.bind(client);
    client.transmitEnvelope = (envelope, peer) => {
      client.__e2eSent.push(envelope.event_id);
      return transmit(envelope, peer);
    };
    const receive = client.receive.bind(client);
    client.receive = async (envelope, cursor) => {
      if (envelope?.event_type === "message") client.__e2eReceived.push(envelope.event_id);
      return receive(envelope, cursor);
    };
  });

  // Require a real negotiated WebRTC DataChannel before testing transport fallback.
  const waitForChannel = async (page, label) => {
    try {
      await waitFor(page, () => [...window.__singulyarSUCP.rtc.values()].some(s => s.channel?.readyState === "open"),
        label, 20000);
    } catch (error) {
      const state = await page.evaluate(() => [...window.__singulyarSUCP.rtc.entries()].map(([device,s]) => ({
        device, channelState:s.channel?.readyState || null,
        connectionState:s.pc.connectionState, iceConnectionState:s.pc.iceConnectionState,
        iceGatheringState:s.pc.iceGatheringState, signalingState:s.pc.signalingState,
        localDescription:s.pc.localDescription?.type || null,
        remoteDescription:s.pc.remoteDescription?.type || null,
        localCandidates:s.pc.localDescription?.sdp?.split("\\n").filter(x=>x.startsWith("a=candidate:")).length || 0,
        remoteCandidates:s.pc.remoteDescription?.sdp?.split("\\n").filter(x=>x.startsWith("a=candidate:")).length || 0
      })));
      console.error("WEBRTC CHANNEL DIAGNOSTICS", label, JSON.stringify(state));
      throw error;
    }
  };
  const requireP2P = process.env.SUCP_REQUIRE_P2P !== "0";
  if (requireP2P) {
    await waitForChannel(alice, "Alice has an open WebRTC DataChannel");
    await waitForChannel(bob, "Bob has an open WebRTC DataChannel");
  } else {
    await waitFor(alice, () => window.__singulyarSUCP.rtc.size === 1,
      "WebKit creates the WebRTC peer state; Relay remains available when ICE is unavailable");
    check(await alice.evaluate(() => window.__singulyarSUCP.transport === "relay"),
      "WebKit uses authenticated Relay when no DataChannel can be established");
  }

  // Exercise the real media path with synthetic local tracks (no physical
  // camera/microphone required in CI). Both peers add tracks before the
  // deterministic offerer performs the single renegotiation.
  if (requireP2P) {
    for (const page of [alice, bob]) await page.evaluate(() => {
      const canvas=document.createElement("canvas");
      canvas.width=320;canvas.height=180;
      const ctx=canvas.getContext("2d");
      let frame=0;
      const draw=()=>{ctx.fillStyle=frame++%2?"#245":"#824";ctx.fillRect(0,0,320,180);};
      draw();
      const video=canvas.captureStream(15).getVideoTracks()[0];
      const audioContext=new AudioContext();
      const oscillator=audioContext.createOscillator();
      const gain=audioContext.createGain();
      const destination=audioContext.createMediaStreamDestination();
      gain.gain.value=0.015;oscillator.connect(gain);gain.connect(destination);oscillator.start();
      const audio=destination.stream.getAudioTracks()[0];
      const stream=new MediaStream([video,audio]);
      navigator.mediaDevices.getUserMedia=async()=>stream;
      window.__sucpSyntheticMedia={stream,canvas,audioContext,oscillator};
      window.__sucpRemoteKinds=[];
      window.addEventListener("sucp:remote-track",event=>{
        window.__sucpRemoteKinds.push(event.detail.track.kind);
      });
    });
    const devices=await Promise.all([alice,bob].map(page=>
      page.evaluate(()=>[...window.__singulyarSUCP.peers.values()].find(peer=>peer.verified)?.device)
    ));
    const pages=[alice,bob];
    // Acquire both streams first, but only the deterministic offerer installs
    // senders before creating SDP. The answerer must attach tracks after applying
    // the incoming offer so addTrack() reuses its recvonly video m-line.
    await Promise.all(pages.map((page,index)=>page.evaluate(async device=>{
      const client=window.__singulyarSUCP;
      const stream=await navigator.mediaDevices.getUserMedia({audio:true,video:true});
      client.mediaStreams.set(device,stream);
      if(!client.rtc.get(device))throw new Error("P2P state missing before media negotiation");
    },devices[index])));
    const localDevices=await Promise.all(pages.map(page=>page.evaluate(()=>window.__singulyarSUCP.device)));
    const initiatorIndex=localDevices[0].localeCompare(localDevices[1])<0?0:1;
    const responderIndex=1-initiatorIndex;
    const initiatorSenders=await pages[initiatorIndex].evaluate(device=>{
      const client=window.__singulyarSUCP,state=client.rtc.get(device);
      client.attachLocalMedia(state);
      return state.pc.getTransceivers().map(t=>({kind:t.sender.track?.kind,direction:t.direction}));
    },devices[initiatorIndex]);
    check(initiatorSenders.some(item=>item.kind==="video"&&item.direction==="sendrecv"),
      (initiatorIndex?"Bob":"Alice")+" has a bidirectional local video sender before SDP offer");
    const responderPreOffer=await pages[responderIndex].evaluate(device=>{
      const state=window.__singulyarSUCP.rtc.get(device);
      return state.pc.getSenders().some(sender=>sender.track?.kind==="video");
    },devices[responderIndex]);
    check(!responderPreOffer,"answerer defers local video attachment until remote SDP creates the video m-line");
    await pages[initiatorIndex].evaluate(async device=>{
      const client=window.__singulyarSUCP,state=client.rtc.get(device);
      state.mediaNegotiationPending=true;
      await client.negotiateMedia(state);
      return true;
    },devices[initiatorIndex]);
    for(const [index,page] of pages.entries()){
      try{
        await waitFor(page,()=>["audio","video"].every(kind=>window.__sucpRemoteKinds.includes(kind)),
          (index?"Bob":"Alice")+" receives remote audio and video tracks",20000);
        await waitFor(page,device=>{
          const state=window.__singulyarSUCP.rtc.get(device);
          return state?.pc.signalingState==="stable" &&
            state.pc.getTransceivers().some(t=>t.sender.track?.kind==="video"&&t.currentDirection==="sendrecv");
        },(index?"Bob":"Alice")+" completes bidirectional video offer/answer negotiation",15000,devices[index]);
        const negotiated=await page.evaluate(device=>{
          const state=window.__singulyarSUCP.rtc.get(device);
          return state.pc.getTransceivers().filter(t=>t.sender.track?.kind==="video")
            .map(t=>({direction:t.direction,currentDirection:t.currentDirection}));
        },devices[index]);
        check(negotiated.some(t=>t.direction==="sendrecv"&&t.currentDirection==="sendrecv"),
          (index?"Bob":"Alice")+" negotiated video sendrecv in both SDP directions");
      }catch(error){
        const diagnostics=await page.evaluate(device=>{
          const client=window.__singulyarSUCP,state=client.rtc.get(device);
          return {remoteKinds:window.__sucpRemoteKinds,signalingState:state?.pc.signalingState,
            connectionState:state?.pc.connectionState,localTracks:state?.pc.getSenders().map(sender=>sender.track?.kind||null),
            transceivers:state?.pc.getTransceivers().map(t=>({mid:t.mid,direction:t.direction,currentDirection:t.currentDirection,sender:t.sender.track?.kind,receiver:t.receiver.track?.kind})),
            localSdp:state?.pc.localDescription?.sdp,remoteSdp:state?.pc.remoteDescription?.sdp};
        },devices[index]);
        throw new Error(error.message+"; media diagnostics: "+JSON.stringify(diagnostics));
      }
    }
    for (const [index,page] of [alice,bob].entries()) {
      const quality=await page.evaluate(async device=>{
        const client=window.__singulyarSUCP;
        const state=client.rtc.get(device);
        const sender=state?.mediaSenders?.get("video");
        if(!sender)return null;
        const before=sender.getParameters().encodings?.length||0;
        await client.adaptMediaQuality(device,"low");
        const after=sender.getParameters();
        return {encodings:before,bitrate:after.encodings?.[0]?.maxBitrate||0};
      },devices[index]);
      check(!!quality&&quality.encodings>=1&&quality.bitrate===180000,
        (index?"Bob":"Alice")+" applies adaptive video bitrate to its negotiated sender");
    }
    console.log("PASS: bidirectional synthetic audio/video, simulcast-capable sender and bitrate adaptation");
    for (const page of [alice,bob]) await page.evaluate(()=>{
      const media=window.__sucpSyntheticMedia;
      if(media){media.oscillator.stop();media.audioContext.close();for(const track of media.stream.getTracks())track.stop();}
      const peer=[...window.__singulyarSUCP.peers.values()].find(item=>item.verified);
      if(peer)window.__singulyarSUCP.stopMedia(peer.device);
    });
  }

  // Use the production send form; the envelope is routed through LINK SUCP relay.
  const payload = "SUCP-E2E-" + crypto.randomUUID();
  await alice.fill("#sucpText", payload);
  await alice.locator("#sucpForm button[type=submit]").click();
  await bob.waitForFunction(value => document.querySelector("#sucpMessages")?.textContent.includes(value), payload, { timeout: 15000 });
  console.log("PASS: Bob decrypts Alice's SUCP message");
  const firstEventId = await alice.evaluate(() => window.__singulyarSUCP.__e2eSent.at(-1));
  await bob.waitForFunction(id => window.__singulyarSUCP.__e2eReceived.includes(id), firstEventId, { timeout: 10000 });
  await alice.waitForFunction(id => window.__singulyarSUCP.vault.get("receipt:"+id).then(Boolean), firstEventId, {timeout:10000});
  const senderOutboxAfterReceipt=await alice.evaluate(id=>window.__singulyarSUCP.vault.get("outbox:"+id),firstEventId);
  check(firstEventId && !senderOutboxAfterReceipt, "sender clears its durable local outbox only after encrypted recipient receipt");
  console.log("PASS: receiver recorded the identical event_id and sender verified delivery receipt");

  // Fault injection: close the real DataChannel, then send through the same production path.
  const hadOpenChannel = await alice.evaluate(() => {
    const state = [...window.__singulyarSUCP.rtc.values()].find(s => s.channel?.readyState === "open");
    if (!state) return false;
    state.channel.close();
    return true;
  });
  if (hadOpenChannel) {
    await waitFor(alice, () => window.__singulyarSUCP.transport === "relay", "P2P failure switches sender to Relay");
  } else {
    check(await alice.evaluate(() => window.__singulyarSUCP.transport === "relay"),
      "Relay remains the active transport when browser ICE cannot establish P2P");
  }
  const fallbackPayload = "SUCP-RELAY-FALLBACK-" + crypto.randomUUID();
  await alice.fill("#sucpText", fallbackPayload);
  await alice.locator("#sucpForm button[type=submit]").click();
  try {
    await bob.waitForFunction(value => document.querySelector("#sucpMessages")?.textContent.includes(value), fallbackPayload, { timeout: 15000 });
  } catch (error) {
    const diagnostics = await Promise.all([alice,bob].map(async (page, index) => ({
      client: index ? "bob" : "alice",
      status: await page.locator("#sucpStatus").textContent().catch(() => "unavailable"),
      transport: await page.evaluate(() => window.__singulyarSUCP?.transport),
      wsState: await page.evaluate(() => window.__singulyarSUCP?.ws?.readyState),
      received: await page.evaluate(() => window.__singulyarSUCP?.__e2eReceived || []),
      sent: await page.evaluate(() => window.__singulyarSUCP?.__e2eSent || [])
    })));
    const relaySnapshot = app.sucp.sync(await alice.evaluate(() => window.__singulyarSUCP.conversationId), 0, 100);
    console.error("RELAY FALLBACK DIAGNOSTICS", JSON.stringify({ diagnostics, relayEventIds: relaySnapshot.map(x => x.envelope.event_id), relayHasFallback: relaySnapshot.some(x => x.envelope.event_type === "message" && x.envelope.event_id === (diagnostics[0].sent.at(-1))) }));
    throw error;
  }
  const fallbackEventId = await alice.evaluate(() => window.__singulyarSUCP.__e2eSent.at(-1));
  await bob.waitForFunction(id => window.__singulyarSUCP.__e2eReceived.includes(id), fallbackEventId, { timeout: 10000 });
  check(fallbackEventId !== firstEventId, "fallback delivery uses a distinct event_id");
  console.log("PASS: Relay fallback delivered the event exactly once by event_id");

  // Recovery gate: after the forced close, both endpoints must negotiate a NEW
  // DataChannel. Replaying the same authenticated envelope over that channel
  // must be deduplicated by the receiver's persistent inbox/replay ledger.
  if (hadOpenChannel && requireP2P) {
    await waitForChannel(alice, "Alice automatically re-establishes P2P after Relay fallback");
    await waitForChannel(bob, "Bob automatically re-establishes P2P after Relay fallback");
    const replayEnvelope = await alice.evaluate(async id => (await window.__singulyarSUCP.vault.get("outbox:"+id))?.envelope, fallbackEventId);
    check(!!replayEnvelope, "sender retained the unacknowledged logical envelope across P2P loss");
    await alice.evaluate(envelope => {
      const peer=[...window.__singulyarSUCP.peers.values()].find(p=>p.verified);
      const state=window.__singulyarSUCP.rtc.get(peer.device);
      state.channel.send(JSON.stringify({kind:"envelope",envelope}));
    }, replayEnvelope);
    await bob.waitForFunction(id => window.__singulyarSUCP.vault.get("inbox:"+id).then(Boolean), fallbackEventId, {timeout:10000});
    const replayCount=await bob.locator("#sucpMessages p").evaluateAll((nodes,value)=>nodes.filter(node=>node.textContent.includes(value)).length,fallbackPayload);
    const replayInbox=await bob.evaluate(id=>window.__singulyarSUCP.vault.get("inbox:"+id),fallbackEventId);
    check(replayCount===1 && replayInbox?.envelope?.event_id===fallbackEventId,
      "same event_id replayed after P2P recovery is durably deduplicated before ACK");
    console.log("PASS: P2P recovered and replay ledger prevented a second application");
  }

  // WP03: ICE restart and network handover over REAL candidate pairs.
  // The selected candidate pair is read from getStats() and the transport is
  // labeled honestly (P2P host/srflx vs RELAY) — results are reported
  // separately, never merged. Each helper resolves the page's own rtc state
  // (the map is keyed by the PEER device, which differs per side).
  const openState = page => page.evaluate(() => {
    const state = [...window.__singulyarSUCP.rtc.values()].find(s => s.channel?.readyState === "open");
    if (!state) return null;
    return { device: state.peer.device, channelOpen: true };
  });
  const selectedPair = page => page.evaluate(async () => {
    const state = [...window.__singulyarSUCP.rtc.values()].find(s => s.channel?.readyState === "open" || s.pc.connectionState !== "closed");
    if (!state) return { mode: "NO-STATE", pair: null };
    const entries = {};
    (await state.pc.getStats()).forEach(report => { entries[report.id] = report; });
    let pair = null;
    for (const report of Object.values(entries)) {
      if (report.type === "transport" && report.selectedCandidatePairId) pair = entries[report.selectedCandidatePairId];
      if (report.type === "candidate-pair" && (report.selected || report.nominated) && report.state === "succeeded") pair = report;
    }
    if (!pair) return { mode: "UNKNOWN", pair: null };
    const local = entries[pair.localCandidateId], remote = entries[pair.remoteCandidateId];
    const relay = local?.candidateType === "relay" || remote?.candidateType === "relay";
    return { mode: relay ? "RELAY" : "P2P", pair: `${local?.candidateType}/${remote?.candidateType}` };
  });
  const roundTripOverP2P = async (label) => {
    const payload = `SUCP-ICERESTART-${label}-` + crypto.randomUUID();
    await alice.fill("#sucpText", payload);
    await alice.locator("#sucpForm button[type=submit]").click();
    await bob.waitForFunction(value => document.querySelector("#sucpMessages")?.textContent.includes(value), payload, { timeout: 15000 });
    const delivered = await bob.evaluate(id => [...window.__singulyarSUCP.__e2eReceived].includes(id), await alice.evaluate(() => window.__singulyarSUCP.__e2eSent.at(-1)));
    check(delivered, `message round-trip ${label} delivered with a stable event_id`);
  };
  const restartIce = page => page.evaluate(async () => {
    const client = window.__singulyarSUCP;
    const state = [...client.rtc.values()].find(s => s.channel?.readyState === "open");
    if (!state) throw new Error("no open rtc channel to restart");
    if (typeof state.pc.restartIce === "function") state.pc.restartIce();
    else await state.pc.setLocalDescription(await state.pc.createOffer({ iceRestart: true }));
    state.mediaNegotiationPending = true;
    await client.negotiateMedia(state);
    return true;
  });
  const waitIceSettled = async (page, label) => {
    await waitFor(page, () => [...window.__singulyarSUCP.rtc.values()].some(s =>
      s?.pc.iceConnectionState === "connected" || s?.pc.iceConnectionState === "completed"),
      label, 20000);
    await waitFor(page, () => [...window.__singulyarSUCP.rtc.values()].some(s => s.channel?.readyState === "open"),
      label + " (DataChannel open)", 20000);
  };
  if (requireP2P && await openState(alice) && await openState(bob)) {
    const before = await selectedPair(alice);
    console.log(`RESULT TRANSPORT BEFORE-RESTART: ${before.mode} (pair=${before.pair})`);

    // Phase A: explicit ICE restart on the same network. New local/remote
    // credentials re-form real candidate pairs; the DataChannel survives.
    await restartIce(alice);
    await waitIceSettled(alice, "ICE restart re-connects the candidate pair (initiator)");
    await waitIceSettled(bob, "ICE restart re-connects the candidate pair (responder)");
    const afterRestart = await selectedPair(alice);
    console.log(`RESULT ICE-RESTART: ${afterRestart.mode} (pair=${afterRestart.pair})`);
    await roundTripOverP2P("after-ice-restart");

    // Phase B: network handover — a real offline gap, then the same network
    // returns. Signaling reconnects, ICE restarts, DataChannel restores.
    await bob.context().setOffline(true);
    await bob.waitForTimeout(800);
    await bob.context().setOffline(false);
    await bob.waitForFunction(() => window.__singulyarSUCP.ws?.readyState === 1, null, { timeout: 20000 });
    await restartIce(alice);
    await waitIceSettled(alice, "network handover restores the candidate pair (initiator)");
    await waitIceSettled(bob, "network handover restores the candidate pair (responder)");
    const afterHandover = await selectedPair(alice);
    console.log(`RESULT NETWORK-HANDOVER: ${afterHandover.mode} (pair=${afterHandover.pair})`);
    await roundTripOverP2P("after-network-handover");
    check(before.mode === afterRestart.mode && before.mode === afterHandover.mode,
      "candidate-pair transport mode is consistent across ICE restart and handover");
  }

  // Simulate recipient network loss: sender queues ciphertext at Relay while Bob is offline.
  await bob.context().setOffline(true);
  // Browsers may keep an established WebSocket half-open after offline emulation.
  // Close the live socket after disabling the network so the client exercises its real reconnect path.
  await bob.evaluate(() => window.__singulyarSUCP.ws?.close(4001, "e2e-network-outage"));
  await bob.waitForFunction(() => window.__singulyarSUCP.ws?.readyState === WebSocket.CLOSED, null, { timeout: 5000 });
  // Wait for the close event handler itself (not just readyState=CLOSED) to
  // schedule the reconnect timer before network emulation is lifted.
  await bob.waitForFunction(() => document.querySelector("#sucpStatus")?.textContent.includes("SUCP отключён; повторное подключение"), null, { timeout: 5000 });
  const queuedPayload = "SUCP-AFTER-OUTAGE-" + crypto.randomUUID();
  await alice.fill("#sucpText", queuedPayload);
  await alice.locator("#sucpForm button[type=submit]").click();
  const queuedEventId = await alice.evaluate(() => window.__singulyarSUCP.__e2eSent.at(-1));
  check(queuedEventId, "offline-recipient event has a stable event_id");
  await bob.context().setOffline(false);
  await bob.waitForFunction(() => window.__singulyarSUCP.ws?.readyState === WebSocket.OPEN, null, { timeout: 20000 });
  await bob.waitForFunction(value => document.querySelector("#sucpMessages")?.textContent.includes(value), queuedPayload, { timeout: 20000 });
  await bob.waitForFunction(id => window.__singulyarSUCP.__e2eReceived.includes(id), queuedEventId, { timeout: 10000 });
  const displayedCount = await bob.locator("#sucpMessages p").evaluateAll((nodes,value) =>
    nodes.filter(node => node.textContent.includes(value)).length, queuedPayload);
  const persisted = await bob.evaluate(id => window.__singulyarSUCP.vault.get("message:"+id), queuedEventId);
  check(displayedCount === 1 && persisted?.id === queuedEventId,
    "reconnect sync persists and displays the queued event exactly once (duplicate sync attempts are deduplicated)");

  // The LINK server stores ciphertext events; verify the relay has a persisted event.
  const stored = app.sucp.sync(await alice.evaluate(() => window.__singulyarSUCP.conversationId), 0, 100);
  check(stored.filter(item => item.envelope?.event_type === "message").length >= 3, "local SUCP relay persisted P2P, fallback and outage events");
  check(stored.every(item => typeof item.envelope?.ciphertext === "string"), "relay records ciphertext envelopes only");
  const relayIds = stored.map(item => item.envelope.event_id);
  check(new Set(relayIds).size === relayIds.length, "Relay event_id index contains no duplicate deliveries");

  // Restart the actual LINK process with the same encrypted mailbox file.
  // Both independent browser profiles must reconnect and the receiver must
  // still be able to sync the event accepted before the process stopped.
  const beforeRestart = app.sucp.sync(await alice.evaluate(() => window.__singulyarSUCP.conversationId), 0, 100);
  check(beforeRestart.some(item => item.envelope.event_id === queuedEventId), "outage event exists in the encrypted durable mailbox before LINK restart");
  await app.close();
  app = createApp(appOptions);
  await app.listen(port, "127.0.0.1");
  await waitFor(alice, () => window.__singulyarSUCP.ws?.readyState === WebSocket.OPEN, "Alice reconnects after LINK process restart", 20000);
  await waitFor(bob, () => window.__singulyarSUCP.ws?.readyState === WebSocket.OPEN, "Bob reconnects after LINK process restart", 20000);
  const afterRestart = app.sucp.sync(await alice.evaluate(() => window.__singulyarSUCP.conversationId), 0, 100);
  check(afterRestart.some(item => item.envelope.event_id === queuedEventId), "encrypted mailbox reloads the same message after LINK process restart");
  await bob.evaluate(() => window.__singulyarSUCP.send({type:"sucp:sync",conversation_id:window.__singulyarSUCP.conversationId,after:0,limit:100}));
  await bob.waitForFunction(id => window.__singulyarSUCP.vault.get("inbox:"+id).then(Boolean), queuedEventId, {timeout:15000});
  const afterRestartCount = await bob.locator("#sucpMessages p").evaluateAll((nodes,value)=>nodes.filter(node=>node.textContent.includes(value)).length,queuedPayload);
  check(afterRestartCount === 1, "recipient restores the message once from the restarted durable LINK mailbox");
  const encryptedSnapshot = JSON.parse(fs.readFileSync(mailboxPath, "utf8"));
  check(encryptedSnapshot.version === 2 && encryptedSnapshot.algorithm === "aes-256-gcm", "LINK mailbox snapshot remains AES-256-GCM encrypted at rest");

  console.log("SUCP TWO-CLIENT E2E: PASS");
} finally {
  for (const context of contexts) await context.close();
  await browser.close();
  if (port !== undefined) await app.close();
  fs.rmSync(mailboxDir, { recursive: true, force: true });
}
