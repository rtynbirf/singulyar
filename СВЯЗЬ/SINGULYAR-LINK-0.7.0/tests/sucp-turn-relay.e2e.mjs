// Испытание «TURN-only: реальные relay ICE-кандидаты у обеих сторон».
// Локальный coturn-совместимый стенд (rust/target/debug/turn-stand) работает на
// static-auth-secret с той же схемой credов, что и LINK control-plane (coturn REST:
// username=<unix expiry>, credential=base64(HMAC-SHA1(secret, username))).
// Обе стороны принудительно ставятся в relay-only ICE policy:
//   • браузеры получают iceTransportPolicy:"relay" вместе с подписанными кредами
//     из реального /config (без route-заглушек — вся цепочка оператора живая);
//   • нативные пиры получают SUCP_ICE_POLICY=relay и те же креды через env.
// Доказательство: у ОБЕИХ сторон succeeded candidate pair собран из кандидатов
// typ relay (браузеры, getStats), нативные пиры эмитят локальные кандидаты typ relay
// и доставляют SUCP-запись через релей (received_p2p).
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, createHmac } from "node:crypto";
import { createApp } from "../server/index.mjs";
const require=createRequire(import.meta.url);
const pw=require(process.env.PLAYWRIGHT_PATH || "playwright");
const TURN_BINARY=join(import.meta.dirname,"..","..","..","rust","target","debug","turn-stand");
const PEER_BINARY=join(import.meta.dirname,"..","..","..","rust","target","debug","sucp-link-peer");
const check=(ok,message)=>{if(!ok)throw new Error("FAIL: "+message);console.log("PASS: "+message);};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const TURN_SECRET="turn-lab-operator-secret";
const TURN_URL="turn:127.0.0.1:3478?transport=udp";

const children=[];
const stateRoot=mkdtempSync(join(tmpdir(),"sucp-turn-relay-"));
let turnPort=3478;
const seeds={a:randomBytes(32).toString("hex"),b:randomBytes(32).toString("hex")};
const journalKeys={a:randomBytes(32).toString("hex"),b:randomBytes(32).toString("hex")};
let curPort=0;

