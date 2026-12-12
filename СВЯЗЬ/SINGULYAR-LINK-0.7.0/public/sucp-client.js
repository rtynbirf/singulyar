import { createEHCPlanMessage, verifyEHCPlanMessage } from "./ehc-binding.js";
import { createEHCDeliveredReceipt, verifyEHCTransportReceipt } from "./ehc-receipt.js";
import { createIdentity, fingerprint, encryptMessage, decryptMessage, signIdentity, verifyIdentitySignature, signEnvelope, verifyEnvelope, createSessionOffer, acceptSessionOffer, finishSessionOffer, verifySessionConfirmation, createSessionFinishAck, verifySessionFinishAck, encryptSessionRecord, decryptSessionRecord, securityStatus } from "./sucp-crypto.js";

const $ = id => document.getElementById(id);
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = bytes => { let s=""; for(const x of new Uint8Array(bytes)) s+=String.fromCharCode(x); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c=>c.charCodeAt(0));
const randomId = (n=18) => b64(crypto.getRandomValues(new Uint8Array(n))).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
const wait = ms => new Promise(r=>setTimeout(r,ms));

class LocalVault {
  constructor(name) { this.name=name; this.db=null; }
  async open() {
    if (!("indexedDB" in window)) return;
    this.db=await new Promise((resolve,reject)=>{
      const q=indexedDB.open("singulyar-sucp-v1",1);
      q.onupgradeneeded=()=>{ const db=q.result; if(!db.objectStoreNames.contains("records")) db.createObjectStore("records",{keyPath:"key"}); };
      q.onsuccess=()=>resolve(q.result); q.onerror=()=>reject(q.error);
    });
  }
  async put(key,value) {
    if (!this.db) return;
    await new Promise((resolve,reject)=>{const t=this.db.transaction("records","readwrite");t.objectStore("records").put({key,value});t.oncomplete=resolve;t.onerror=()=>reject(t.error);});
  }
  async get(key) {
    if (!this.db) return null;
    return new Promise((resolve,reject)=>{const t=this.db.transaction("records","readonly");const q=t.objectStore("records").get(key);q.onsuccess=()=>resolve(q.result?.value ?? null);q.onerror=()=>reject(q.error);});
  }
  async getAll(prefix) {
    if (!this.db) return [];
    return new Promise((resolve,reject)=>{const t=this.db.transaction("records","readonly");const q=t.objectStore("records").getAll();q.onsuccess=()=>resolve(q.result.filter(x=>x.key.startsWith(prefix)).map(x=>x.value));q.onerror=()=>reject(q.error);});
  }
  async claimReplay(sessionId, epoch, senderDevice, sequence) {
    if (!this.db) throw new Error("Persistent replay protection requires IndexedDB");
    const key="replay:"+[sessionId,epoch,senderDevice,sequence].join(":");
    return new Promise((resolve,reject)=>{
      const t=this.db.transaction("records","readwrite");
      const store=t.objectStore("records");
      const q=store.get(key);
      let claimed=false;
      q.onsuccess=()=>{
        if(q.result) return;
        store.put({key,value:{sessionId,epoch,senderDevice,sequence,claimedAt:Date.now()}});
        claimed=true;
      };
      q.onerror=()=>reject(q.error);
      t.oncomplete=()=>resolve(claimed);
      t.onerror=()=>reject(t.error);
      t.onabort=()=>reject(t.error||new Error("Replay claim transaction aborted"));
    });
  }
}
function addStyle() {
  if ($("sucp-style")) return;
  const s=document.createElement("style");s.id="sucp-style";s.textContent=`
  #sucpPanel{margin:14px 0;padding:14px;border:1px solid var(--line,#bbb);border-radius:14px;background:var(--card,#fff);color:var(--text,inherit)}
  #sucpPanel input,#sucpPanel button{font:inherit;padding:9px;border-radius:8px}
  #sucpPanel input{min-width:0;flex:1;border:1px solid #999}
  #sucpPanel button{border:1px solid #888;background:transparent;cursor:pointer}
  #sucpPanel .sucp-row{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0}
  #sucpPanel .sucp-muted{font-size:.85em;opacity:.75}
  #sucpMessages{max-height:220px;overflow:auto;border:1px solid #9995;border-radius:8px;padding:8px}
  #sucpMessages p{overflow-wrap:anywhere;margin:6px 0;padding:6px;background:#8881;border-radius:6px}
  #sucpPeers{font-size:.9em;overflow-wrap:anywhere}`;
  document.head.append(s);
}
function makePanel() {
  addStyle();
  if ($("sucpPanel")) return;
  const panel=document.createElement("section");panel.id="sucpPanel";
  panel.innerHTML=`
    <h3>СИНГУЛЯР · SUCP экспериментальный канал</h3>
    <div id="sucpStatus" role="status">Инициализация…</div>
    <div class="sucp-muted">Ключ устройства: <code id="sucpFingerprint">—</code></div>
    <div id="sucpPeers">Участники SUCP: пока не обнаружены</div>
    <div class="sucp-row"><input id="sucpCompare" placeholder="Вставь отпечаток собеседника для сверки"><button id="sucpVerify">Сверить ключи</button></div>
    <div id="sucpVerifyResult" class="sucp-muted">Отпечаток нужно сравнить по независимому каналу. Самостоятельная проверка не выполняется.</div>
    <div id="sucpMessages" aria-live="polite"></div>
    <form id="sucpForm" class="sucp-row"><input id="sucpText" maxlength="4000" placeholder="Сообщение в SUCP"><button type="submit">Зашифровать и отправить</button></form>
    <div class="sucp-muted">Эксперимент: аутентифицированная эфемерная сессия SUCP, направленные ключи AES-GCM и защита от повтора в пределах активной сессии. Не аудировано; восстановление сессии и ratchet ещё не реализованы.</div>`;
  const anchor=$("chatForm")?.parentElement;
  if(anchor) anchor.insertBefore(panel,$("chatForm")); else $("view-room")?.prepend(panel);
}

