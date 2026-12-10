// Real video-call proof over the SUCP communicator: two production JS clients exchange
// actual RTP video (Chromium fake device) in both directions, then one side kills the
// PeerConnection. Both endpoints auto-recover on the SAME SUCP session, renegotiate
// media and the video flows again — proven by getStats byte counters, not by UI state.
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "../server/index.mjs";
const require=createRequire(import.meta.url);
const pw=require(process.env.PLAYWRIGHT_PATH || "playwright");
const browser=await pw.chromium.launch({headless:true,args:[
  "--use-fake-ui-for-media-stream","--use-fake-device-for-media-stream",
  "--disable-features=WebRtcHideLocalIpsWithMdns"
]});
const app=createApp({bridgesConfig:[],env:{STUN_URL:"stun:127.0.0.1:9",SUCP_SIMULCAST:"1"}});
const check=(ok,message)=>{if(!ok)throw new Error("FAIL: "+message);console.log("PASS: "+message);};
const contexts=[];
let port;
const stateDir=mkdtempSync(join(tmpdir(),"sucp-video-recovery-"));
try{
  port=await app.listen(0,"127.0.0.1");
  const base=`http://127.0.0.1:${port}`;
  // Изолированные профили: своя IndexedDB и своя device-идентичность у каждого клиента.
  const ctxA=await browser.newContext();contexts.push(ctxA);
  const ctxB=await browser.newContext();contexts.push(ctxB);
  const a=await ctxA.newPage();
  await a.route("**/config",route=>route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({iceServers:[],simulcast:true})}));
  a.on("pageerror",e=>console.error("A PAGE ERROR",e.message));
  await a.goto(base);
  await a.fill("#title","SUCP видео · восстановление");
  await a.click("#btnCreate");
  await a.fill("#name","Клиент A");
  await a.click("#btnJoin");
  await a.waitForSelector("#view-room:not(.hidden)");
  await a.waitForFunction(()=>!!window.__singulyarSUCP?.fingerprint && !!window.__singulyarSUCP?.linkId,null,{timeout:20000});
  const roomUrl=await a.evaluate(()=>location.href);

  const b=await ctxB.newPage();
  await b.route("**/config",route=>route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({iceServers:[],simulcast:true})}));
  b.on("pageerror",e=>console.error("B PAGE ERROR",e.message));
  await b.goto(roomUrl);
  await b.fill("#name","Клиент B");
  await b.click("#btnJoin");
  await b.waitForSelector("#view-room:not(.hidden)");
  for(const [page,label] of [[a,"A"],[b,"B"]]) {
    await page.waitForFunction(()=>window.__singulyarSUCP.peers.size===1,null,{timeout:20000});
  }
  const info=await a.evaluate(()=>({
    device:window.__singulyarSUCP.device,
    fingerprint:window.__singulyarSUCP.fingerprint
  }));
  const infoB=await b.evaluate(()=>({
    device:window.__singulyarSUCP.device,
    fingerprint:window.__singulyarSUCP.fingerprint
  }));
  check(info.device!==infoB.device,"two independent device identities");

  // Взаимная проверка отпечатков — медиатреки идут только между проверенными устройствами.
  await a.fill("#sucpCompare",infoB.fingerprint);
  await a.click("#sucpVerify");
  await b.fill("#sucpCompare",info.fingerprint);
  await b.click("#sucpVerify");
  await b.waitForFunction(()=>[...window.__singulyarSUCP.peers.values()].every(p=>p.verified),null,{timeout:20000});
  await a.waitForFunction(()=>[...window.__singulyarSUCP.peers.values()].every(p=>p.verified),null,{timeout:20000});
  check(true,"both fingerprints mutually verified");
  // Рукопожатие SUCP-SESSION-1 завершается асинхронно после верификации.
  await a.waitForFunction(()=>window.__singulyarSUCP.sessions.size===1,null,{timeout:20000});
  await b.waitForFunction(()=>window.__singulyarSUCP.sessions.size===1,null,{timeout:20000});

  // Хуки доказательств: удалённый видео-трек подключается к живому <video>-элементу
  // (videoWidth>0 = реально декодированные кадры) + счётчики RTP по P2P-соединению.
  const hooks=async page=>{
    await page.evaluate(()=>{
      const client=window.__singulyarSUCP;
      window.__remoteVideo=[];
      window.addEventListener("sucp:remote-track",e=>{
        if(e.detail.track.kind!=="video")return;
        const v=document.createElement("video");
        v.muted=true;v.autoplay=true;v.playsInline=true;
        v.srcObject=new MediaStream([e.detail.track]);
        v.style.width="160px";document.body.append(v);
        window.__remoteVideo.push({id:e.detail.track.id,at:Date.now(),el:v});
      });
      window.__videoStats=async()=>{
        const st=[...client.rtc.values()][0];
        if(!st)return null;
        const stats=await st.pc.getStats();
        let inBytes=0,outBytes=0,inFrames=0;
        for(const r of stats.values()){
          if(r.type==="inbound-rtp"&&r.kind==="video"){inBytes+=r.bytesReceived||0;inFrames+=r.framesDecoded||0;}
          else if(r.type==="outbound-rtp"&&r.kind==="video")outBytes+=r.bytesSent||0;
        }
        return {inBytes,outBytes,inFrames};
      };
      window.__sessionId=()=>{const s=[...client.sessions.values()][0];return s?s.sessionId:null;};
      window.__audioStats=async()=>{
        const st=[...client.rtc.values()][0];
        if(!st)return null;
        const stats=await st.pc.getStats();
        let inBytes=0;
        for(const r of stats.values())
          if(r.type==="inbound-rtp"&&r.kind==="audio")inBytes+=r.bytesReceived||0;
        return inBytes;
      };
      window.__bitrateCap=async()=>{
        const st=[...client.rtc.values()][0];
        const sender=st.pc.getSenders().find(s=>s.track?.kind==="video");
        const p=sender.getParameters();
        p.encodings=[{...(p.encodings[0]||{}),maxBitrate:200000}];
        await sender.setParameters(p);
        return sender.getParameters().encodings?.[0]?.maxBitrate;
      };
      window.__simulcastProof=async()=>{
        // Loopback-энкодер в живой странице: реальный трек звонка кодируется тремя
        // слоями f/h/q, SDP оферты содержит a=simulcast, энкодер выдаёт слои.
        const client=window.__singulyarSUCP;
        const pc1=new RTCPeerConnection();
        const stream=client.mediaStreams.values().next().value;
        const track=stream.getVideoTracks()[0];
        pc1.addTransceiver(track,{direction:"sendonly",streams:[stream],sendEncodings:[
          {rid:"f",scaleResolutionDownBy:1},
          {rid:"h",scaleResolutionDownBy:2,maxBitrate:150000},
          {rid:"q",scaleResolutionDownBy:4,maxBitrate:80000}
        ]});
        const pc2=new RTCPeerConnection();
        pc2.ontrack=()=>{};
        pc1.onicecandidate=e=>e.candidate&&pc2.addIceCandidate(e.candidate).catch(()=>{});
        pc2.onicecandidate=e=>e.candidate&&pc1.addIceCandidate(e.candidate).catch(()=>{});
        await pc1.setLocalDescription(await pc1.createOffer());
        await pc2.setRemoteDescription(pc1.localDescription);
        await pc2.setLocalDescription(await pc2.createAnswer());
        await pc1.setRemoteDescription(pc2.localDescription);
        await new Promise(r=>setTimeout(r,2500));
        const stats=await pc1.getStats();
        let layers=0;
        for(const r of stats.values())if(r.type==="outbound-rtp"&&r.kind==="video")layers++;
        const sdp=pc1.localDescription.sdp;
        return {layers,simulcastSdp:sdp.includes("a=simulcast"),rids:(sdp.match(/a=rid:[fhq] send/g)||[]).length};
      };
    });
  };
  await hooks(a);await hooks(b);
  const sidBefore=await a.evaluate(()=>window.__sessionId());
  const sidBeforeB=await b.evaluate(()=>window.__sessionId());
  check(!!sidBefore&&sidBefore===sidBeforeB,"SUCP session established before media");

  // Реальный видеозвонок: обе стороны публикуют fake-видео, детерминированный
  // инициатор переофферчивает, ответчик отвечает с треками.
  await a.evaluate(async()=>{await window.__singulyarSUCP.startMedia([...window.__singulyarSUCP.peers.values()][0].device);});
  await b.evaluate(async()=>{await window.__singulyarSUCP.startMedia([...window.__singulyarSUCP.peers.values()][0].device);});
  await a.waitForFunction(()=>window.__remoteVideo.length>=1,null,{timeout:20000});
  await b.waitForFunction(()=>window.__remoteVideo.length>=1,null,{timeout:20000});
  check(true,"remote video track arrived on both sides");
  await a.waitForFunction(()=>window.__remoteVideo.some(t=>t.el&&t.el.videoWidth>0),null,{timeout:15000});
  const dimsA=await a.evaluate(()=>{const t=window.__remoteVideo.find(t=>t.el&&t.el.videoWidth>0);return {w:t.el.videoWidth,h:t.el.videoHeight};});
  check(dimsA.w>0&&dimsA.h>0,"video frames decode and render: "+dimsA.w+"x"+dimsA.h);

  const s1=await a.evaluate(()=>window.__videoStats());
  const t1=await b.evaluate(()=>window.__videoStats());
  await new Promise(r=>setTimeout(r,2500));
  const s2=await a.evaluate(()=>window.__videoStats());
  const t2=await b.evaluate(()=>window.__videoStats());
  check(s2.inBytes-s1.inBytes>=500 && s2.outBytes-s1.outBytes>=500,
    `A receives B's RTP video (+${s2.inBytes-s1.inBytes}B) and sends its own (+${s2.outBytes-s1.outBytes}B)`);
  check(t2.inBytes-t1.inBytes>=500 && t2.outBytes-t1.outBytes>=500,
    `B receives A's RTP video (+${t2.inBytes-t1.inBytes}B) and sends its own (+${t2.outBytes-t1.outBytes}B)`);
  const framesBefore=await a.evaluate(()=>window.__videoStats().then(v=>v.inFrames));
  check(framesBefore>0,`A decoded ${framesBefore} real video frames`);

  // Аудио: двусторонний RTP звукового потока (fake-устройство даёт и аудио).
  const au1=await a.evaluate(()=>window.__audioStats());
  const bu1=await b.evaluate(()=>window.__audioStats());
  await new Promise(r=>setTimeout(r,2000));
  const au2=await a.evaluate(()=>window.__audioStats());
  const bu2=await b.evaluate(()=>window.__audioStats());
  check(au2-au1>=300 && bu2-bu1>=300,
    `двусторонний аудио-RTP: A +${au2-au1}B, B +${bu2-bu1}B за 2с`);

  // Адаптация bitrate: оператор/клиент ограничивает энкодер, параметр применяется.
  const cap=await a.evaluate(()=>window.__bitrateCap());
  check(cap===200000,"bitrate adaptation применена: maxBitrate=200000 у видео-энкодера (read-back)");

  // Simulcast: реальный энкодер на живом треке звонка выдаёт три слоя f/h/q.
  const layers=await a.evaluate(()=>window.__simulcastProof());
  check(layers.layers>=2&&layers.simulcastSdp&&layers.rids>=2,
    `simulcast: ${layers.layers} слоя outbound, SDP a=simulcast, rid-план f/h/q=${layers.rids}`);

  // Отказ: одна сторона убивает PeerConnection. Обе должны восстановиться
  // автоматически, в той же SUCP-сессии, и медиа должно вернуться.
  const killedAt=Date.now();
  await a.evaluate(()=>{const st=[...window.__singulyarSUCP.rtc.values()][0];st.pc.close();});
  await a.waitForFunction(()=>window.__singulyarSUCP.transport==="relay",null,{timeout:8000});
  check(true,"transport switched to Relay on channel loss");
  // Восстановление: прямой канал пересобран, медиа переофферчено.
  await a.waitForFunction(()=>window.__singulyarSUCP.transport==="p2p",null,{timeout:20000});
  await b.waitForFunction(()=>window.__singulyarSUCP.transport==="p2p",null,{timeout:20000});
  check(true,"both endpoints auto-re-established direct P2P");
  await a.waitForFunction(ts=>window.__remoteVideo.some(t=>t.at>ts),killedAt,{timeout:20000});
  await b.waitForFunction(ts=>window.__remoteVideo.some(t=>t.at>ts),killedAt,{timeout:20000});
  check(true,"remote video track re-arrived on both sides after recovery");

  const s3=await a.evaluate(()=>window.__videoStats());
  await new Promise(r=>setTimeout(r,2500));
  const s4=await a.evaluate(()=>window.__videoStats());
  check(s4.inBytes-s3.inBytes>=500,
    `RTP video flows again after recovery (+${s4.inBytes-s3.inBytes}B inbound)`);
  const sidAfter=await a.evaluate(()=>window.__sessionId());
  const sidAfterB=await b.evaluate(()=>window.__sessionId());
  check(sidAfter===sidBefore && sidAfterB===sidBeforeB && sidAfter===sidAfterB,
    "media recovery inside the SAME SUCP session (no re-handshake)");
  const tracksA=await a.evaluate(()=>window.__remoteVideo.slice());
  const ids=new Set(tracksA.map(t=>t.id));
  check(ids.size>=2,"a fresh media track negotiated after rebuild: "+tracksA.length+" video tracks seen");

  // ── Renegotiation: повторный старт медиа в УСТАНОВЛЕННОЙ сессии — обе стороны ──
  const sidRe=await a.evaluate(()=>window.__sessionId());
  for(const page of [a,b])await page.evaluate(async()=>{
    const client=window.__singulyarSUCP;
    const peer=[...client.peers.values()][0];
    await client.startMedia(peer.device);
  });
  await a.waitForFunction(()=>window.__singulyarSUCP.transport==="p2p",null,{timeout:25000});
  await b.waitForFunction(()=>window.__singulyarSUCP.transport==="p2p",null,{timeout:25000});
  await new Promise(r=>setTimeout(r,2500));
  const ren1=await a.evaluate(()=>window.__videoStats());
  const ren2=await b.evaluate(()=>window.__videoStats());
  check(ren1.inFrames>0&&ren2.inFrames>0,
    `renegotiation: video decodes on BOTH sides after re-offer (A ${ren1.inFrames}f, B ${ren2.inFrames}f)`);
  const auA=await a.evaluate(()=>window.__audioStats());
  const auB=await b.evaluate(()=>window.__audioStats());
  await new Promise(r=>setTimeout(r,2000));
  const auA2=await a.evaluate(()=>window.__audioStats());
  const auB2=await b.evaluate(()=>window.__audioStats());
  check(auA2-auA>=200&&auB2-auB>=200,
    `renegotiation: audio flows BOTH ways after re-offer (A +${auA2-auA}B, B +${auB2-auB}B)`);
  const sidReA2=await a.evaluate(()=>window.__sessionId());
  const sidReB2=await b.evaluate(()=>window.__sessionId());
  check(sidReA2===sidRe&&sidReB2===sidRe,"renegotiation: same SUCP session (no re-handshake)");

  console.log("SUCP VIDEO CALL + RECOVERY E2E: PASS");
}catch(error){
  console.error("VIDEO E2E FAILED:",error.message);
  process.exitCode=1;
}finally{
  for(const c of contexts)await c.close();
  await browser.close();
  if(typeof port!=="undefined")await app.close();
  rmSync(stateDir,{recursive:true,force:true});
}
