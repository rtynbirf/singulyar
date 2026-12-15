// Mixed-runtime integration: a native Rust SUCP peer and the production JS client
// exchange authenticated handshake signals and AES-GCM records over the real LINK WS relay.
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createApp } from "../server/index.mjs";
import { signTestManifest, appendTestManifest } from "./helpers/sucp-test-manifest.mjs";
const require=createRequire(import.meta.url);
const pw=require(process.env.PLAYWRIGHT_PATH || "playwright");
const browserName=process.env.SG_ENGINE || "chromium";
const browserType=pw[browserName];
if(!browserType || typeof browserType.launch!=="function")throw new Error("Unsupported Playwright browser: "+browserName);
const binary=process.env.SUCP_RUST_BIN || fileURLToPath(new URL("../../../rust/target/debug/sucp-link-peer",import.meta.url));
console.log("SUCP Rust ↔ JS lab browser:",browserName);
const browser=await browserType.launch({headless:true});
const stateDir=mkdtempSync(join(tmpdir(),"sucp-rust-crash-"));
const stableEnv={
  ...process.env,
  SUCP_DELIVERY_DB:join(stateDir,"peer.sqlite"),
  SUCP_IDENTITY_SEED:randomBytes(32).toString("hex"),
  SUCP_JOURNAL_KEY:randomBytes(32).toString("hex")
};
// Register the native peer's stable Ed25519 identity in a signed account
// Device Manifest. The same seed is reused after SIGKILL, so trust is checked
// against the long-term key, not the ephemeral LINK session or ciphertext.
const canonicalJson=value=>{
  if(value===null||typeof value!=="object")return JSON.stringify(value);
  if(Array.isArray(value))return "["+value.map(canonicalJson).join(",")+"]";
  return "{"+Object.keys(value).sort().map(key=>JSON.stringify(key)+":"+canonicalJson(value[key])).join(",")+"}";
};
const seed=Buffer.from(stableEnv.SUCP_IDENTITY_SEED,"hex");
const rustPrivateKey=createPrivateKey({key:Buffer.concat([Buffer.from("302e020100300506032b657004220420","hex"),seed]),format:"der",type:"pkcs8"});
const exportedRustPublicKey=createPublicKey(rustPrivateKey).export({format:"jwk"});
// Match the exact public JWK shape emitted by Rust identity_jwk(). Node's
// export omits the Rust key_ops=["verify"] member, causing a false trust-key
// mismatch even though both runtimes derive the same Ed25519 public bytes.
const rustPublicKey={kty:"OKP",crv:"Ed25519",x:exportedRustPublicKey.x,key_ops:["verify"],ext:true};
const rootPrivateKey=createPrivateKey({key:Buffer.concat([Buffer.from("302e020100300506032b657004220420","hex"),randomBytes(32)]),format:"der",type:"pkcs8"});
const rootPublicKey=createPublicKey(rootPrivateKey).export({format:"jwk"});
const accountId="acct_"+createHash("sha256").update(seed).digest().subarray(0,15).toString("base64url");
const issuedAt=Date.now();
const manifestToken=randomBytes(32).toString("base64url");
const unsignedManifest={schema:"sucp-account-device-manifest",version:1,account_id:accountId,
  manifest_version:1,issued_at:issuedAt,previous_manifest_hash:null,
  devices:[{device_id:"------------------------",created_at:issuedAt,revoked_at:null,signing_public_key:rustPublicKey}]};
const signedManifest={...unsignedManifest,signature:sign(null,Buffer.from(canonicalJson(unsignedManifest)),rootPrivateKey).toString("base64")};
const app=createApp({bridgesConfig:[],env:{...process.env,STUN_URL:"stun:127.0.0.1:9",
  SUCP_TRUSTED_ACCOUNT_ROOT_KEYS:JSON.stringify({[accountId]:rootPublicKey}),
  SUCP_ACCOUNT_DEVICE_MANIFESTS:JSON.stringify([signedManifest]),
  SUCP_MANIFEST_REPLICATION_TOKEN:manifestToken}});
const check=(ok,message)=>{if(!ok)throw new Error("FAIL: "+message);console.log("PASS: "+message);};