class SUCPClient {
  constructor({room,name}) {
    this.room=room; this.name=name; this.conversationId="conv_"+room.replace(/[^A-Za-z0-9_-]/g,"").padEnd(16,"0").slice(0,40);
    this.vault=new LocalVault("sucp"); this.peers=new Map(); this.cursor=0; this.ws=null; this.pending=new Map(); this.linkId=null; this.rtc=new Map(); this.transport="relay";this.iceServers=[{urls:"stun:stun.l.google.com:19302"}];this.iceQueues=new Map();this.seenEvents=new Set();this.rtcStarting=new Set();this.sessionOffers=new Map();this.sessionPending=new Map();this.sessions=new Map();this.sessionStarting=new Set();this.pendingHandshakeSignals=new Map();
    this.account=localStorage.getItem("sg:sucp:account")||randomId(20);
    this.device=localStorage.getItem("sg:sucp:device")||randomId(14);
    localStorage.setItem("sg:sucp:account",this.account);localStorage.setItem("sg:sucp:device",this.device);
  }
  async start() {
    makePanel();
    try { await this.vault.open(); } catch(e) { this.status("IndexedDB недоступна: "+e.message); }
    this.identity=await this.vault.get("identity:local");
    if(!this.identity?.signingPrivateKey) { this.identity=await createIdentity(); await this.vault.put("identity:local",this.identity); }
    this.fingerprint=await fingerprint(this.identity.publicKey,this.identity.signingPublicKey);
    $("sucpFingerprint").textContent=this.fingerprint;
    $("sucpVerify").onclick=async()=>{const v=$("sucpCompare").value.toLowerCase().replace(/\s+/g,"");const peer=[...this.peers.values()].find(p=>p.fingerprint.toLowerCase().replace(/\s+/g,"")===v);if(!peer){$("sucpVerifyResult").textContent="Совпадений нет. Вставь полный отпечаток обнаруженного собеседника, сверенный по независимому каналу.";return;}peer.verified=true;await this.vault.put("peer:"+peer.device,peer);$("sucpVerifyResult").textContent="Отпечаток совпал с ключом "+peer.name+". Устройство отмечено проверенным.";this.renderPeers();this.drainPendingHandshakeSignals(peer).catch(e=>this.status("SUCP handshake: "+e.message));this.startSession(peer).catch(e=>this.status("SUCP handshake: "+e.message));this.startRtc(peer).catch(e=>this.status("P2P: "+e.message));};
    $("sucpForm").onsubmit=e=>{e.preventDefault();this.sendText($("sucpText").value.trim()).catch(err=>this.status("Ошибка: "+err.message));};
    await this.restore();
    await this.loadRtcConfig();
    this.connect();
  }
  status(s){const el=$("sucpStatus");if(el)el.textContent=s;}
  async loadRtcConfig(){try{const r=await fetch("/config",{cache:"no-store"});if(r.ok){const cfg=await r.json();if(Array.isArray(cfg.iceServers)&&cfg.iceServers.length)this.iceServers=cfg.iceServers;}}catch{}}
  rtcConfig(){return {iceServers:this.iceServers};}
  connect(){
    const url=(location.protocol==="https:"?"wss:":"ws:")+"//"+location.host+"/ws";
    const ws=new WebSocket(url);this.ws=ws;
    ws.onopen=()=>ws.send(JSON.stringify({type:"join",room:this.room,name:this.name+" · SUCP",needs:{}}));
    ws.onmessage=ev=>{let m;try{m=JSON.parse(ev.data)}catch{return}this.onMessage(m).catch(e=>this.status("Обработка: "+e.message));};
    ws.onclose=()=>{this.status("SUCP отключён; повторное подключение…");setTimeout(()=>this.connect(),1800);};
    ws.onerror=()=>this.status("Ошибка сетевого канала SUCP");
  }
  send(o){if(this.ws?.readyState!==WebSocket.OPEN)throw new Error("Нет соединения с релеем");this.ws.send(JSON.stringify(o));}
  async onMessage(m){
    if(m.type==="joined"){this.linkId=m.id;this.status("SUCP подключён · синхронизация");this.send({type:"sucp:sync",conversation_id:this.conversationId,after:this.cursor,limit:100});await this.publishKey();return;}
    if(m.type==="sucp:event"){await this.receive(m.envelope,m.cursor);return;}
    if(m.type==="signal" && m.payload?.sucpHandshake){await this.onHandshakeSignal(m.from,m.payload.sucpHandshake);return;}
    if(m.type==="signal" && m.payload?.sucpRtc){await this.onRtcSignal(m.from,m.payload.sucpRtc);return;}
    if(m.type==="sucp:sync-result"){for(const item of m.events||[])await this.receive(item.envelope,item.cursor);this.status("SUCP готов · "+this.peers.size+" ключ(ей) обнаружено");return;}
    if(m.type==="sucp:accepted"){const p=this.pending.get(m.event_id);if(p){this.pending.delete(m.event_id);this.status("Зашифрованное событие принято релеем · курсор "+m.cursor);}}
    if(m.type==="sucp:error"||m.type==="error")this.status("SUCP: "+(m.error||m.message));
  }
  baseMeta(type,scope="group"){
    return {conversation_id:this.conversationId,event_id:"evt_"+randomId(20),sender_account:this.account,sender_device:this.device,
      scope:{kind:"group",group_id:this.conversationId,epoch:0},event_type:type,content_type:"application/octet-stream"};
  }
  async publishKey(){
    const meta=this.baseMeta("key-package");
    const payload={account:this.account,device:this.device,name:this.name,linkId:this.linkId,publicKey:this.identity.publicKey,signingPublicKey:this.identity.signingPublicKey,fingerprint:this.fingerprint,issuedAt:Date.now(),protocol:"SUCP-IDENTITY-1"};
    const proof=await signIdentity(this.identity,payload);
    const packageData={payload,proof};
    const envelope={protocol:"sucp",version:1,...meta,crypto:{suite:"public-key-package-v1",nonce:"key-package-nonce"},ciphertext:b64(enc.encode(JSON.stringify(packageData)))};
    this.send({type:"sucp:publish",envelope});
    // Publish first so the relay binds the conversation, then sync again to close join races.
    this.send({type:"sucp:sync",conversation_id:this.conversationId,after:this.cursor,limit:100});
  }
  async receive(envelope,cursor){
    if(!envelope||envelope.conversation_id!==this.conversationId||envelope.sender_device===this.device)return;
    if(this.seenEvents.has(envelope.event_id)||await this.vault.get("message:"+envelope.event_id))return;
    if(envelope.event_type==="key-package"){
      try{
        const pkg=JSON.parse(dec.decode(unb64(envelope.ciphertext)));
        const raw=pkg.payload;
        if(!raw || !(await verifyIdentitySignature(raw,pkg.proof)) || JSON.stringify(raw.signingPublicKey)!==JSON.stringify(pkg.proof.publicKey)) { this.status("ОТКЛОНЕНО: подпись идентичности SUCP недействительна"); return; }
        const expectedFingerprint=await fingerprint(raw.publicKey,raw.signingPublicKey);
        if(raw.fingerprint!==expectedFingerprint){this.status("ОТКЛОНЕНО: fingerprint не соответствует ключам");return;}
        if(raw.device===this.device)return;
        const prior=this.peers.get(raw.device);
        if(prior && prior.fingerprint!==raw.fingerprint){this.status("ОТКЛОНЕНО: ключ устройства изменился; требуется повторная проверка");this.peers.set(raw.device,{...raw,verified:false});}
        const samePinnedKey=!!prior && prior.fingerprint===raw.fingerprint;
        this.peers.set(raw.device,{...raw,verified:samePinnedKey && !!prior.verified});
        await this.vault.put("peer:"+raw.device,this.peers.get(raw.device));this.seenEvents.add(envelope.event_id);this.cursor=Math.max(this.cursor,cursor||0);await this.vault.put("cursor:"+this.conversationId,this.cursor);this.renderPeers();
        if(this.peers.get(raw.device).verified){this.drainPendingHandshakeSignals(this.peers.get(raw.device)).catch(e=>this.status("SUCP handshake: "+e.message));this.startSession(this.peers.get(raw.device)).catch(e=>this.status("SUCP handshake: "+e.message));this.startRtc(this.peers.get(raw.device)).catch(e=>this.status("P2P: "+e.message));}
      }catch{}
      return;
    }
    if(envelope.event_type!=="message"&&envelope.event_type!=="receipt")return;
    const peer=this.peers.get(envelope.sender_device);
    if(!peer || !peer.verified)return this.status("Получено сообщение от неизвестного или непроверенного ключа — отклонено");
    try{
      if(await this.vault.get("message:"+envelope.event_id))return;
      let text;
      let session;
      if(envelope.crypto?.suite==="sucp-session-record-v1"){
        // LINK Relay accepts only the canonical SUCP v1 outer envelope. The
        // authenticated session record remains opaque inside its ciphertext.
        const record=JSON.parse(dec.decode(unb64(envelope.ciphertext)));
        session=this.sessions.get(peer.device);
        if(!session||session.sessionId!==record.session_id)throw new Error("Нет активной сессии для record");
        text=await decryptSessionRecord(session,record);
        const claimed=await this.vault.claimReplay(record.session_id,record.epoch,record.sender_device,record.sequence);
        if(!claimed)throw new Error("Persistent SUCP replay rejected");
      }else{
        // Legacy static-ECDH envelopes are deliberately rejected after session rollout.
        throw new Error("Отклонён неизвестный SUCP crypto suite");
      }
      if(envelope.event_type==="receipt"){
        const packet=JSON.parse(text);
        const original=await this.vault.get("ehc-provenance:"+packet.receipt.eventId);
        const expectedSession=this.sessions.get(peer.device);
        if(!original||!expectedSession)throw new Error("EHC receipt has no matching outbound plan/session");
        const verifiedReceipt=await verifyEHCTransportReceipt(packet.receipt,packet.proof,peer.signingPublicKey,{
          eventId:original.eventId,messageId:original.messageId,planDigest:original.planDigest,
          recipientId:original.recipientId,sessionRef:original.sessionRef,issuerId:peer.account,issuerDevice:peer.device
        });
        if(!verifiedReceipt.valid)throw new Error("EHC receipt rejected: "+verifiedReceipt.reason);
        await this.vault.put("ehc-receipt:"+packet.receipt.receiptId,{...packet.receipt,verificationResult:verifiedReceipt});
        this.seenEvents.add(envelope.event_id);this.cursor=Math.max(this.cursor,cursor||0);await this.vault.put("cursor:"+this.conversationId,this.cursor);
        this.status("Подтверждение получателя проверено: "+packet.receipt.messageId);
        return;
      }
      let displayText=text;
      if(envelope.content_type==="application/ehc+json"){
        const bound=await verifyEHCPlanMessage(text,envelope.event_id,{senderId:peer.account,recipientId:this.account});
        if(!bound.valid)throw new Error("EHC binding rejected: "+bound.reason);
        displayText=bound.message.text;
        await this.vault.put("ehc-provenance:"+envelope.event_id,{protocol:"EHC-SUCP-PROVENANCE/1.0",eventId:envelope.event_id,messageId:bound.message.messageId,planDigest:bound.planDigest,verifiedAt:new Date().toISOString(),senderDevice:envelope.sender_device});
        const receiptPacket=await createEHCDeliveredReceipt(this.identity,{eventId:envelope.event_id,messageId:bound.message.messageId,planDigest:bound.planDigest,recipientId:bound.message.plan.recipientId,sessionRef:session.sessionId,issuerId:this.account,deviceId:this.device});
        const receiptMeta={...this.baseMeta("receipt"),content_type:"application/ehc-receipt+json",created_at:Date.now()};
        const receiptEnvelope=await encryptSessionRecord(session,receiptMeta,JSON.stringify(receiptPacket));
        this.transmitEnvelope(receiptEnvelope,peer);
        await this.vault.put("ehc-receipt:"+receiptPacket.receipt.receiptId,receiptPacket.receipt);
      }
      await this.vault.put("message:"+envelope.event_id,{text:displayText,from:peer.name,at:envelope.created_at||Date.now(),id:envelope.event_id});
      this.seenEvents.add(envelope.event_id);this.cursor=Math.max(this.cursor,cursor||0);await this.vault.put("cursor:"+this.conversationId,this.cursor);this.renderMessage(peer.name,displayText,false);
    }catch(error){this.status("Отклонено SUCP/EHC: "+(error?.message||"ошибка проверки"));}
  }

