// Mixed-runtime recovery integration: a native Rust SUCP peer and the production JS client
// survive a P2P DataChannel loss. The session continues over LINK Relay immediately, then
// Rust automatically re-offers WebRTC; the SAME SUCP session and logical event_ids survive
// the rebuilt channel, and device_delivered receipts close the end-to-end loop over Relay.
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createApp } from "../server/index.mjs";
const require=createRequire(import.meta.url);
const pw=require(process.env.PLAYWRIGHT_PATH || "playwright");
const binary=process.env.SUCP_RUST_BIN || fileURLToPath(new URL("../../../rust/target/debug/sucp-link-peer",import.meta.url));
const browser=await pw.chromium.launch({headless:true,args:["--disable-features=WebRtcHideLocalIpsWithMdns"]});
const app=createApp({bridgesConfig:[],env:{STUN_URL:"stun:127.0.0.1:9"}});
const check=(ok,message)=>{if(!ok)throw new Error("FAIL: "+message);console.log("PASS: "+message);};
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
const stateDir=mkdtempSync(join(tmpdir(),"sucp-rust-recovery-"));
const stableEnv={
  ...process.env,
  SUCP_DELIVERY_DB:join(stateDir,"peer.sqlite"),
  SUCP_IDENTITY_SEED:randomBytes(32).toString("hex"),
  SUCP_JOURNAL_KEY:randomBytes(32).toString("hex"),
  SUCP_P2P_PROBE_TEXT:"Rust probe через P2P",
  SUCP_SEND_ON_CLOSE_TEXT:"Релей держит разговор, пока P2P пересобирается",
  SUCP_SEND_AFTER_RECOVERY_TEXT:"Снова напрямую после восстановления"
};
const waitRust=(type,timeout=25000)=>new Promise((resolve,reject)=>{
  const found=rustEvents.find(x=>x.type===type);
  if(found)return resolve(found);
  const timer=setTimeout(()=>reject(new Error("Timed out waiting for Rust event "+type+"; got "+JSON.stringify(rustEvents))),timeout);
  const poll=()=>{const item=rustEvents.find(x=>x.type===type);if(item){clearTimeout(timer);resolve(item);}else if(rust?.exitCode!==null&&rust?.exitCode!==undefined){clearTimeout(timer);reject(new Error("Rust peer exited before "+type));}else setTimeout(poll,30);};
  poll();
});
const waitRustWhere=(type,predicate,timeout=25000)=>new Promise((resolve,reject)=>{
  const deadline=Date.now()+timeout;
  const poll=()=>{
    const item=rustEvents.find(x=>x.type===type&&predicate(x));
    if(item)return resolve(item);
    if(Date.now()>deadline)return reject(new Error("Timed out waiting for Rust event "+type+" matching predicate; got "+JSON.stringify(rustEvents)));
    if(rust?.exitCode!==null&&rust?.exitCode!==undefined)return reject(new Error("Rust peer exited before "+type));
    setTimeout(poll,30);
  };
  poll();
});
try{
  port=await app.listen(0,"127.0.0.1");
  const base=`http://127.0.0.1:${port}`;
  const context=await browser.newContext();contexts.push(context);
  const js=await context.newPage();
  await js.route("**/config",route=>route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({iceServers:[]})}));
  js.on("pageerror",e=>console.error("JS PAGE ERROR",e.message));
  js.on("console",m=>{if(m.type()==="error")console.log("JS CONSOLE ERROR:",m.text().slice(0,250));});
  await js.goto(base);
  await js.fill("#title","SUCP Rust ↔ JS recovery");
  await js.click("#btnCreate");
  await js.fill("#name","JavaScript client");
  await js.click("#btnJoin");
  await js.waitForSelector("#view-room:not(.hidden)");
  await js.waitForFunction(()=>!!window.__singulyarSUCP?.fingerprint && !!window.__singulyarSUCP?.linkId,null,{timeout:20000});
  const local=await js.evaluate(()=>({
    room:new URL(location.href).searchParams.get("r"),
    conversationId:window.__singulyarSUCP.conversationId,
    device:window.__singulyarSUCP.device,
    fingerprint:window.__singulyarSUCP.fingerprint
  }));
  check(!!local.room&&!!local.conversationId,"real LINK room and SUCP conversation are established");

  await js.evaluate(()=>{
    const client=window.__singulyarSUCP;
    client.__e2eReceived=[];
    client.__e2eSent=[];
    client.__statusLog=[];
    const transmit=client.transmitEnvelope.bind(client);
    client.transmitEnvelope=(envelope,peer)=>{client.__e2eSent.push(envelope.event_id);return transmit(envelope,peer);};
    const origStatus=client.status.bind(client);
    client.status=t=>{client.__statusLog.push(t);return origStatus(t);};
    const receive=client.receive.bind(client);
    client.receive=async(envelope,cursor)=>{
      if(envelope?.event_type==="message")client.__e2eReceived.push(envelope.event_id);
      return receive(envelope,cursor);
    };
    // Диагностика SCTP: считаем все фреймы, пришедшие по P2P DataChannel.
    const wrapWhenReady=()=>{
      const st=[...client.rtc.values()][0];
      if(st&&st.channel){
        window.__p2pFrames=[];
        const orig=st.channel.onmessage;
        st.channel.onmessage=e=>{try{const p=JSON.parse(e.data);window.__p2pFrames.push(p.kind);}catch(_){}return orig&&orig(e);};
        return true;
      }
      return false;
    };
    const wrapTimer=setInterval(()=>{if(wrapWhenReady())clearInterval(wrapTimer);},50);
  });

  rust=startRust(stableEnv,local);
  const identity=await waitRust("identity");
  await js.waitForFunction(()=>window.__singulyarSUCP.peers.size===1,null,{timeout:20000});
  await js.fill("#sucpCompare",identity.fingerprint);
  await js.click("#sucpVerify");
  await waitRust("peer_pinned");
  await waitRust("hello_sent");
  const active=await waitRust("session_active");
  const sid=active.session_id;
  check(!!sid,"SUCP session is active before any transport change");
  await waitRust("webrtc_offer_sent");
  await waitRust("webrtc_datachannel_open");
  const p2pSwitch=await waitRustWhere("transport_switched",x=>x.to==="p2p"&&x.session_id===sid);
  check(p2pSwitch.session_id===sid,"lifecycle switched to P2P within the same SUCP session");

  // Phase 1: Rust -> browser over P2P (probe only uses the DataChannel, no Relay fallback).
  const probe=await waitRust("p2p_probe_sent");
  check(probe.session_id===sid,"P2P probe belongs to the original session");
  try {
    await js.waitForFunction(id=>window.__singulyarSUCP.__e2eReceived.filter(x=>x===id).length===1,probe.event_id,{timeout:20000});
  } catch(error) {
    let reverse;
    try {
      const sent=await js.evaluate(async()=>{const c=window.__singulyarSUCP;await c.sendText("диагностика обратного направления");const s=c.__e2eSent||[];return s[s.length-1];});
      await waitRustWhere("received_p2p",x=>x.event_id===sent,8000);
      reverse="browser->Rust P2P доставил (проблема только в Rust->browser)";
    } catch(e2) { reverse="browser->Rust тоже не дошёл: "+String(e2).slice(0,100); }
    const diag=await js.evaluate(()=>({
      status:document.querySelector("#sucpStatus")?.textContent,
      statusLog:(window.__singulyarSUCP.__statusLog||[]).slice(-6),
      rtc:[...window.__singulyarSUCP.rtc.values()].map(s=>({pc:s.pc.connectionState,channel:s.channel?.readyState,label:s.channel?.label,signaling:s.pc.signalingState})),
      transport:window.__singulyarSUCP.transport,
      sessions:[...window.__singulyarSUCP.sessions.keys()],
      sessionIds:[...window.__singulyarSUCP.sessions.values()].map(s=>s.sessionId),
      received:window.__singulyarSUCP.__e2eReceived,
      p2pFrames:window.__p2pFrames,
      peers:[...window.__singulyarSUCP.peers.values()].map(p=>({device:p.device,verified:p.verified}))
    }));
    throw new Error(error.message+"; reverse: "+reverse+"; JS diagnostics: "+JSON.stringify(diag));
  }
  check(true,"Rust probe arrived over P2P exactly once");
  await waitRustWhere("outbox_acknowledged_p2p",x=>x.event_id===probe.event_id&&x.newly_acked===true);
  check(true,"browser durable-inbox ACK retired the P2P probe");

  // Phase 2: browser -> Rust over P2P, then Rust's device_delivered receipt closes the loop.
  const jsSent=await js.evaluate(async()=>{
    const client=window.__singulyarSUCP;
    const before=client.__e2eSent?.length??0;
    await client.sendText("Прямой канал работает до обрыва");
    const sent=client.__e2eSent||[];
    return sent[sent.length-1];
  });
  check(!!jsSent,"browser captured its outgoing event_id");
  await waitRustWhere("received_p2p",x=>x.event_id===jsSent);
  check(true,"browser -> Rust record reached the durable inbox over P2P");
  await js.waitForFunction(id=>window.__singulyarSUCP.vault.get("outbox:"+id).then(v=>!v),jsSent,{timeout:10000});
  check(true,"browser outbox retired after Rust committed the record");

  // Phase 3: P2P dies. Rust must fall back to Relay within the SAME session, deliver the
  // record there, receive a device_delivered receipt from the browser, then rebuild P2P.
  await js.evaluate(()=>{const st=[...window.__singulyarSUCP.rtc.values()][0];st.pc.close();});
  const relaySwitch=await waitRustWhere("transport_switched",x=>x.to==="relay"&&x.session_id===sid);
  check(relaySwitch.session_id===sid,"P2P loss switched the SAME session to Relay");
  const relayOnly=await waitRust("sent_relay_only");
  check(relayOnly.session_id===sid&&relayOnly.event_id!==probe.event_id,
    "record queued while P2P was dead carries a new event_id in the same session");
  await js.waitForFunction(id=>window.__singulyarSUCP.__e2eReceived.filter(x=>x===id).length===1,relayOnly.event_id,{timeout:20000});
  check(true,"Relay delivered the record while P2P was dead — exactly once");
  const delivered=await waitRustWhere("relay_delivered",x=>x.acked_event_id===relayOnly.event_id);
  check(!!delivered,"browser device_delivered receipt closed the end-to-end loop over Relay");

  // Phase 4: automatic P2P recovery without re-handshake.
  await waitRust("p2p_recovery_offer_sent");
  const recoveredSwitch=await waitRustWhere("transport_switched",x=>x.to==="p2p"&&x.session_id===sid,30000);
  check(recoveredSwitch.session_id===sid,"rebuilt P2P channel resumed the SAME SUCP session");
  await waitRust("p2p_recovered");
  const recovered=await waitRustWhere("sent_p2p",x=>x.recovered===true&&x.session_id===sid);
  check(recovered.event_id!==relayOnly.event_id,"post-recovery record is a new logical event");
  await js.waitForFunction(id=>window.__singulyarSUCP.__e2eReceived.filter(x=>x===id).length===1,recovered.event_id,{timeout:20000});
  check(true,"post-recovery record arrived over the rebuilt P2P channel exactly once");
  await waitRustWhere("outbox_acknowledged_p2p",x=>x.event_id===recovered.event_id&&x.newly_acked===true);
  await waitRust("recovery_complete");
  check(true,"recovery record acknowledged — rebuild proven end to end");

  // Phase 5: browser -> Rust over the rebuilt channel.
  const jsSent2=await js.evaluate(async()=>{
    const client=window.__singulyarSUCP;
    await client.sendText("Прямой канал снова жив после восстановления");
    const sent=client.__e2eSent||[];
    return sent[sent.length-1];
  });
  await waitRustWhere("received_p2p",x=>x.event_id===jsSent2);
  check(true,"browser -> Rust record flows over the rebuilt P2P channel");

  const transitions=rustEvents.filter(x=>x.type==="transport_switched").map(x=>x.to);
  check(JSON.stringify(transitions)===JSON.stringify(["p2p","relay","p2p"]),
    "lifecycle transitions are exactly p2p -> relay -> p2p: "+JSON.stringify(transitions));
  const sessions=new Set(rustEvents.filter(x=>x.session_id).map(x=>x.session_id));
  check(sessions.size===1&&sessions.has(sid),"no re-handshake: one session_id across the whole run");
  const received=await js.evaluate(()=>window.__singulyarSUCP.__e2eReceived.slice());
  check(new Set(received).size===received.length,"browser applied every record exactly once");

  const exited=await new Promise((resolve,reject)=>{
    const deadline=Date.now()+20000;
    const poll=()=>{if(rust.exitCode!==null)return resolve(rust.exitCode);
      if(Date.now()>deadline)return reject(new Error("Rust peer did not exit; events: "+JSON.stringify(rustEvents)));
      setTimeout(poll,50);};
    poll();
  });
  check(exited===0,"Rust peer finished cleanly after recovery proof");
  console.log("SUCP RUST ↔ JS P2P RECOVERY E2E: PASS");
}finally{
  if(rust&&rust.exitCode===null)rust.kill("SIGTERM");
  for(const c of contexts)await c.close();
  await browser.close();
  if(port!==undefined)await app.close();
  rmSync(stateDir,{recursive:true,force:true});
}