// Playwright waitForFunction (1.57, проверено экспериментом: async () => false
// резолвится за ~20 мс со значением false) разрешается при ПЕРВОМ settle
// async-предиката, не проверяя истинность. Контракт «ждать до truthy» держится
// только для sync-предикатов. Приёмка двух устройств обязана ждать
// ДОЛГОВРЕМЕННОЕ durable-состояние — async-условия опрашиваются явно.
const pollUntil = async (page, pageFunction, arg = null, timeout = 15000, step = 100) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await page.evaluate(pageFunction, arg);
    if (value) return value;
    if (Date.now() >= deadline) {
      const probe = await page.evaluate(async () => {
        const c = window.__singulyarSUCP;
        if (!c) return { client: "null" };
        let outbox = null; try { outbox = (await c.vault.getAll("outbox:")).map(i => ({ kind: i.kind, ack: !!i.relayAcceptedSessionId, id: (i.outboxId || "").slice(0, 12) })); } catch (e) { outbox = "ERR:" + e.message; }
        let tombstones = null; try { tombstones = (await c.vault.getAll("ack-confirmed:")).map(t => t.eventId?.slice(0, 10) + "/" + t.transportEventId?.slice(0, 10)); } catch (e) { tombstones = "ERR:" + e.message; }
        return {
          status: document.querySelector("#sucpStatus")?.textContent || null,
          sentIds: (c.__e2eSent || []).map(id => id.slice(0, 10)),
          verified: [...c.peers.values()].filter(p => p.verified).length,
          peers: c.peers.size, sessions: c.sessions.size, ws: c.ws?.readyState,
          pending: [...(c.pending || new Map()).keys()].map(k => k.slice(0, 10)),
          messages: (await c.vault.getAll("message:")).map(m => ({ id: m.id?.slice(0, 10), state: m.state || m.type || "?", from: m.from, to: m.toDevice })),
          inbox: (await c.vault.getAll("inbox:")).length,
          tombstones, outbox
        };
      }).catch(e => ({ probe: "ERR:" + e.message }));
      throw new Error("pollUntil: условие не выполнилось за " + timeout + " мс; probe=" + JSON.stringify(probe));
    }
    await page.waitForTimeout(step);
  }
};

