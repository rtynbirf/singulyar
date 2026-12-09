// Mixed-runtime integration: a native Rust SUCP peer and the production JS client
// exchange authenticated handshake signals and AES-GCM records over the real LINK WS relay.
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createApp } from "../server/index.mjs";
const require=createRequire(import.meta.url);
const pw=require(process.env.PLAYWRIGHT_PATH || "playwright");
const binary=process.env.SUCP_RUST_BIN || fileURLToPath(new URL("../../../rust/target/debug/sucp-link-peer",import.meta.url));
const browser=await pw.chromium.launch({headless:true});
const app=createApp({bridgesConfig:[],env:{STUN_URL:"stun:127.0.0.1:9"}});
const check=(ok,message)=>{if(!ok)throw new Error("FAIL: "+message);console.log("PASS: "+message);};
const waitPage=async(page,predicate,message,timeout=20000)=>{await page.waitForFunction(predicate,null,{timeout});console.log("PASS: "+message);};
const contexts=[];
let port, rust;
const rustEvents=[];
const waitRust=(type,timeout=20000)=>new Promise((resolve,reject)=>{
  const found=rustEvents.find(x=>x.type===type);
  if(found)return resolve(found);
  const timer=setTimeout(()=>reject(new Error("Timed out waiting for Rust event "+type+"; got "+JSON.stringify(rustEvents))),timeout);
  const poll=()=>{const item=rustEvents.find(x=>x.type===type);if(item){clearTimeout(timer);resolve(item);}else if(rust?.exitCode!==null&&rust?.exitCode!==undefined){clearTimeout(timer);reject(new Error("Rust peer exited before "+type));}else setTimeout(poll,30);};
  poll();
});
try{
  port=await app.listen(0,"127.0.0.1");
  const base=`http://127.0.0.1:${port}`;
  const context=await browser.newContext();contexts.push(context);
  const js=await context.newPage();
  await js.route("**/config",route=>route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({iceServers:[]})}));
  js.on("pageerror",e=>console.error("JS PAGE ERROR",e.message));
  await js.goto(base);
  await js.fill("#title","SUCP Rust ↔ JS");
  await js.click("#btnCreate");
  await js.fill("#name","JavaScript client");
  await js.click("#btnJoin");
  await js.waitForSelector("#view-room:not(.hidden)");
  await waitPage(js,()=>!!window.__singulyarSUCP,"JavaScript SUCP client initialized");
  const local=await js.evaluate(()=>({
    room:new URL(location.href).searchParams.get("r"),
    conversationId:window.__singulyarSUCP.conversationId,
    device:window.__singulyarSUCP.device,
    fingerprint:window.__singulyarSUCP.fingerprint
  }));
  check(!!local.room&&!!local.conversationId,"real LINK room and SUCP conversation are established");

  rust=spawn(binary,[
    `ws://127.0.0.1:${port}/ws`,local.room,local.conversationId,local.device,
    local.fingerprint,"------------------------","Native Rust client"
  ],{stdio:["ignore","pipe","pipe"]});
  let stdout="";
  rust.stdout.setEncoding("utf8");
  rust.stdout.on("data",chunk=>{
    stdout+=chunk;
    for(;;){const i=stdout.indexOf("\n");if(i<0)break;const line=stdout.slice(0,i);stdout=stdout.slice(i+1);try{const event=JSON.parse(line);rustEvents.push(event);console.log("RUST",JSON.stringify(event));}catch{console.error("RUST OUTPUT",line);}}
  });
  rust.stderr.setEncoding("utf8");
  rust.stderr.on("data",chunk=>console.error("RUST STDERR",chunk.trim()));
  const identity=await waitRust("identity");
  check(identity.device==="------------------------","Rust peer joined LINK using an independent device identity");
  await waitPage(js,()=>window.__singulyarSUCP.peers.size===1,"JavaScript discovers the Rust identity package through Relay");
  const rustPeer=await js.evaluate(()=>[...window.__singulyarSUCP.peers.values()][0]);
  check(rustPeer.fingerprint===identity.fingerprint,"JavaScript verifies Rust Ed25519 package and fingerprint");

  await js.evaluate(()=>{
    const client=window.__singulyarSUCP;
    client.__e2eReceived=[];
    client.__e2eSent=[];
    client.__e2eHandshakeLog=[];
    const transmit=client.transmitEnvelope.bind(client);
    client.transmitEnvelope=(envelope,peer)=>{client.__e2eSent.push(envelope.event_id);return transmit(envelope,peer);};
    const receive=client.receive.bind(client);
    client.receive=async(envelope,cursor)=>{
      if(envelope?.event_type==="message")client.__e2eReceived.push(envelope.event_id);
      return receive(envelope,cursor);
    };
    const onHandshake=client.onHandshakeSignal.bind(client);
    client.onHandshakeSignal=async(from,payload)=>{
      client.__e2eHandshakeLog.push({kind:payload?.kind,from});
      try{const result=await onHandshake(from,payload);client.__e2eHandshakeLog.push({kind:payload?.kind,ok:true});return result;}
      catch(error){client.__e2eHandshakeError=String(error);throw error;}
    };
  });
  await js.fill("#sucpCompare",identity.fingerprint);
  await js.click("#sucpVerify");
  await waitRust("peer_pinned");
  await waitRust("hello_sent");
  try { await waitRust("session_active"); }
  catch(error) {
    const diagnostics=await js.evaluate(()=>({
      status:document.querySelector("#sucpStatus")?.textContent,
      handshakeLog:window.__singulyarSUCP.__e2eHandshakeLog,
      handshakeError:window.__singulyarSUCP.__e2eHandshakeError,
      deferred:[...window.__singulyarSUCP.deferredSignals.entries()].map(([key,value])=>[key,value.length]),
      verified:[...window.__singulyarSUCP.peers.values()].map(peer=>({device:peer.device,verified:peer.verified,linkId:peer.linkId}))
    }));
    throw new Error(error.message+"; JS handshake diagnostics: "+JSON.stringify(diagnostics));
  }
  await waitPage(js,()=>window.__singulyarSUCP.sessions.size===1,"JS activates the Rust-authenticated session after FINISH_ACK");
  const rustText="Rust client over real LINK";
  await js.waitForFunction(value=>document.querySelector("#sucpMessages")?.textContent.includes(value),rustText,{timeout:20000});
  const rustSent=await waitRust("duplicate_accepted");
  const receivedFromRust=await js.evaluate(()=>window.__singulyarSUCP.__e2eReceived.slice());
  check(receivedFromRust.length===1,"Relay duplicate publish is idempotent; JS receives one Rust event");
  check(rustSent.event_id===receivedFromRust[0],"same event_id is preserved from Rust sender to JS receiver");

  // Rust deliberately drops its LINK socket. The JS peer sends while Rust is
  // offline; Rust reconnects and recovers the ciphertext from the Relay mailbox.
  await waitRust("disconnected");
  const jsText="JavaScript client over real LINK";
  await js.fill("#sucpText",jsText);
  await js.locator("#sucpForm button[type=submit]").click();
  const jsEventId=await js.evaluate(()=>window.__singulyarSUCP.__e2eSent.at(-1));
  check(!!jsEventId,"JS event has a stable event_id while Rust is disconnected");
  let queuedAtRelay=false;
  for(let attempt=0;attempt<80&&!queuedAtRelay;attempt++){
    queuedAtRelay=app.sucp.sync(local.conversationId,0,100).some(x=>x.envelope.event_id===jsEventId);
    if(!queuedAtRelay)await new Promise(resolve=>setTimeout(resolve,25));
  }
  check(queuedAtRelay,"LINK Relay persists the JS ciphertext before Rust reconnects");
  await waitRust("reconnected");
  const rustReceived=await waitRust("received");
  check(rustReceived.text===jsText&&rustReceived.event_id===jsEventId,
    "Rust reconnects and decrypts the queued JS AES-GCM session record");
  await waitRust("duplicate_suppressed");
  await waitRust("sync_complete");
  const stored=app.sucp.sync(local.conversationId,0,100);
  const messages=stored.filter(x=>x.envelope?.event_type==="message");
  check(messages.length===2,"Relay mailbox stores exactly the two distinct message events");
  check(new Set(messages.map(x=>x.envelope.event_id)).size===2,"Relay mailbox has no duplicate event IDs");
  check(messages.every(x=>x.envelope.protocol==="sucp-session"&&typeof x.envelope.ciphertext==="string"),"Relay stores opaque encrypted session records only");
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
}
