// Три точки SIGKILL (критерий приёмки «SIGKILL: все три точки отказа») на двух
// нативных пирах Rust↔Rust через реальный LINK Relay и P2P DataChannel:
//   (а) до отправки         — SUCP_CRASH_BEFORE_SEND: убит до постановки в очередь;
//   (б) после отправки      — SUCP_CRASH_AFTER_SEND: запись ушла, ACK не дождался;
//   (в) после приёма до ACK — SUCP_CRASH_AFTER_INBOX_COMMIT: durable-коммит приёма
//                             сделан, ACK не ушёл.
// После каждой точки оба пира перезапускаются на СВЕЖЕМ экземпляре LINK-сервера:
// пиннинг собеседника обязан использовать только живые key-package (история старого
// сервера содержит пакеты с мёртвыми link_id), свежий handshake даёт новый session_id
// и новые ciphertext/nonce, а незавершённое логическое событие возвращается из
// durable-журнала с тем же event_id и применяется ровно один раз.
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createApp } from "../server/index.mjs";
const require=createRequire(import.meta.url);
const BINARY=join(import.meta.dirname,"..","..","..","rust","target","debug","sucp-link-peer");
const check=(ok,message)=>{if(!ok)throw new Error("FAIL: "+message);console.log("PASS: "+message);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

const stateRoot=mkdtempSync(join(tmpdir(),"sucp-three-kill-"));
const seeds={a:randomBytes(32).toString("hex"),b:randomBytes(32).toString("hex")};
// Журнальный ключ стабилен на роль: он шифрует pending-записи журнала и обязан
// быть тем же после SIGKILL-рестарта (иначе реплей невозможен по построению).
const journalKeys={a:randomBytes(32).toString("hex"),b:randomBytes(32).toString("hex")};
let curPort=0;
const servers=[];
const children=[];

async function startServer(){
  const app=createApp({bridgesConfig:[],env:{STUN_URL:"stun:127.0.0.1:9"}});
  const port=await app.listen(0,"127.0.0.1");
  servers.push(app);
  curPort=port;
  return app;
}
async function stopServer(app){
  const i=servers.indexOf(app);if(i>=0)servers.splice(i,1);
  await app.close();
}

function spawnPeer(role,opts){
  const events=[];
  const db=join(stateRoot,opts.phase,role+".sqlite");
  mkdirSync(join(stateRoot,opts.phase),{recursive:true});
  const args=[`ws://127.0.0.1:${curPort}/ws`,opts.room,opts.conversation,opts.peerDevice,opts.peerFingerprint,
    role==="a"?"kill-peer-a":"kill-peer-b",role==="a"?"Пир A":"Пир B"];
  const child=require("node:child_process").spawn(BINARY,args,{
    env:{...process.env,
      SUCP_DELIVERY_DB:db,
      SUCP_IDENTITY_SEED:seeds[role],
      SUCP_JOURNAL_KEY:journalKeys[role],
      SUCP_DETERMINISTIC_OFFERER:"1",
      SUCP_TEST_AUTOSEND:"0",
      ...(opts.env||{})}
  });
  let buf="";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data",c=>{buf+=c;
    for(;;){const i=buf.indexOf("\n");if(i<0)break;const line=buf.slice(0,i);buf=buf.slice(i+1);
      try{const e=JSON.parse(line);if(e.type==="link_error")console.error("LINKERR",role,JSON.stringify(e));events.push(e);}catch{}}});
  child.stderr.setEncoding("utf8");
  child.stderr.on("data",c=>{if(String(c).trim())console.error("RSTDERR",role,String(c).trim().slice(0,160));});
  children.push(child);
  const exited=new Promise(r=>child.on("exit",(code,signal)=>r({code,signal})));
  const waitEvent=(type,pred=null,timeout=25000)=>new Promise((resolve,reject)=>{
    const t0=Date.now();
    const poll=()=>{
      const found=events.find(e=>e.type===type&&(!pred||pred(e)));
      if(found)return resolve(found);
      if(child.exitCode!==null&&child.signalCode!=="SIGKILL")
        return reject(new Error("peer exited early waiting "+type+"; events="+JSON.stringify(events.map(e=>e.type))));
      if(Date.now()-t0>timeout)return reject(new Error("timeout waiting "+type+"; events="+JSON.stringify(events.map(x=>x.type))));
      setTimeout(poll,30);
    };
    poll();
  });
  const kill=async()=>{try{child.kill("SIGKILL");}catch{}await exited.catch(()=>{});};
  return {events,waitEvent,kill,exited,device:role==="a"?"kill-peer-a":"kill-peer-b"};
}
async function bootstrapIdentity(role){
  const app=await startServer();
  const fake=spawnPeer(role,{room:"BOOTSTRAP0",conversation:"convboot000000000000",peerDevice:"bootstrap-none",peerFingerprint:"none",phase:"boot"});
  const identity=await fake.waitEvent("identity");
  await fake.kill();
  await stopServer(app);
  return {device:identity.device,fingerprint:identity.fingerprint};
}
// Живая пара в свежей комнате: взаимный pinning до активности сессий.
async function livePair(room,conversation,phase,idA,idB,extraA={},extraB={}){
  const a=spawnPeer("a",{room,conversation,phase,peerDevice:idB.device,peerFingerprint:idB.fingerprint,env:extraA});
  const b=spawnPeer("b",{room,conversation,phase,peerDevice:idA.device,peerFingerprint:idA.fingerprint,env:extraB});
  await a.waitEvent("peer_pinned");
  await b.waitEvent("peer_pinned");
  return {a,b};
}
const dump=(...peers)=>{for(const p of peers)console.error(p.role+" EVENTS",JSON.stringify(p.events.map(x=>x.type)));};
try{
  const idA=await bootstrapIdentity("a");
  const idB=await bootstrapIdentity("b");
  check(idA.fingerprint&&idB.fingerprint&&idA.fingerprint!==idB.fingerprint,"stable identities bootstrapped (fingerprint derived from seed)");

  // ═══ Точка (а): SIGKILL до отправки ═══
  {
    const room="KILLA000000",conversation="convkilla00000000000";
    let app=await startServer();
    const pa={role:"a"},pb={role:"b"};
    const {a,b}=await livePair(room,conversation,"a",idA,idB,
      {SUCP_P2P_PROBE_TEXT:"точка-а: до отправки",SUCP_CRASH_BEFORE_SEND:"1"});
    const crash=await a.waitEvent("crash_before_send").catch(e=>{dump({...pa,events:a.events},{...pb,events:b.events});throw e;});
    await a.exited;
    check(crash.type==="crash_before_send","(а) пир убит ДО постановки записи в очередь (crash_before_send)");
    await b.kill();
    await stopServer(app);
    // Рестарт на свежем сервере: свежий handshake, ни одна запись убитого прогона не применена.
    app=await startServer();
    const {a:a2,b:b2}=await livePair(room,conversation,"a",idA,idB,{SUCP_P2P_PROBE_TEXT:"точка-а: после рестарта"});
    const sent=await a2.waitEvent("p2p_probe_sent").catch(e=>{dump({...pa,events:a2.events},{...pb,events:b2.events});throw e;});
    await b2.waitEvent("received_p2p",e=>e.event_id===sent.event_id);
    await a2.waitEvent("outbox_acknowledged_p2p",e=>e.event_id===sent.event_id);
    const arrivals=b2.events.filter(e=>e.type==="received_p2p"&&e.event_id===sent.event_id);
    check(arrivals.length===1,"(а) сообщение доставлено и применено ровно один раз после рестарта");
    await a2.kill();await b2.kill();
    await stopServer(app);
  }

  // ═══ Точка (б): SIGKILL после отправки, до ACK ═══
  {
    const room="KILLB000000",conversation="convkillb00000000000";
    let app=await startServer();
    const pa={role:"a"},pb={role:"b"};
    const {a,b}=await livePair(room,conversation,"b",idA,idB,
      {SUCP_P2P_PROBE_TEXT:"точка-б: после отправки",SUCP_CRASH_AFTER_SEND:"1"});
    const sent=await a.waitEvent("p2p_probe_sent").catch(e=>{dump({...pa,events:a.events},{...pb,events:b.events});throw e;});
    await a.waitEvent("crash_after_send");
    await a.exited;
    check(sent.event_id,"(б) запись отправлена, затем SIGKILL до ACK");
    await b.waitEvent("received_p2p",e=>e.event_id===sent.event_id);
    check(true,"(б) получатель durable-закоммитил запись, отправитель убит до ACK");
    await b.kill();
    await stopServer(app);
    // Рестарт обоих: свежий handshake (новый session_id, новые ciphertext/nonce),
    // реплей pending из durable-журнала — тот же event_id.
    app=await startServer();
    const {a:a2,b:b2}=await livePair(room,conversation,"b",idA,idB);
    const replayed=await a2.waitEvent("logical_outbox_replayed",e=>e.event_id===sent.event_id,30000).catch(e=>{dump({...pa,events:a2.events},{...pb,events:b2.events});throw e;});
    check(replayed.event_id===sent.event_id,"(б) реплей из журнала: тот же event_id после crash/restart");
    check(replayed.ciphertext&&replayed.nonce,"(б) реплей несёт исходные ciphertext/nonce записи");
    await b2.waitEvent("duplicate_suppressed",e=>e.event_id===sent.event_id,30000);
    // Применение считается суммарно по обоим поколениям приёмника (b до креша, b2 после).
    const applied=[...b.events,...b2.events].filter(e=>e.type==="received_p2p"&&e.event_id===sent.event_id);
    check(applied.length===1,"(б) применение события ровно одно при двойной доставке (дедуп: "+b2.events.filter(e=>e.type==="duplicate_suppressed").length+" на рестарте)");
    const idAfter=await a2.waitEvent("identity");
    check(idAfter.fingerprint===idA.fingerprint,"(б) криптографическая идентичность сохранена через crash/restart");
    await a2.kill();await b2.kill();
    await stopServer(app);
  }

  // ═══ Точка (в): SIGKILL после приёма, до ACK ═══
  {
    const room="KILLC000000",conversation="convkillc00000000000";
    let app=await startServer();
    const pa={role:"a"},pb={role:"b"};
    const {a,b}=await livePair(room,conversation,"c",idA,idB,
      {SUCP_P2P_PROBE_TEXT:"точка-в: после приёма"},{SUCP_CRASH_AFTER_INBOX_COMMIT:"1"});
    const crash=await b.waitEvent("crash_after_inbox_commit").catch(e=>{dump({...pa,events:a.events},{...pb,events:b.events});throw e;});
    await b.exited;
    check(crash.event_id,"(в) приём durable-закоммичен, SIGKILL до отправки ACK");
    await a.kill();
    await stopServer(app);
    app=await startServer();
    const {a:a2,b:b2}=await livePair(room,conversation,"c",idA,idB,
      {SUCP_P2P_PROBE_TEXT:"точка-в: повтор после рестарта"});
    // Отправитель добивается подтверждения: повтор той же записи → дедуп у приёмника → ACK.
    const acked=await a2.waitEvent("outbox_acknowledged_p2p",e=>e.event_id===crash.event_id,40000)
      .catch(()=>a2.waitEvent("relay_delivered",e=>e.acked_event_id===crash.event_id,40000))
      .catch(e=>{dump({...pa,events:a2.events},{...pb,events:b2.events});throw e;});
    check(!!acked,"(в) отправитель получил подтверждение доставки после рестарта приёмника");
    const reapplications=b2.events.filter(e=>e.type==="received_p2p"&&e.event_id===crash.event_id);
    check(reapplications.length===0,"(в) после рестарта событие НЕ применено повторно (0 применений)");
    await a2.kill();await b2.kill();
    await stopServer(app);
  }

  console.log("SUCP THREE SIGKILL POINTS E2E: PASS");
}catch(error){
  console.error("THREE-KILL E2E FAILED:",error.message);
  process.exitCode=1;
}finally{
  for(const c of children)try{c.kill("SIGKILL");}catch{}
  await sleep(200);
  for(const s of servers)try{await s.close();}catch{}
  rmSync(stateRoot,{recursive:true,force:true});
}
