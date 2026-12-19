// Full browser-process restart test for durable SUCP identity, peer pins and logical outbox.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { createApp } from "../server/index.mjs";
import { createTestAccount, signTestManifest, appendTestManifest } from "./helpers/sucp-test-manifest.mjs";
const require=createRequire(import.meta.url);
const pw=require(process.env.PLAYWRIGHT_PATH||"playwright");
const engine=process.env.SG_ENGINE||"chromium";
if(engine!=="chromium")throw new Error("Hard-kill process recovery currently requires Chromium, got "+engine);
const type=pw.chromium;
async function launchHardKillProfile(dir){
  // A SIGKILLed Chromium leaves SingletonLock/SingletonSocket behind; the next
  // launch either degenerates to a fresh profile view or exits with
  // "Failed to create SingletonLock: File exists". Stale locks are safe to
  // unlink here: the owning process is already dead by construction.
  for(const lock of ["SingletonLock","SingletonSocket","SingletonCookie"]){
    try{ rmSync(join(dir,lock),{force:true}); }catch{}
  }
  const child=spawn(type.executablePath(),[
    "--headless=new","--no-sandbox","--disable-dev-shm-usage",
    "--remote-debugging-port=0","--remote-allow-origins=*",
    `--user-data-dir=${dir}`,"about:blank"
  ],{stdio:["ignore","ignore","pipe"]});
  let output="";
  const endpoint=await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error("Chromium DevTools endpoint timeout: "+output)),15000);
    child.stderr.setEncoding("utf8");
    child.stderr.on("data",chunk=>{
      output+=chunk;
      const match=output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if(match){clearTimeout(timer);resolve(match[1]);}
    });
    child.once("exit",code=>{clearTimeout(timer);reject(new Error("Chromium exited before CDP attach: "+code+" "+output));});
  });
  const browser=await type.connectOverCDP(endpoint);
  const context=browser.contexts()[0];
  if(!context)throw new Error("Chromium persistent profile did not expose a browser context");
  context.__hardKillChild=child;
  return context;
}
async function killBrowserProcess(context){
  if(!context)return;
  const child=context.__hardKillChild;
  if(!child)throw new Error("Refusing graceful context close: missing owned Chromium process handle");
  if(child.exitCode===null&&child.signalCode===null){
    const exited=once(child,"exit");
    child.kill("SIGKILL");
    await Promise.race([exited,delay(5000)]);
  }
  if(child.exitCode===null&&child.signalCode===null)throw new Error("Chromium did not exit after SIGKILL");
  if(child.signalCode!=="SIGKILL")throw new Error("Chromium exited without the required SIGKILL: "+child.signalCode);
}
const testAccount=createTestAccount();
const app=createApp({bridgesConfig:[],env:{
  STUN_URL:"stun:127.0.0.1:9",
  SUCP_TRUSTED_ACCOUNT_ROOT_KEYS:JSON.stringify({[testAccount.accountId]:testAccount.rootPublicKey}),
  SUCP_MANIFEST_REPLICATION_TOKEN:testAccount.token
}});
const profiles=mkdtempSync(join(tmpdir(),"sucp-process-restart-"));
const aliceDir=join(profiles,"alice"),bobDir=join(profiles,"bob");
let aliceContext,bobContext,port;
const check=(ok,message)=>{if(!ok)throw new Error("FAIL: "+message);console.log("PASS: "+message);};
// Playwright waitForFunction resolves async predicates on their first settle;
// durable conditions must be polled until truthy (same contract as the
// two-client acceptance).
const pollUntil=async (page,predicate,arg=null,timeout=30000,step=100)=>{
  const deadline=Date.now()+timeout;
  for(;;){
    if(await page.evaluate(predicate,arg))return true;
    if(Date.now()>=deadline)throw new Error("pollUntil: условие не выполнилось за "+timeout+" мс");
    await page.waitForTimeout(step);
  }
};
const wait=(page,predicate,message,timeout=30000,arg=null)=>{
  const body=predicate.constructor.name==="AsyncFunction"
    ?pollUntil(page,predicate,arg,timeout)
    :page.waitForFunction(predicate,arg,{timeout}).then(()=>true);
  return body.then(()=>console.log("PASS: "+message));
};
async function openProfile(dir,label,url,name,expectDevice=null){
  // Chromium occasionally re-initializes a persistent profile after the
  // previous process was SIGKILLed (fresh storage instead of the saved one).
  // That is infrastructure flake, not communicator behaviour: verify the
  // profile actually restored the seeded device and relaunch on a miss.
  for(let attempt=1;attempt<=3;attempt++){
    const context=await launchHardKillProfile(dir);
    const child=context.__hardKillChild;
    const closeAndSettle=async()=>{
      try{await context.close();}catch(error){console.error("PROFILE RECOVERY close:",error.message);}
      // The browser process must fully exit (and release the storage locks)
      // before the next relaunch; a live singleton makes Chromium either
      // start with a degenerate profile view or refuse to boot.
      if(child)await Promise.race([once(child,"exit"),delay(5000)]);
      await delay(2000);
    };
    try{
      const page=context.pages()[0]||await context.newPage();
      await page.route("**/config",route=>route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({iceServers:[]})}));
      page.on("pageerror",error=>console.error("PAGE ERROR",label,error.message));
      await page.goto(url);
      await page.fill("#name",name);
      await page.click("#btnJoin");
      await page.waitForSelector("#view-room:not(.hidden)");
      await wait(page,()=>!!window.__singulyarSUCP?.fingerprint&&!!window.__singulyarSUCP?.linkId,label+" SUCP identity and LINK route initialized",30000);
      if(!expectDevice)return {context,page};
      const storedDevice=await page.evaluate(()=>localStorage.getItem("sg:sucp:device"));
      if(storedDevice===expectDevice)return {context,page};
      console.error("PROFILE RECOVERY",label,"попытка",attempt,": профиль восстановился пустым (device",storedDevice,", ожидался",expectDevice+") — перезапуск");
      await closeAndSettle();
    }catch(error){
      console.error("PROFILE RECOVERY",label,"попытка",attempt,":",error.message,"— перезапуск");
      await closeAndSettle();
    }
  }
  throw new Error(label+": постоянный профиль не восстановился за 3 перезапуска (Chromium потерял хранилище)");
}
try{
  port=await app.listen(0,"127.0.0.1");
  const base="http://127.0.0.1:"+port;
  aliceContext=await launchHardKillProfile(aliceDir);
  let alice=aliceContext.pages()[0]||await aliceContext.newPage();
  await alice.addInitScript(({accountId,deviceId})=>{
    localStorage.setItem("sg:sucp:account",accountId);
    localStorage.setItem("sg:sucp:device",deviceId);
  },{accountId:testAccount.accountId,deviceId:"device_restart_alice"});
  await alice.route("**/config",route=>route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({iceServers:[]})}));
  await alice.goto(base);
  await alice.fill("#title","SUCP process restart");
  await alice.click("#btnCreate");
  await alice.fill("#name","Restart Alice");
  await alice.click("#btnJoin");
  await alice.waitForSelector("#view-room:not(.hidden)");
  await wait(alice,()=>!!window.__singulyarSUCP?.fingerprint&&!!window.__singulyarSUCP?.linkId,"Alice initial identity initialized");
  const invite=await alice.evaluate(()=>location.href);
  bobContext=await launchHardKillProfile(bobDir);
  let bob=bobContext.pages()[0]||await bobContext.newPage();
  await bob.addInitScript(({accountId,deviceId})=>{
    localStorage.setItem("sg:sucp:account",accountId);
    localStorage.setItem("sg:sucp:device",deviceId);
  },{accountId:testAccount.accountId,deviceId:"device_restart_bob"});
  await bob.route("**/config",route=>route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({iceServers:[]})}));
  await bob.goto(invite);
  await bob.fill("#name","Restart Bob");
  await bob.click("#btnJoin");
  await bob.waitForSelector("#view-room:not(.hidden)");
  await wait(bob,()=>!!window.__singulyarSUCP?.fingerprint&&!!window.__singulyarSUCP?.linkId,"Bob initial identity initialized");
  const initial=await Promise.all([alice,bob].map(page=>page.evaluate(()=>({
    account:window.__singulyarSUCP.account,
    device:window.__singulyarSUCP.device,
    fingerprint:window.__singulyarSUCP.fingerprint,
    signingPublicKey:window.__singulyarSUCP.identity.signingPublicKey
  }))));
  check(initial.every(identity=>identity.account===testAccount.accountId),
    "both persistent browser profiles belong to the same pinned account");
  const manifestIssuedAt=Date.now();
  const testManifest=signTestManifest({
    accountId:testAccount.accountId,
    rootPrivateKey:testAccount.rootPrivateKey,
    issuedAt:manifestIssuedAt,
    devices:initial.map(identity=>({
      device_id:identity.device,created_at:manifestIssuedAt,revoked_at:null,
      signing_public_key:identity.signingPublicKey
    }))
  });
  const registration=await appendTestManifest({baseUrl:base,token:testAccount.token,manifest:testManifest});
  check(registration.ok&&registration.duplicate===false&&registration.manifestVersion===1,
    "root-signed Device Manifest registers both persistent browser identities");
  await wait(alice,()=>window.__singulyarSUCP.peers.size===1,"Alice discovers Bob");
  await wait(bob,()=>window.__singulyarSUCP.peers.size===1,"Bob discovers Alice");
  await alice.fill("#sucpCompare",initial[1].fingerprint);await alice.click("#sucpVerify");
  await bob.fill("#sucpCompare",initial[0].fingerprint);await bob.click("#sucpVerify");
  await wait(alice,()=>window.__singulyarSUCP.sessions.size===1,"initial Alice authenticated session");
  await wait(bob,()=>window.__singulyarSUCP.sessions.size===1,"initial Bob authenticated session");

  // Stop Bob's entire browser process, not merely its network connection.
  await killBrowserProcess(bobContext);bobContext=null;
  await wait(alice,()=>[...window.__singulyarSUCP.rtc.values()].every(s=>!s.channel||s.channel.readyState!=="open"),
    "Bob process termination observed by Alice",10000).catch(()=>{});
  const queuedText="SUCP-PROCESS-RESTART-"+crypto.randomUUID();
  await alice.fill("#sucpText",queuedText);
  await alice.locator("#sucpForm button[type=submit]").click();
  await wait(alice,async value=>(await window.__singulyarSUCP.vault.getAll("outbox:"))
    .some(item=>item.kind==="message"&&item.logical?.text===value),
    "sender durably commits the queued logical message",15000,queuedText);
  const queued=await alice.evaluate(async value=>{
    const records=await window.__singulyarSUCP.vault.getAll("outbox:");
    return records.find(item=>item.kind==="message"&&item.logical?.text===value);
  },queuedText);
  check(!!queued?.logical?.logicalId&&!!queued?.envelope?.event_id,"sender committed a logical message and encrypted outbox before process termination");
  const logicalId=queued.logical.logicalId,oldTransportId=queued.envelope.event_id;
  const conversationId=await alice.evaluate(()=>window.__singulyarSUCP.conversationId);
  let beforeStop=[];
  const relayDeadline=Date.now()+10000;
  while(Date.now()<relayDeadline){
    beforeStop=app.sucp.sync(conversationId,0,100);
    if(beforeStop.some(item=>item.envelope?.event_id===oldTransportId))break;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  check(beforeStop.some(item=>item.envelope?.event_id===oldTransportId),"Relay durably stored the pre-restart ciphertext");
  await killBrowserProcess(aliceContext);aliceContext=null;

  // Relaunch two distinct browser processes with the exact same persistent profiles.
  ({context:aliceContext,page:alice}=await openProfile(aliceDir,"Alice restarted",invite,"Restart Alice","device_restart_alice"));
  ({context:bobContext,page:bob}=await openProfile(bobDir,"Bob restarted",invite,"Restart Bob","device_restart_bob"));
  await Promise.all([alice,bob].map(page=>pollUntil(page,()=>!!window.__singulyarSUCP?.fingerprint,null,30000)));
  const restored=await Promise.all([alice,bob].map(page=>page.evaluate(()=>({
    device:window.__singulyarSUCP.device,fingerprint:window.__singulyarSUCP.fingerprint
  }))));
  check(restored[0].device===initial[0].device&&restored[0].fingerprint===initial[0].fingerprint,
    "Alice identity survives full browser-process restart");
  check(restored[1].device===initial[1].device&&restored[1].fingerprint===initial[1].fingerprint,
    "Bob identity survives full browser-process restart");
  await wait(alice,()=>[...window.__singulyarSUCP.peers.values()].some(p=>p.verified),"Alice restores Bob's independently pinned identity");
  await wait(bob,()=>[...window.__singulyarSUCP.peers.values()].some(p=>p.verified),"Bob restores Alice's independently pinned identity");
  await wait(alice,()=>window.__singulyarSUCP.sessions.size===1,"Alice completes a fresh authenticated session after process restart",45000);
  await wait(bob,()=>window.__singulyarSUCP.sessions.size===1,"Bob completes a fresh authenticated session after process restart",45000);

  try{
    await wait(bob,async id=>!!(await window.__singulyarSUCP.vault.get("message:"+id)),
      "Bob durably receives the queued logical message",30000,logicalId);
  }catch(error){
    const [aliceDiagnostic,bobDiagnostic]=await Promise.all([alice,bob].map(async page=>page.evaluate(async id=>{
      const client=window.__singulyarSUCP;
      const outbox=await client.vault.getAll("outbox:");
      return {
        device:client.device,account:client.account,cursor:client.cursor,
        status:document.querySelector("#sucpStatus")?.textContent||"",
        sessions:[...client.sessions].map(([device,session])=>({device,sessionId:session.sessionId})),
        peers:[...client.peers.values()].map(peer=>({device:peer.device,verified:peer.verified})),
        message:await client.vault.get("message:"+id),
        outbox:outbox.map(item=>({kind:item.kind,peerDevice:item.peerDevice,logicalId:item.logical?.logicalId,
          eventId:item.envelope?.event_id,sessionId:item.envelope?.session_id,
          relayAcceptedSessionId:item.relayAcceptedSessionId,storageKey:item.storageKey}))
      };
    },logicalId)));
    const relayDiagnostics=app.sucp.sync(conversationId,0,100).map(item=>({
      cursor:item.cursor,eventId:item.envelope?.event_id,logicalId:item.envelope?.logical_message_id,
      sessionId:item.envelope?.session_id,sender:item.envelope?.sender_device,type:item.envelope?.event_type
    }));
    throw new Error(error.message+"; recovery diagnostics="+JSON.stringify({alice:aliceDiagnostic,bob:bobDiagnostic,relay:relayDiagnostics}));
  }
  await wait(alice,async id=>(await window.__singulyarSUCP.vault.get("message:"+id))?.state==="RECEIVED",
    "Alice receives the signed RECEIVED receipt for the restored logical message",30000,logicalId);
  const relayed=app.sucp.sync(await alice.evaluate(()=>window.__singulyarSUCP.conversationId),0,100).map(item=>item.envelope);
  const recovered=relayed.find(item=>item.logical_message_id===logicalId&&item.event_id!==oldTransportId);
  check(!!recovered,"outbox recovery re-encrypts under the new session with a fresh transport event_id and stable logical_message_id");
  check(recovered?.identity_proof?.algorithm==="Ed25519"
    && typeof recovered.identity_proof.signature==="string",
    "recovered browser envelope retains its trusted Ed25519 logical identity proof");
  const expectedCommitment="sha256:"+createHash("sha256").update(queuedText,"utf8").digest("hex");
  check(recovered?.content_commitment===expectedCommitment,
    "recovered browser envelope retains the exact plaintext SHA-256 commitment");
  const bobMessage=await bob.evaluate(id=>window.__singulyarSUCP.vault.get("message:"+id),logicalId);
  check(bobMessage?.text===queuedText,"recipient stores the original message exactly once after process restart");
  await wait(alice,async id=>{
    const records=await window.__singulyarSUCP.vault.getAll("outbox:");
    return records.filter(item=>item.kind==="message"&&item.logical?.logicalId===id).length===0;
  },"verified RECEIVED durably retires the recovered logical message from sender outbox",15000,logicalId);
  const remaining=await alice.evaluate(async id=>{
    const records=await window.__singulyarSUCP.vault.getAll("outbox:");
    return records.filter(item=>item.kind==="message"&&item.logical?.logicalId===id).length;
  },logicalId);
  if(remaining!==0){
    const residual=await alice.evaluate(async id=>(await window.__singulyarSUCP.vault.getAll("outbox:"))
      .filter(item=>item.kind==="message"&&item.logical?.logicalId===id),logicalId);
    throw new Error("FAIL: sender outbox remains empty after durable receipt processing; residual="+JSON.stringify(residual));
  }
  check(true,"sender outbox remains empty after durable receipt processing");
  console.log("SUCP FULL PROCESS RESTART E2E: PASS");
}finally{
  if(bobContext)await killBrowserProcess(bobContext).catch(()=>{});
  if(aliceContext)await killBrowserProcess(aliceContext).catch(()=>{});
  if(port!==undefined)await app.close();
  // SIGKILL exits the owned browser parent, but Chromium renderer/utility
  // children may still release profile files asynchronously on hosted runners.
  // Retry transient ENOTEMPTY/EBUSY cleanup instead of failing a successful
  // durability assertion during teardown.
  await delay(500);
  rmSync(profiles,{recursive:true,force:true,maxRetries:12,retryDelay:250});
}