const waitPage=async(page,predicate,message,timeout=20000)=>{await page.waitForFunction(predicate,null,{timeout});console.log("PASS: "+message);};
const contexts=[];
let port, rust;
const rustEvents=[];
const startRust=(env,local)=>{
  const child=spawn(binary,[
    `ws://127.0.0.1:${port}/ws`,local.room,local.conversationId,local.device,
    local.fingerprint,"------------------------","Native Rust client"
  ],{stdio:["ignore","pipe","pipe"],env});
  let stdout="";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data",chunk=>{
    stdout+=chunk;
    for(;;){const i=stdout.indexOf("\n");if(i<0)break;const line=stdout.slice(0,i);stdout=stdout.slice(i+1);try{const event=JSON.parse(line);rustEvents.push(event);console.log("RUST",JSON.stringify(event));}catch{console.error("RUST OUTPUT",line);}}
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data",chunk=>console.error("RUST STDERR",chunk.trim()));
  return child;
};
const waitRust=(type,timeout=20000)=>new Promise((resolve,reject)=>{
  const found=rustEvents.find(x=>x.type===type);
  if(found)return resolve(found);
  const timer=setTimeout(()=>reject(new Error("Timed out waiting for Rust event "+type+"; got "+JSON.stringify(rustEvents))),timeout);
  const poll=()=>{const item=rustEvents.find(x=>x.type===type);if(item){clearTimeout(timer);resolve(item);}else if(rust?.exitCode!==null&&rust?.exitCode!==undefined){clearTimeout(timer);reject(new Error("Rust peer exited before "+type));}else setTimeout(poll,30);};
  poll();
});
const waitRustMatch=(predicate,label,timeout=20000)=>new Promise((resolve,reject)=>{
  const found=rustEvents.find(predicate);
  if(found)return resolve(found);
  const timer=setTimeout(()=>reject(new Error("Timed out waiting for Rust event "+label+"; got "+JSON.stringify(rustEvents))),timeout);
  const poll=()=>{const item=rustEvents.find(predicate);if(item){clearTimeout(timer);resolve(item);}else if(rust?.exitCode!==null&&rust?.exitCode!==undefined){clearTimeout(timer);reject(new Error("Rust peer exited before "+label));}else setTimeout(poll,30);};
  poll();
});
try{
  port=await app.listen(0,"127.0.0.1");
  const base=`http://127.0.0.1:${port}`;
  const context=await browser.newContext();contexts.push(context);
  const js=await context.newPage();
  js.waitForFunctionAsync = (pageFunction, arg, options = {}) => pollUntil(js, pageFunction, arg, options.timeout ?? 15000);
  // Keep the browser and native peer on the same ICE policy; otherwise
  // this test can accidentally validate two different candidate topologies.
  const turnOnly=process.env.SUCP_ICE_POLICY==="relay";
  const iceServers=turnOnly
    ? [{
        urls:process.env.SUCP_ICE_URLS||"turn:127.0.0.1:3478?transport=udp",
        username:process.env.SUCP_TURN_USERNAME||"singulyar-ci",
        credential:process.env.SUCP_TURN_CREDENTIAL||"singulyar-ci-secret",
        credentialType:"password"
      }]
    : [{urls:["stun:stun.l.google.com:19302"]}];
  await js.route("**/config",route=>route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({
    iceServers,iceTransportPolicy:turnOnly?"relay":"all"
  })}));
  js.on("pageerror",e=>console.error("JS PAGE ERROR",e.message));
  await js.addInitScript(({accountId,deviceId})=>{
    localStorage.setItem("sg:sucp:account",accountId);
    localStorage.setItem("sg:sucp:device",deviceId);
  },{accountId,deviceId:"device_js_rust_e2e"});
  await js.addInitScript(()=>{
    window.__sucpIceTrace=[];
    const NativePeer=window.RTCPeerConnection;
    window.RTCPeerConnection=class extends NativePeer{
      constructor(...args){
        super(...args);
        this.addEventListener("icecandidate",event=>window.__sucpIceTrace.push({
          candidate:event.candidate?.candidate??null,
          type:event.candidate?.type??"end-of-candidates"
        }));
        this.addEventListener("iceconnectionstatechange",()=>window.__sucpIceTrace.push({
          iceState:this.iceConnectionState,connectionState:this.connectionState
        }));
        this.addEventListener("icecandidateerror",event=>window.__sucpIceTrace.push({
          type:"icecandidateerror",errorCode:event.errorCode,errorText:event.errorText,
          url:event.url,address:event.address,port:event.port
        }));
      }
    };
  });
  await js.goto(base);
  await js.fill("#title","SUCP Rust ↔ JS");
  await js.click("#btnCreate");
  await js.fill("#name","JavaScript client");
  await js.click("#btnJoin");
  await js.waitForSelector("#view-room:not(.hidden)");
  await waitPage(js,()=>!!window.__singulyarSUCP?.fingerprint && !!window.__singulyarSUCP?.linkId,"JavaScript SUCP identity and LINK route initialized");
  const local=await js.evaluate(()=>({
    room:new URL(location.href).searchParams.get("r"),
    conversationId:window.__singulyarSUCP.conversationId,
    account:window.__singulyarSUCP.account,
    device:window.__singulyarSUCP.device,
    fingerprint:window.__singulyarSUCP.fingerprint,
    signingPublicKey:window.__singulyarSUCP.identity.signingPublicKey
  }));
  check(!!local.room&&!!local.conversationId,"real LINK room and SUCP conversation are established");
  check(local.account===accountId,"JavaScript device is bound to the same account as the native Rust device");
  const browserIssuedAt=Date.now();
  const browserDeviceManifest=signTestManifest({
    accountId,
    rootPrivateKey,
    manifestVersion:2,
    issuedAt:browserIssuedAt,
    previousManifest:signedManifest,
    devices:[
      ...signedManifest.devices,
      {device_id:local.device,created_at:browserIssuedAt,revoked_at:null,signing_public_key:local.signingPublicKey}
    ]
  });
  const browserRegistration=await appendTestManifest({baseUrl:base,token:manifestToken,manifest:browserDeviceManifest});
  check(browserRegistration.ok&&browserRegistration.manifestVersion===2,
    "root-signed Device Manifest v2 registers the JavaScript device without replacing Rust identity");

  const crashPoint=process.env.SUCP_CRASH_POINT||"after_receive_before_ack";
  const crashBeforeSend=crashPoint==="before_send";
  const crashAfterSendBeforeReceive=crashPoint==="after_send_before_receive";
  rust=startRust({
    ...stableEnv,
    ...(crashBeforeSend?{SUCP_CRASH_BEFORE_SEND:"1"}:{SUCP_CRASH_AFTER_QUEUE:"1"})
  },local);
  const identity=await waitRust("identity");
  check(identity.device==="------------------------","Rust peer joined LINK using an independent device identity");
  await waitPage(js,()=>window.__singulyarSUCP.peers.size===1,"JavaScript discovers the Rust identity package through Relay");
  const rustPeer=await js.evaluate(()=>[...window.__singulyarSUCP.peers.values()][0]);
  check(rustPeer.fingerprint===identity.fingerprint,"JavaScript verifies Rust Ed25519 package and fingerprint");

  await js.evaluate(dropP2P=>{
    const client=window.__singulyarSUCP;
    client.__e2eReceived=[];
    client.__e2eSent=[];
    client.__e2eHandshakeLog=[];
    client.__e2eHeldAcks=[];
    client.__e2eAckCalls=[];
    client.__e2eReceiveResults=[];
    client.__e2eApplied=[];
    const acceptInbox=client.vault.acceptInbox.bind(client.vault);
    client.vault.acceptInbox=async(envelope,message)=>{
      const result=await acceptInbox(envelope,message);
      if(result==="accepted")client.__e2eApplied.push(envelope.event_id);
      return result;
    };
    client.__e2eOriginalSendP2PAck=client.sendP2PAck.bind(client);
    client.sendP2PAck=(dc,envelope)=>{
      client.__e2eAckCalls.push({event_id:envelope.event_id,session_id:envelope.session_id,readyState:dc.readyState});
      client.__e2eHeldAcks.push({event_id:envelope.event_id,session_id:envelope.session_id});
    };
    const transmit=client.transmitEnvelope.bind(client);
    client.transmitEnvelope=(envelope,peer)=>{client.__e2eSent.push(envelope.event_id);return transmit(envelope,peer);};
    const receive=client.receive.bind(client);
    client.__e2eDroppedP2P=[];
    client.__e2eReceiveCalls=[];
    client.receive=async(envelope,cursor)=>{
      client.__e2eReceiveCalls.push({event_id:envelope?.event_id,cursor,dropP2P});
      if(dropP2P && envelope?.event_type==="message" && (cursor===0 || cursor===undefined || cursor===null)){
        client.__e2eDroppedP2P.push(envelope.event_id);
        return false;
      }
      if(envelope?.event_type==="message")client.__e2eReceived.push(envelope.event_id);
      const accepted=await receive(envelope,cursor);
      client.__e2eReceiveResults.push({event_id:envelope?.event_id,accepted,cursor});
      return accepted;
    };
    const onHandshake=client.onHandshakeSignal.bind(client);
    client.onHandshakeSignal=async(from,payload)=>{
      client.__e2eHandshakeLog.push({kind:payload?.kind,from});
      try{const result=await onHandshake(from,payload);client.__e2eHandshakeLog.push({kind:payload?.kind,ok:true});return result;}
      catch(error){client.__e2eHandshakeError=String(error);throw error;}
    };
  },crashAfterSendBeforeReceive);
  await js.fill("#sucpCompare",identity.fingerprint);
  await js.click("#sucpVerify");
  await waitRust("peer_pinned");
  await waitRust("peer_pinned");
  try { await waitRust("logical_queued"); }
  catch(error) {
    const diagnostics=await js.evaluate(async()=>({
      status:document.querySelector("#sucpStatus")?.textContent,
      handshakeLog:window.__singulyarSUCP.__e2eHandshakeLog,
      handshakeError:window.__singulyarSUCP.__e2eHandshakeError,
      deferred:[...window.__singulyarSUCP.deferredSignals.entries()].map(([key,value])=>[key,value.length]),
      verified:[...window.__singulyarSUCP.peers.values()].map(peer=>({device:peer.device,verified:peer.verified,linkId:peer.linkId})),
      iceServers:window.__singulyarSUCP.iceServers,
      iceTransportPolicy:window.__singulyarSUCP.iceTransportPolicy,
      iceTrace:window.__sucpIceTrace,
      rtc:await Promise.all([...window.__singulyarSUCP.rtc.entries()].map(async([device,state])=>{
        const stats=await state.pc.getStats();
        return {device,signalingState:state.pc.signalingState,iceConnectionState:state.pc.iceConnectionState,
          connectionState:state.pc.connectionState,iceGatheringState:state.pc.iceGatheringState,
          configuration:state.pc.getConfiguration(),
          localSdp:state.pc.localDescription?.sdp,remoteSdp:state.pc.remoteDescription?.sdp,
          candidates:[...stats.values()].filter(item=>["local-candidate","remote-candidate","candidate-pair"].includes(item.type))
            .map(item=>({type:item.type,candidateType:item.candidateType,state:item.state,nominated:item.nominated,
              selected:item.selected,protocol:item.protocol,address:item.address,port:item.port,
              localCandidateId:item.localCandidateId,remoteCandidateId:item.remoteCandidateId}))};
      }))
    }));
    throw new Error(error.message+"; JS handshake diagnostics: "+JSON.stringify(diagnostics));
  }
  await waitPage(js,()=>window.__singulyarSUCP.sessions.size===1,"JS activates the Rust-authenticated session after FINISH_ACK");
  await waitRust("webrtc_offer_sent");
  await waitRust("webrtc_datachannel_open");
  if(turnOnly){
    const selectedPair=await js.evaluate(async()=>{
      const peer=[...window.__singulyarSUCP.rtc.values()][0];
      const stats=await peer.pc.getStats();
      const reports=[...stats.values()];
      const transport=reports.find(item=>item.type==="transport"&&item.selectedCandidatePairId);
      const succeeded=reports.filter(item=>item.type==="candidate-pair"&&item.state==="succeeded");
      const pair=(transport&&stats.get(transport.selectedCandidatePairId))||
        succeeded.find(item=>item.selected===true)||
        succeeded.find(item=>item.nominated===true)||
        (succeeded.length===1?succeeded[0]:null);
      const local=pair&&stats.get(pair.localCandidateId);
      const remote=pair&&stats.get(pair.remoteCandidateId);
      const selected=!!pair&&(
        transport?.selectedCandidatePairId===pair.id||
        pair.selected===true||pair.nominated===true||
        (!transport&&succeeded.length===1&&pair.state==="succeeded")
      );
      return {
        state:pair?.state,nominated:pair?.nominated,selected,
        localType:local?.candidateType,remoteType:remote?.candidateType,
        succeededPairCount:succeeded.length,transportHasSelectedPair:!!transport
      };
    });
    check(selectedPair.state==="succeeded"&&selectedPair.selected&&
      selectedPair.localType==="relay"&&selectedPair.remoteType==="relay",
      "browser selected a succeeded TURN-to-TURN candidate pair under relay-only ICE policy: "+JSON.stringify(selectedPair));
    check(rustEvents.some(event=>event.type==="webrtc_local_candidate"&&event.candidate?.includes(" typ relay")),
      "native Rust peer gathered a real TURN relay candidate");
    check(rustEvents.some(event=>event.type==="webrtc_remote_candidate_applied"&&event.candidate?.includes(" typ relay")),
      "native Rust peer applied the browser's real TURN relay candidate");
    check(rustEvents.some(event=>event.type==="webrtc_ice_state"&&event.state==="Connected"),
      "native Rust ICE reached Connected over relay-only transport");
  }
  const queued=await waitRust("logical_queued");
  check(!!queued.event_id&&!!queued.ciphertext&&!!queued.session_id,
    "first Rust process durably queued logical event before network send");
  if(!crashBeforeSend){
    const p2pSent=await waitRust("logical_p2p_sent");
    check(p2pSent.event_id===queued.event_id,"Rust sent the durable logical event over P2P before the crash");
    if(crashAfterSendBeforeReceive){
      try{
        await js.waitForFunction(id=>window.__singulyarSUCP.__e2eDroppedP2P.includes(id),queued.event_id,{timeout:20000});
      }catch(error){
        const diagnostics=await js.evaluate(()=>({
          receiveCalls:window.__singulyarSUCP.__e2eReceiveCalls,
          receiveResults:window.__singulyarSUCP.__e2eReceiveResults,
          received:window.__singulyarSUCP.__e2eReceived,
          status:document.querySelector("#sucpStatus")?.textContent
        }));
        throw new Error(error.message+"; pre-inbox drop diagnostics: "+JSON.stringify(diagnostics));
      }
      check(true,"browser deliberately dropped the P2P frame before inbox commit");
      const inbox=await js.evaluate(async id=>window.__singulyarSUCP.vault.get("inbox:"+id),queued.event_id);
      check(!inbox,"after-send crash boundary has no receiver inbox commit");
    }else{
      await js.waitForFunction(id=>window.__singulyarSUCP.vault.get("inbox:"+id).then(Boolean),queued.event_id,{timeout:20000});
      check(true,"browser committed the P2P logical event to persistent inbox before ACK");
      try{
        await js.waitForFunction(id=>window.__singulyarSUCP.__e2eHeldAcks.some(packet=>packet.event_id===id),queued.event_id,{timeout:20000});
      }catch(error){
        const diagnostics=await js.evaluate(()=>({
          status:document.querySelector("#sucpStatus")?.textContent,
          ackCalls:window.__singulyarSUCP.__e2eAckCalls,
          receiveResults:window.__singulyarSUCP.__e2eReceiveResults,
          receiveCalls:window.__singulyarSUCP.__e2eReceiveCalls,
          heldAcks:window.__singulyarSUCP.__e2eHeldAcks,
          rtc:[...window.__singulyarSUCP.rtc.entries()].map(([device,state])=>({
            device,connectionState:state.pc.connectionState,iceState:state.pc.iceConnectionState,
            channelState:state.channel?.readyState
          }))
        }));
        throw new Error(error.message+"; P2P ACK diagnostics: "+JSON.stringify(diagnostics));
      }
      const heldAcks=await js.evaluate(()=>window.__singulyarSUCP.__e2eHeldAcks.map(packet=>packet.event_id));
      check(heldAcks.includes(queued.event_id),"browser deliberately withheld ACK after durable inbox commit");
      // SUCP's current send contract requires durable Relay acceptance before
      // it emits the opportunistic DataChannel duplicate. Do not suppress the
      // Relay publish here: doing so makes sendText wait for a Relay ACK that
      // the test itself has made impossible, before P2P transmission can begin.
      await js.evaluate(()=>window.__singulyarSUCP.sendText("Browser P2P reply").then(()=>true));
      const browserEventId=await js.evaluate(()=>window.__singulyarSUCP.__e2eSent.at(-1));
      const browserStored=app.sucp.sync(local.conversationId,0,100)
        .map(item=>item.envelope).find(envelope=>envelope?.logical_message_id===browserEventId);
      check(browserStored?.identity_proof?.algorithm==="Ed25519"
        && typeof browserStored.identity_proof.signature==="string",
        "JavaScript Ed25519 commitment proof reached Relay and passed Device Manifest verification");
      check(/^sha256:[a-f0-9]{64}$/.test(browserStored?.content_commitment||""),
        "JavaScript plaintext SHA-256 commitment reached Relay unchanged");
      check(Array.isArray(browserStored?.causal_parent_ids)&&browserStored.causal_parent_ids.length===0,
        "JavaScript root message signs and persists an explicit empty causal-parent list");
      // The receiver may first observe a control/receipt frame on the same
      // DataChannel. Match the exact message event rather than the first
      // generic received_p2p notification.
      const inbound=await waitRustMatch(
        event=>event.type==="received"&&event.event_id===browserEventId,
        "browser reply logical event decrypted by Rust"
      );
      const p2pFrame=await waitRustMatch(event=>
        (event.type==="received_p2p"||event.type==="duplicate_suppressed_p2p")&&
        event.event_id===browserEventId&&
        typeof event.transport_event_id==="string"&&event.transport_event_id.length>0,
        "Rust P2P transport frame for the exact browser logical event_id"
      );
      check(inbound.event_id===browserEventId,
        "Rust decrypted the exact browser logical event_id carried inside the P2P frame");
      check(p2pFrame.transport_event_id!==browserEventId&&
        (p2pFrame.type==="duplicate_suppressed_p2p"||p2pFrame.bytes>0),
        "Rust independently recorded the P2P transport frame with a distinct transport_event_id");
      const transportAck=await waitRustMatch(
        event=>event.type==="transport_ack_sent"&&event.event_id===browserEventId,
        "Rust durable transport ACK journal entry"
      );
      check(transportAck.transport_event_id===p2pFrame.transport_event_id&&transportAck.journaled===true,
        "Rust durably journaled the ACK against the exact transport_event_id before reporting success");
      // Rust emits transport_ack_sent after its DataChannel write. That is not
      // synchronous with the browser's async onmessage handler: the browser
      // still has to verify the exact transport_event_id and commit the
      // IndexedDB deletion. Wait for that durable effect instead of sampling
      // the outbox in the same event-loop turn as the peer's send.
      try {
        await js.waitForFunctionAsync(async id=>
          !(await window.__singulyarSUCP.vault.get("outbox:"+id)),browserEventId,{timeout:10000});
      } catch(error) {
        const diagnostics=await js.evaluate(async id=>{
          const client=window.__singulyarSUCP;
          return {
            outbox:await client.vault.get("outbox:"+id),
            status:document.querySelector("#sucpStatus")?.textContent,
            pendingTransportAcks:await client.vault.getAll("transport-ack:"),
            rtc:[...client.rtc.entries()].map(([device,state])=>({
              device,channelState:state.channel?.readyState,connectionState:state.pc.connectionState
            }))
          };
        },browserEventId);
        throw new Error("browser did not durably retire outbox after Rust ACK: "+JSON.stringify(diagnostics)+"; "+error.message);
      }
      const browserOutbox=await js.evaluate(async id=>window.__singulyarSUCP.vault.get("outbox:"+id),browserEventId);
      check(!browserOutbox,"browser durably retired its outgoing envelope after processing Rust's exact durable-inbox ACK");
    }
  }else{
    check(!rustEvents.some(event=>event.type==="logical_p2p_sent"),
      "pre-send crash boundary queued the event without invoking DataChannel send");
  }
  rust.kill("SIGKILL");
  const killed=await new Promise(resolve=>rust.once("exit",(code,signal)=>resolve({code,signal})));
  check(killed.signal==="SIGKILL","first Rust process was forcibly terminated with SIGKILL before its P2P ACK");
  rustEvents.length=0;
  await js.evaluate(()=>{
    const client=window.__singulyarSUCP;
    client.sendP2PAck=client.__e2eOriginalSendP2PAck;
  });

  // New OS process, same SQLite file, identity seed and local journal key.
  // The handshake is fresh; the pending logical event must be re-encrypted
  // and Relay replay must be deduplicated against the already committed P2P inbox.
  rust=startRust({...stableEnv,SUCP_REPLAY_ONLY:"1",SUCP_TEST_DUPLICATE_REPLAY:"1"},local);
  const restartedIdentity=await waitRust("identity");
  check(restartedIdentity.fingerprint===identity.fingerprint,
    "restart retained the pinned long-term identity");
  await waitRust("peer_pinned");
  await waitRust("hello_sent");
  await waitRust("session_active");
  const replay=await waitRust("logical_outbox_replayed");
  check(replay.event_id===queued.event_id,"restart preserved the original logical event_id");
  check(replay.ciphertext!==queued.ciphertext,"restart generated fresh ciphertext instead of reusing pre-crash ciphertext");
  check(replay.nonce!==queued.nonce,"restart did not reuse the prior session nonce");
  check(replay.session_id!==queued.session_id,"restart completed a fresh cryptographic session before replay");
  const rustText="Rust client over real LINK";
  await js.waitForFunction(value=>document.querySelector("#sucpMessages")?.textContent.includes(value),rustText,{timeout:20000});
  // The Relay accepts this record only after verifying the Rust Ed25519
  // commitment proof against the active Device Manifest. Assert the exact
  // proof and content commitment survived the Rust -> Relay wire boundary.
  const storedBeforeAck=app.sucp.sync(local.conversationId,0,100);
  const rustEnvelope=storedBeforeAck.map(item=>item.envelope).find(item=>item?.logical_message_id===queued.event_id);
  check(!!rustEnvelope,"Relay stored the Rust logical message under its stable Logical Message ID");
  check(rustEnvelope?.identity_proof?.algorithm==="Ed25519" &&
    typeof rustEnvelope.identity_proof.signature==="string" &&
    rustEnvelope.identity_proof.signature.length>0,
    "Rust Ed25519 commitment proof reached Relay and passed its trusted-device verification");
  check(/^sha256:[a-f0-9]{64}$/.test(rustEnvelope?.content_commitment||""),
    "Rust plaintext SHA-256 commitment reached Relay unchanged");
  check(Array.isArray(rustEnvelope?.causal_parent_ids)&&rustEnvelope.causal_parent_ids.length===0,
    "Rust root message signs and persists an explicit empty causal-parent list");
  await js.waitForFunction(id=>{
    const row=[...document.querySelectorAll("#messages [data-logical-message-id]")].find(node=>node.dataset.logicalMessageId===id);
    return row?.dataset.deliveryState==="RECEIVED";
  },queued.event_id,{timeout:20000});
  const applied=await js.evaluate(()=>window.__singulyarSUCP.__e2eApplied.slice());
  check(applied.filter(id=>id===queued.event_id).length===1,
    "JavaScript committed and applied the logical event exactly once across P2P/Relay duplicate delivery");
  await waitRust("duplicate_accepted");
  const ack=rustEvents.find(x=>x.type==="outbox_acknowledged"&&x.event_id===queued.event_id);
  check(!!ack&&ack.newly_acked===true,"receiver ACK durably acknowledged logical outbox entry");
  const recovered=await waitRust("restart_recovery_complete");
  check(recovered.journal?.pending_logical===0&&recovered.journal?.pending_ciphertexts===0,
    "Rust SQLite journal has no unacknowledged logical messages or ciphertext attempts after restart");
  await js.waitForFunction(()=>window.__singulyarSUCP.vault.getAll("transport-ack:").then(items=>items.length===0),null,{timeout:10000});
  check(true,"browser durably retired its pending P2P ACK only after Rust confirmed exact outbox retirement");
  if(crashPoint==="after_receive_before_ack"){
    check(recovered.journal?.inbox_count>=1,
      "Rust SQLite inbox retained the browser-to-Rust P2P message across restart");
  }else{
    check(recovered.journal?.inbox_count===0,
      "pre-ACK crash variants do not invent an inbound Rust application message");
  }
  const stored=app.sucp.sync(local.conversationId,0,100);
  const messages=stored.filter(x=>x.envelope?.event_type==="message");
  const recoveredLogical=messages.filter(x=>x.envelope?.logical_message_id===queued.event_id);
  if(recoveredLogical.length!==1||recoveredLogical[0].envelope.event_id===queued.event_id){
    const relayEvidence=stored.map((item,index)=>({
      index,
      event_id:item.envelope?.event_id??null,
      logical_message_id:item.envelope?.logical_message_id??null,
      event_type:item.envelope?.event_type??null,
      session_id:item.envelope?.session_id??null,
      sender_device:item.envelope?.sender_device??item.envelope?.from_device??null,
      recipient_device:item.envelope?.recipient_device??item.envelope?.to_device??null,
      ciphertext_bytes:typeof item.envelope?.ciphertext==="string"?Buffer.byteLength(item.envelope.ciphertext):null,
      has_ciphertext:typeof item.envelope?.ciphertext==="string"&&item.envelope.ciphertext.length>0,
      cursor:item.cursor??null
    }));
    console.error("RELAY RE-ENCRYPTION FORENSICS",JSON.stringify({
      conversation_id:local.conversationId,
      recovered_logical_event_id:queued.event_id,
      original_ciphertext_bytes:Buffer.byteLength(queued.ciphertext),
      relay_message_count:messages.length,
      matching_logical_count:recoveredLogical.length,
      relayEvidence
    },null,2));
  }
  check(recoveredLogical.length===1
      && recoveredLogical[0].envelope.event_id===queued.event_id
      && recoveredLogical[0].envelope.logical_message_id===queued.event_id
      && recoveredLogical[0].envelope.ciphertext!==queued.ciphertext,
    "Relay retains exactly one fresh ciphertext under the unchanged Logical Message ID");
  await new Promise((resolve,reject)=>{
    if(rust.exitCode!==null)return rust.exitCode===0?resolve():reject(new Error("Rust peer exit "+rust.exitCode));
    rust.once("exit",(code)=>code===0?resolve():reject(new Error("Rust peer exit "+code)));
  });
  console.log("SUCP RUST ↔ JS REAL LINK E2E: PASS");
}finally{
  if(rust&&rust.exitCode===null)rust.kill("SIGTERM");
  for(const c of contexts)await c.close();
  await browser.close();
  if(port!==undefined)await app.close();
  rmSync(stateDir,{recursive:true,force:true});
}