  signalPeer(peer,payload){if(!peer?.linkId)throw new Error("LINK peer route unavailable");this.send({type:"signal",to:peer.linkId,payload:{sucpHandshake:payload}});}
  async startSession(peer){
    if(!peer?.verified||this.sessions.has(peer.device)||this.sessionOffers.has(peer.device)||this.sessionPending.has(peer.device)||this.sessionStarting.has(peer.device))return;
    if(this.device.localeCompare(peer.device)>0)return;
    this.sessionStarting.add(peer.device);
    try{
      if(!peer.verified||this.sessions.has(peer.device)||this.sessionOffers.has(peer.device)||this.sessionPending.has(peer.device))return;
      const local=await createSessionOffer(this.identity,{conversationId:this.conversationId,initiatorDevice:this.device,responderDevice:peer.device});
      this.sessionOffers.set(peer.device,local);
      this.signalPeer(peer,{kind:"hello",signedOffer:{offer:local.offer,signature:local.signature}});
      this.status("SUCP: ожидается аутентифицированный ответ собеседника");
    }finally{this.sessionStarting.delete(peer.device);}
  }
  async drainPendingHandshakeSignals(peer){
    if(!peer?.verified||!peer.linkId)return;
    const queued=this.pendingHandshakeSignals.get(peer.linkId);
    if(!queued?.length)return;
    this.pendingHandshakeSignals.delete(peer.linkId);
    for(const payload of queued)await this.onHandshakeSignal(peer.linkId,payload);
  }
  async onHandshakeSignal(from,payload){
    if(!payload||!["hello","answer","finish","finish-ack"].includes(payload.kind))throw new Error("Неизвестный тип SUCP handshake");
    const peer=[...this.peers.values()].find(p=>p.linkId===from);
    if(!peer||!peer.verified){
      const queued=this.pendingHandshakeSignals.get(from)||[];
      if(queued.length>=8)throw new Error("Переполнена очередь handshake до проверки ключа");
      if(!queued.some(item=>JSON.stringify(item)===JSON.stringify(payload)))queued.push(payload);
      this.pendingHandshakeSignals.set(from,queued);
      this.status("SUCP: handshake сохранён до независимой проверки отпечатка");
      return;
    }
    if(payload.kind==="hello"){
      const accepted=await acceptSessionOffer(this.identity,peer.signingPublicKey,payload.signedOffer);
      this.sessionPending.set(peer.device,{session:accepted.session,phase:"await-finish"});
      this.signalPeer(peer,{kind:"answer",signedAnswer:accepted.signedAnswer,confirmation:accepted.confirmation});
      return;
    }
    if(payload.kind==="answer"){
      const local=this.sessionOffers.get(peer.device);if(!local)throw new Error("Неожиданный ответ handshake");
      const finished=await finishSessionOffer(this.identity,peer.signingPublicKey,local,payload.signedAnswer,payload.confirmation);
      this.sessionPending.set(peer.device,{session:finished.session,phase:"await-finish-ack"});
      this.sessionOffers.delete(peer.device);
      this.signalPeer(peer,{kind:"finish",confirmation:finished.confirmation});
      this.status("SUCP: FINISH отправлен · ожидается подтверждение собеседника");
      return;
    }
    if(payload.kind==="finish"){
      const pending=this.sessionPending.get(peer.device);if(!pending||pending.phase!=="await-finish")throw new Error("Неожиданный FINISH");
      if(!(await verifySessionConfirmation(pending.session,payload.confirmation)))throw new Error("Инициатор не подтвердил общий секрет");
      const acknowledgement=await createSessionFinishAck(pending.session);
      this.sessions.set(peer.device,pending.session);this.sessionPending.delete(peer.device);
      this.signalPeer(peer,{kind:"finish-ack",acknowledgement});
      this.status("SUCP: двустороннее подтверждение сессии завершено · "+peer.name);
      return;
    }
    if(payload.kind==="finish-ack"){
      const pending=this.sessionPending.get(peer.device);if(!pending||pending.phase!=="await-finish-ack")throw new Error("Неожиданный FINISH_ACK");
      if(!(await verifySessionFinishAck(pending.session,payload.acknowledgement)))throw new Error("Неверный FINISH_ACK");
      this.sessions.set(peer.device,pending.session);this.sessionPending.delete(peer.device);
      this.status("SUCP: двустороннее подтверждение сессии завершено · "+peer.name);
    }
  }