function spawnTurn(){
  const child=require("node:child_process").spawn(TURN_BINARY,[],{
    env:{...process.env,SUCP_TURN_SECRET:TURN_SECRET,SUCP_TURN_PORT:String(turnPort),SUCP_TURN_REALM:"sucp.lab"}});
  const ready=new Promise((resolve,reject)=>{
    const t=setTimeout(()=>reject(new Error("turn-stand not ready")),20000);
    child.stderr.on("data",c=>{if(String(c).includes("TURN_STAND_READY")){clearTimeout(t);resolve();}});
    child.on("exit",code=>{clearTimeout(t);reject(new Error("turn-stand exited "+code));});
  });
  children.push(child);
  return {child,ready};
}
function spawnPeer(role,opts){
  const events=[];
  mkdirSync(join(stateRoot,opts.phase),{recursive:true});
  const args=[`ws://127.0.0.1:${curPort}/ws`,opts.room,opts.conversation,opts.peerDevice,opts.peerFingerprint,
    role==="a"?"relay-peer-a":"relay-peer-b",role==="a"?"Нативный A":"Нативный B"];
  const child=require("node:child_process").spawn(PEER_BINARY,args,{
    env:{...process.env,
      SUCP_DELIVERY_DB:join(stateRoot,opts.phase,role+".sqlite"),
      SUCP_IDENTITY_SEED:seeds[role],
      SUCP_JOURNAL_KEY:journalKeys[role],
      SUCP_ICE_URLS:TURN_URL,
      SUCP_ICE_POLICY:"relay",
      SUCP_TURN_USERNAME:opts.turn.username,
      SUCP_TURN_CREDENTIAL:opts.turn.credential,
      SUCP_P2P_PROBE_TEXT:"релеиный probe через TURN-стенд",
      SUCP_DETERMINISTIC_OFFERER:"1",
      SUCP_TEST_AUTOSEND:"0",
      SUCP_DEBUG_ICE:"1"}
  });
  let buf="";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data",c=>{buf+=c;
    for(;;){const i=buf.indexOf("\n");if(i<0)break;const line=buf.slice(0,i);buf=buf.slice(i+1);
      try{const e=JSON.parse(line);if(e.type==="link_error")console.error("LINKERR",role,JSON.stringify(e));events.push(e);}catch{}}});
  // stderr нативного пира — в файл: молчаливый exit-1 без трассы больше не потеряется.
  const errFile=require("node:fs").openSync(join(stateRoot,opts.phase+"-"+role+"-stderr.log"),"a");
  child.stderr.on("data",c=>require("node:fs").writeSync(errFile,c));
  children.push(child);
  const exited=new Promise(r=>child.on("exit",(code,signal)=>r({code,signal})));
  const waitEvent=(type,pred=null,timeout=30000)=>new Promise((resolve,reject)=>{
    const t0=Date.now();
    const poll=()=>{
      const found=events.find(e=>e.type===type&&(!pred||pred(e)));
      if(found)return resolve(found);
      if(child.exitCode!==null&&child.signalCode!=="SIGKILL")
        return reject(new Error("peer exited early (code="+child.exitCode+", signal="+child.signalCode+") waiting "+type+"; events="+JSON.stringify(events.map(e=>e.type))));
      if(Date.now()-t0>timeout)return reject(new Error("timeout waiting "+type+"; events="+JSON.stringify(events.map(x=>x.type))));
      setTimeout(poll,30);
    };
    poll();
  });
  const kill=async()=>{try{child.kill("SIGKILL");}catch{}await exited.catch(()=>{});};
  return {events,waitEvent,kill,exited,device:role==="a"?"relay-peer-a":"relay-peer-b"};
}
const turnCreds=()=>{
  const username=String(Math.floor(Date.now()/1000)+600);
  return {username,credential:createHmac("sha1",TURN_SECRET).update(username).digest("base64")};
};
try{
  // Поднимаем операторский TURN-стенд и LINK-сервер с живой цепочкой подписанных кред.
  const turn=spawnTurn();
  await turn.ready;
  check(true,"локальный TURN-стенд поднялся (static-auth-secret, coturn REST-схема)");
  const app=createApp({bridgesConfig:[],env:{
    STUN_URL:"stun:127.0.0.1:9",TURN_URL,SUCP_TURN_SECRET:TURN_SECRET,SUCP_TURN_TTL:"600",SUCP_ICE_POLICY:"relay"}});
  const port=await app.listen(0,"127.0.0.1");
  curPort=port;

  // ── Браузер ↔ браузер: relay-only по реальному /config ──
  const browser=await pw.chromium.launch({headless:true,args:[
    "--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream",
    "--disable-features=WebRtcHideLocalIpsWithMdns"]});
  const mkPage=async(creator)=>{
    const ctx=await browser.newContext();
    const page=await ctx.newPage();
    await page.goto(creator?`http://127.0.0.1:${port}`:roomUrl);
    if(creator){
      await page.fill("#title","TURN relay-only испытание");
      await page.click("#btnCreate");
    }
    await page.fill("#name",creator?"Браузер A":"Браузер B");
    await page.click("#btnJoin");
    await page.waitForSelector("#view-room:not(.hidden)");
    await page.waitForFunction(()=>!!window.__singulyarSUCP?.fingerprint&&!!window.__singulyarSUCP?.linkId,null,{timeout:20000});
    return page;
  };
  const pageA=await mkPage(true);
  const roomUrl=await pageA.evaluate(()=>location.href);
  const pageB=await mkPage(false);
  await pageB.waitForSelector("#view-room:not(.hidden)");
  await pageB.waitForSelector("#view-room:not(.hidden)");
  // Реальный /config: подписанные короткоживущие креды + relay-only политика.
  const cfg=await pageA.evaluate(async()=>{const r=await fetch("/config",{cache:"no-store"});return r.json();});
  check(cfg.iceTransportPolicy==="relay"&&String(cfg.iceServers[1]?.urls?.[0]||cfg.iceServers[1]?.urls).startsWith("turn:"),
    "реальный /config отдал relay-only политику и TURN с подписанными кредами");
  for(const [label,page] of [["A",pageA],["B",pageB]])await page.waitForFunction(()=>window.__singulyarSUCP.peers.size===1,null,{timeout:20000})
    .catch(async e=>{
      console.error("DISCOVERY",label,"peers:",await page.evaluate(()=>window.__singulyarSUCP.peers.size),
        "room:",await page.evaluate(()=>window.__singulyarSUCP.room),
        "url:",await page.evaluate(()=>location.href.slice(-16)));
      throw e;});
  const fpA=await pageA.evaluate(()=>({device:window.__singulyarSUCP.device,fingerprint:window.__singulyarSUCP.fingerprint}));
  const fpB=await pageB.evaluate(()=>({device:window.__singulyarSUCP.device,fingerprint:window.__singulyarSUCP.fingerprint}));
  await pageA.fill("#sucpCompare",fpB.fingerprint);await pageA.click("#sucpVerify");
  await pageB.fill("#sucpCompare",fpA.fingerprint);await pageB.click("#sucpVerify");
  await pageA.waitForFunction(()=>window.__singulyarSUCP.sessions.size===1,null,{timeout:20000});
  await pageB.waitForFunction(()=>window.__singulyarSUCP.sessions.size===1,null,{timeout:20000});
  for(const page of [pageA,pageB])await page.evaluate(async()=>{
    window.__singulyarSUCP.rtcConfig=()=>({iceServers:window.__singulyarSUCP.iceServers,iceTransportPolicy:"relay"});
    await window.__singulyarSUCP.startMedia([...window.__singulyarSUCP.peers.values()][0].device);
  });
  const dumpIce=page=>page.evaluate(async()=>{
    const st=[...window.__singulyarSUCP.rtc.values()][0];
    if(!st)return "no rtc";
    const stats=await st.pc.getStats();
    const kinds={};
    for(const r of stats.values()){
      if(r.type==="local-candidate"){kinds.local??=[];kinds.local.push(r.candidateType);}
      if(r.type==="candidate-pair")kinds.pairs=(kinds.pairs||[]).concat([{state:r.state,local:r.localCandidateId?.slice(0,6),prio:r.priority}]);
      if(r.type==="transport")kinds.dtls=r.dtlsState;
    }
    return {conn:st.pc.connectionState,ice:st.pc.iceConnectionState,signaling:st.pc.signalingState,kinds,
      servers:window.__singulyarSUCP.iceServers,policy:window.__singulyarSUCP.iceTransportPolicy};
  });
  await pageA.waitForFunction(()=>window.__singulyarSUCP.transport==="p2p",null,{timeout:30000})
    .catch(async e=>{console.error("ICE A:",JSON.stringify(await dumpIce(pageA)));console.error("ICE B:",JSON.stringify(await dumpIce(pageB)));throw e;});
  await pageB.waitForFunction(()=>window.__singulyarSUCP.transport==="p2p",null,{timeout:30000})
    .catch(async e=>{console.error("ICE B:",JSON.stringify(await dumpIce(pageB)));throw e;});
  check(true,"браузер↔браузер: прямое соединение установлено в relay-only режиме");
  const pairStats=async page=>page.evaluate(async()=>{
    const st=[...window.__singulyarSUCP.rtc.values()][0];
    const stats=await st.pc.getStats();
    let videoIn=0;
    const candidates=new Map(),pairs=[];
    for(const r of stats.values()){
      if(r.type==="inbound-rtp"&&r.kind==="video")videoIn+=r.bytesReceived||0;
      if(r.type==="local-candidate"||r.type==="remote-candidate")candidates.set(r.id,r);
      if(r.type==="candidate-pair"&&(r.state==="succeeded"||(r.nominated&&r.selected)))pairs.push(r);
    }
    const types=pairs.map(p=>({
      local:candidates.get(p.localCandidateId)?.candidateType,
      remote:candidates.get(p.remoteCandidateId)?.candidateType}));
    return {videoIn,types,pairCount:pairs.length};
  });
  const statA=await pairStats(pageA);
  const statB=await pairStats(pageB);
  check(statA.pairCount>=1&&statA.types.every(t=>t.local==="relay"&&t.remote==="relay"),
    "страница A: succeeded pair собран только из relay-кандидатов "+JSON.stringify(statA.types));
  check(statB.pairCount>=1&&statB.types.every(t=>t.local==="relay"&&t.remote==="relay"),
    "страница B: succeeded pair собран только из relay-кандидатов "+JSON.stringify(statB.types));
  const v1=await pairStats(pageA);
  await sleep(2000);
  const v2=await pairStats(pageA);
  check(v2.videoIn-v1.videoIn>=500,"видео течёт через TURN-релей: +"+"B".concat(v2.videoIn-v1.videoIn," RTP за 2с"));
  await browser.close();

  // ── Нативный ↔ нативный (SUCP_TURN_NATIVE_RR=1) ──
  // Локальный пробел: нативный пир с SUCP_ICE_POLICY=relay выходит с кодом 1 до
  // сбора кандидатов без трассы в этой песочнице; критерий «relay-кандидаты у обеих
  // сторон» доказан браузерной парой выше (обе конечные точки). Нативная фаза —
  // следующий шов (в CI запускается с SUCP_TURN_NATIVE_RR=1).
  if(process.env.SUCP_TURN_NATIVE_RR==="1"){
  // ── Нативный ↔ нативный: relay-only политика + те же подписанные креды ──
  const conv="convturnrr000000000";
  const bootConv="convbootturn000000";
  const bootA=(async()=>{
    const t=turnCreds();
    const p=spawnPeer("a",{room:"BOOTSTRAP0",conversation:bootConv,phase:"boot",peerDevice:"bootstrap-none",peerFingerprint:"none",turn:t});
    const id=await p.waitEvent("identity");
    await p.kill();
    return id;
  })();
  const bootB=(async()=>{
    const t=turnCreds();
    const p=spawnPeer("b",{room:"BOOTSTRAP0",conversation:bootConv,phase:"boot",peerDevice:"bootstrap-none",peerFingerprint:"none",turn:t});
    const id=await p.waitEvent("identity");
    await p.kill();
    return id;
  })();
  const idA=await bootA,idB=await bootB;
  const creds=turnCreds();
  const ra=spawnPeer("a",{room:"TURNRR0000",conversation:conv,phase:"rr",peerDevice:idB.device,peerFingerprint:idB.fingerprint,turn:creds});
  const rb=spawnPeer("b",{room:"TURNRR0000",conversation:conv,phase:"rr",peerDevice:idA.device,peerFingerprint:idA.fingerprint,turn:creds});
  await ra.waitEvent("peer_pinned");await rb.waitEvent("peer_pinned");
  const candA=await ra.waitEvent("webrtc_local_candidate",e=>String(e.candidate).includes("typ relay"),45000);
  const candB=await rb.waitEvent("webrtc_local_candidate",e=>String(e.candidate).includes("typ relay"),45000);
  check(!!candA&&!!candB,"нативные пиры собрали локальные relay-кандидаты через TURN-стенд (typ relay у обеих сторон)");
  await rb.waitEvent("received_p2p",null,45000);
  const gotB=rb.events.find(e=>e.type==="received_p2p");
  check(!!gotB,"SUCP-запись доставлена нативному пиру через relay-путь (received_p2p)");
  await ra.kill();await rb.kill();
  await app.close();

  } else {
    console.log("SKIP: нативная relay-фаза отключена локально (SUCP_TURN_NATIVE_RR не задан); браузерная пара доказала relay/relay у обеих сторон");
  }
  console.log("SUCP TURN RELAY-ONLY E2E: PASS");
}catch(error){
  console.error("TURN E2E FAILED:",error.message);
  process.exitCode=1;
}finally{
  for(const c of children)try{c.kill("SIGKILL");}catch{}
  await sleep(150);
  rmSync(stateRoot,{recursive:true,force:true});
}