  async startRtc(peer){
    if(!window.RTCPeerConnection || !peer?.linkId || !peer.verified || this.rtc.has(peer.device) || this.rtcStarting.has(peer.device))return;
    // Deterministic initiator avoids simultaneous-offer glare.
    if(this.device.localeCompare(peer.device)>0)return;
    this.rtcStarting.add(peer.device);
    try{
      const pc=new RTCPeerConnection(this.rtcConfig());const state={pc,channel:null,peer,remoteReady:false,iceQueue:[]};this.rtc.set(peer.device,state);
      const dc=pc.createDataChannel("sucp-v1",{ordered:true});this.attachDataChannel(state,dc);
      pc.onicecandidate=e=>{if(e.candidate)this.send({type:"signal",to:peer.linkId,payload:{sucpRtc:{kind:"ice",candidate:e.candidate}}});};
      pc.onconnectionstatechange=()=>{if(["failed","closed","disconnected"].includes(pc.connectionState)){state.channel=null;this.transport="relay";this.status("P2P потерян · сообщения дублируются через Relay");}else if(pc.connectionState==="connected"){this.transport="p2p";this.status("SUCP · прямой P2P DataChannel активен");}};
      const offer=await pc.createOffer();await pc.setLocalDescription(offer);this.send({type:"signal",to:peer.linkId,payload:{sucpRtc:{kind:"offer",description:pc.localDescription}}});
    }finally{this.rtcStarting.delete(peer.device);}
  }
  attachDataChannel(state,dc){state.channel=dc;dc.onopen=()=>{this.transport="p2p";this.status("SUCP · P2P DataChannel активен");};dc.onclose=()=>{state.channel=null;this.transport="relay";this.status("P2P потерян · Relay активен");};dc.onerror=()=>{state.channel=null;this.transport="relay";};dc.onmessage=e=>{try{const packet=JSON.parse(e.data);if(packet.kind==="envelope")this.receive(packet.envelope,0).catch(err=>this.status(err.message));}catch{}};}
  async onRtcSignal(from,payload){
    const peer=[...this.peers.values()].find(p=>p.linkId===from);if(!peer)return;
    let state=this.rtc.get(peer.device);
    if(payload.kind==="offer"){
      if(!state){const pc=new RTCPeerConnection(this.rtcConfig());state={pc,channel:null,peer,remoteReady:false,iceQueue:[]};this.rtc.set(peer.device,state);pc.ondatachannel=e=>this.attachDataChannel(state,e.channel);pc.onicecandidate=e=>{if(e.candidate)this.send({type:"signal",to:from,payload:{sucpRtc:{kind:"ice",candidate:e.candidate}}});};pc.onconnectionstatechange=()=>{if(pc.connectionState==="connected"){this.transport="p2p";this.status("SUCP · прямой P2P канал активен");}else if(["failed","closed"].includes(pc.connectionState)){state.channel=null;this.transport="relay";this.status("P2P недоступен · Relay активен");}};}
      await state.pc.setRemoteDescription(payload.description);state.remoteReady=true;for(const candidate of state.iceQueue.splice(0))await state.pc.addIceCandidate(candidate).catch(()=>{});const answer=await state.pc.createAnswer();await state.pc.setLocalDescription(answer);this.send({type:"signal",to:from,payload:{sucpRtc:{kind:"answer",description:state.pc.localDescription}}});
    }else if(payload.kind==="answer"&&state){await state.pc.setRemoteDescription(payload.description);state.remoteReady=true;for(const candidate of state.iceQueue.splice(0))await state.pc.addIceCandidate(candidate).catch(()=>{});}
    else if(payload.kind==="ice"&&state){if(state.remoteReady){try{await state.pc.addIceCandidate(payload.candidate);}catch{}}else state.iceQueue.push(payload.candidate);}
  }
  transmitEnvelope(record,peer){
    // Adapt the encrypted session record to the repository's canonical SUCP
    // v1 mailbox contract. Relay validates/routes this outer envelope only;
    // the inner session record and its ciphertext remain end-to-end opaque.
    const envelope={
      protocol:"sucp",version:1,
      conversation_id:record.conversation_id,event_id:record.event_id,
      sender_account:record.sender_account,sender_device:record.sender_device,
      scope:record.scope,event_type:record.event_type,
      created_at:record.created_at,content_type:record.content_type,
      crypto:{suite:"sucp-session-record-v1",nonce:"session-record-v1"},
      ciphertext:b64(enc.encode(JSON.stringify(record)))
    };
    const state=this.rtc.get(peer.device);let p2p=false;
    if(state?.channel?.readyState==="open"){try{state.channel.send(JSON.stringify({kind:"envelope",envelope}));p2p=true;}catch{state.channel=null;}}
    // Always enqueue the same canonical envelope at Relay for offline delivery.
    this.send({type:"sucp:publish",envelope});return p2p?"p2p+relay":"relay";
  }
  renderPeers(){
    const el=$("sucpPeers");if(!el)return;
    el.textContent="Участники SUCP: "+[...this.peers.values()].map(p=>p.name+" · "+p.fingerprint+(p.verified?" ✓ проверен":" · НЕ ПРОВЕРЕН")).join(" | ");
  }
  renderMessage(from,text,mine){
    const box=$("sucpMessages");if(!box)return;
    const p=document.createElement("p");const b=document.createElement("b");b.textContent=(mine?"Вы":from)+": ";p.append(b,document.createTextNode(text));box.append(p);box.scrollTop=box.scrollHeight;
  }
  async sendText(text){
    if(!text)return;
    const peer=[...this.peers.values()].find(p=>p.verified);if(!peer)throw new Error("Нет собеседника с независимо сверенным отпечатком ключа");
    const meta={...this.baseMeta("message"),content_type:"text/plain; charset=utf-8",created_at:Date.now()};
    const session=this.sessions.get(peer.device);if(!session)throw new Error("Защищённая сессия ещё не установлена");
    const envelope=await encryptSessionRecord(session,meta,text);
    const via=this.transmitEnvelope(envelope,peer);
    if(via==="relay")this.status("Сообщение поставлено в Relay · ожидание подтверждения");else this.status("Сообщение отправлено по P2P и поставлено в Relay для гарантии доставки");
    await this.vault.put("message:"+envelope.event_id,{text,from:"Вы",at:meta.created_at,id:envelope.event_id});
    this.renderMessage("Вы",text,true);$("sucpText").value="";
  }
  async sendEHCPlan(plan,text){
    const peer=[...this.peers.values()].find(p=>p.verified);
    if(!peer)throw new Error("Нет собеседника с независимо сверенным отпечатком ключа");
    const session=this.sessions.get(peer.device);
    if(!session)throw new Error("Защищённая сессия ещё не установлена");
    if(plan.senderId!==this.account||plan.recipientId!==peer.account)throw new Error("EHCPlan sender/recipient do not match the authenticated SUCP peers");
    const meta={...this.baseMeta("message"),content_type:"application/ehc+json",created_at:Date.now()};
    const serialized=await createEHCPlanMessage(plan,text,meta.event_id);
    const envelope=await encryptSessionRecord(session,meta,serialized);
    const local={protocol:"EHC-SUCP-PROVENANCE/1.0",eventId:envelope.event_id,messageId:plan.messageRef.id,planDigest:plan.planDigest,recipientId:plan.recipientId,sessionRef:session.sessionId,verifiedAt:new Date().toISOString(),senderDevice:this.device,recipientDevice:peer.device};
    // Persist the receipt-verification anchor before publishing: Relay may deliver
    // the plan and the recipient ACK back before transmitEnvelope() returns.
    await this.vault.put("ehc-provenance:"+envelope.event_id,local);
    await this.vault.put("message:"+envelope.event_id,{text,from:"Вы",at:meta.created_at,id:envelope.event_id});
    const via=this.transmitEnvelope(envelope,peer);
    this.renderMessage("Вы",text,true);
    this.status(via==="relay"?"EHCPlan привязан к SUCP-сообщению и поставлен в Relay":"EHCPlan привязан к SUCP-сообщению; отправлено P2P и продублировано в Relay");
    return {eventId:envelope.event_id,messageId:plan.messageRef.id,planDigest:plan.planDigest,transport:via};
  }
  async restore(){
    this.cursor=await this.vault.get("cursor:"+this.conversationId)||0;
    const records=await this.vault.getAll("message:");
    for(const m of records.sort((a,b)=>a.at-b.at))this.renderMessage(m.from,m.text,m.from==="Вы");
    const peers=await this.vault.getAll("peer:");
    for(const p of peers)this.peers.set(p.device,{...p,verified:!!p.verified});
    this.renderPeers();
  }
}
export async function startSUCP(options){
  if(window.__singulyarSUCP) return window.__singulyarSUCP;
  const client=new SUCPClient(options);window.__singulyarSUCP=client;
  await client.start();return client;
}
export { securityStatus };
