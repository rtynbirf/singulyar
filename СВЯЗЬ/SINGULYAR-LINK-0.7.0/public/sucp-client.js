import { createIdentity, protectIdentity, fingerprint, encryptMessage, decryptMessage, signIdentity, verifyIdentitySignature, signEnvelope, verifyEnvelope, createSessionOffer, acceptSessionOffer, finishSessionOffer, verifySessionConfirmation, createSessionFinishAck, verifySessionFinishAck, encryptSessionRecord, decryptSessionRecord, securityStatus } from "./sucp-crypto.js";
import { createReceiptPayload, signReceipt, verifyReceipt, toSngCommReceiptEvent } from "./sucp-receipts.js";

const $ = id => document.getElementById(id);
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = bytes => { let s=""; for(const x of new Uint8Array(bytes)) s+=String.fromCharCode(x); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c=>c.charCodeAt(0));
const randomId = (n=18) => b64(crypto.getRandomValues(new Uint8Array(n))).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
const wait = ms => new Promise(r=>setTimeout(r,ms));

export async function deriveTransportEventId(envelope){
  const material=["sucp-transport-v1",envelope.session_id,String(envelope.epoch),
    envelope.direction,String(envelope.sequence),envelope.event_id].join("\\0");
  const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(material)));
  const suffix=[...digest.slice(0,16)].map(byte=>byte.toString(16).padStart(2,"0")).join("");
  return "tx_"+suffix;
}

class LocalVault {
  constructor(name) {
    this.name=name; this.db=null;
    // Bounded IndexedDB transactions. Under runner/storage contention a
    // transaction can stall indefinitely; an unresolved promise inside the
    // receipt/receive lock chains would deadlock every later delivery of the
    // same message. Every vault operation therefore rejects after a bounded
    // watchdog window. All SUCP projections are idempotent (acceptInbox is
    // the durable arbiter), so the relay catch-up re-delivery safely re-runs
    // any projection that was interrupted by a stall.
    for(const method of ["put","get","getAll","delete","acceptInbox","claimReplay","advanceMessageState","putOutboxUnlessAcknowledged","putReceiptOutboxIfAbsent"]){
      const original=this[method].bind(this);
      this[method]=(...args)=>{
        const pending=original(...args);
        let watchdogTimer=null;
        const watchdog=new Promise((_,reject)=>{
          watchdogTimer=setTimeout(()=>reject(new Error("IndexedDB транзакция зависла в "+method+"; идемпотентный повтор продолжит проекцию")),6000);
        });
        return Promise.race([pending,watchdog]).finally(()=>clearTimeout(watchdogTimer)).catch(error=>{
          // A late rejection of the loser must not surface as unhandled.
          pending.catch(()=>{});
          throw error;
        });
      };
    }
  }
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
    await new Promise((resolve,reject)=>{
      const t=this.db.transaction("records","readwrite");
      t.objectStore("records").put({key,value});
      t.oncomplete=resolve;
      t.onerror=()=>reject(t.error);
      t.onabort=()=>reject(t.error||new Error("IndexedDB write aborted"));
    });
  }
  // Serialize the final outbox projection with the durable receipt state.
  // A flush may finish transmitting after a RECEIVED/UNDERSTOOD receipt has
  // already retired the logical message. Never let that stale continuation
  // recreate the acknowledged outbox row.
  async putOutboxUnlessAcknowledged(key,value,logicalMessageId) {
    if (!this.db) throw new Error("Persistent SUCP outbox requires IndexedDB");
    return new Promise((resolve,reject)=>{
      const t=this.db.transaction("records","readwrite");
      const store=t.objectStore("records");
      const q=store.get("message:"+logicalMessageId);
      let result="stored";
      q.onsuccess=()=>{
        const state=q.result?.value?.state||"UNKNOWN";
        if(state==="RECEIVED"||state==="ACKNOWLEDGED"||state==="UNDERSTOOD"){
          store.delete(key);
          result="already-acknowledged";
        }else{
          store.put({key,value});
        }
      };
      q.onerror=()=>reject(q.error||new Error("IndexedDB outbox acknowledgement check failed"));
      t.oncomplete=()=>resolve(result);
      t.onerror=()=>reject(t.error||new Error("IndexedDB conditional outbox write failed"));
      t.onabort=()=>reject(t.error||new Error("IndexedDB conditional outbox write aborted"));
    });
  }
  // Receipt outbox materialization is a cross-call read/modify/write.
  // Use one IndexedDB readwrite transaction and a stable key derived from the
  // signed pending receipt so concurrent flush paths cannot publish distinct
  // envelopes for the same logical receipt.
  async putReceiptOutboxIfAbsent(key,value) {
    if (!this.db) throw new Error("Persistent SUCP receipt outbox requires IndexedDB");
    return new Promise((resolve,reject)=>{
      const t=this.db.transaction("records","readwrite");
      const store=t.objectStore("records");
      const q=store.get(key);
      let result=null;
      q.onsuccess=()=>{
        if(q.result?.value) result=q.result.value;
        else { store.put({key,value}); result=value; }
      };
      q.onerror=()=>reject(q.error||new Error("IndexedDB receipt outbox lookup failed"));
      t.oncomplete=()=>resolve(result);
      t.onerror=()=>reject(t.error||new Error("IndexedDB receipt outbox write failed"));
      t.onabort=()=>reject(t.error||new Error("IndexedDB receipt outbox write aborted"));
    });
  }
  async get(key) {
    if (!this.db) return null;
    return new Promise((resolve,reject)=>{
      const t=this.db.transaction("records","readonly");
      const q=t.objectStore("records").get(key);
      let settled=false, value=null, requestDone=false;
      const fail=error=>{if(settled)return;settled=true;reject(error||new Error("IndexedDB read transaction failed"));};
      q.onsuccess=()=>{value=q.result?.value ?? null;requestDone=true;};
      q.onerror=()=>fail(q.error);
      t.oncomplete=()=>{
        if(settled)return;
        if(!requestDone)return fail(new Error("IndexedDB read transaction completed without its request result"));
        settled=true;
        resolve(value);
      };
      t.onerror=()=>fail(t.error);
      t.onabort=()=>fail(t.error||new Error("IndexedDB read transaction aborted"));
    });
  }
  async getAll(prefix) {
    if (!this.db) return [];
    return new Promise((resolve,reject)=>{
      const t=this.db.transaction("records","readonly");
      const q=t.objectStore("records").getAll();
      let settled=false, requestDone=false, value=[];
      const fail=error=>{if(settled)return;settled=true;reject(error||new Error("IndexedDB getAll transaction failed for "+prefix));};
      q.onsuccess=()=>{
        value=q.result.filter(x=>x.key.startsWith(prefix)).map(x=>x.value);
        requestDone=true;
      };
      q.onerror=()=>fail(q.error);
      t.oncomplete=()=>{
        if(settled)return;
        if(!requestDone)return fail(new Error("IndexedDB getAll transaction completed without its request result for "+prefix));
        settled=true;
        resolve(value);
      };
      t.onerror=()=>fail(t.error);
      t.onabort=()=>fail(t.error||new Error("IndexedDB getAll transaction aborted for "+prefix));
    });
  }
  // Retire one exact outbound attempt and persist the ACK-confirmation tombstone
  // in the SAME transaction. If ACK-CONFIRM is lost, a duplicate ACK finds the
  // tombstone and can be confirmed again without resurrecting the outbox row.
  async retireOutboxForTransportAck(eventId,transportEventId,sessionId,envelopeSnapshot=null) {
    if (!this.db) throw new Error("Persistent SUCP ACK recovery requires IndexedDB");
    const outboxKey="outbox:"+eventId;
    const tombstoneKey="ack-confirmed:"+transportEventId;
    let envelopeEvidence={};
    if(envelopeSnapshot){
      let envelope;
      try{envelope=JSON.parse(envelopeSnapshot);}catch{throw new Error("ACK snapshot is not valid envelope JSON");}
      if(envelope?.event_id!==eventId)throw new Error("ACK snapshot event_id does not match the retired outbox attempt");
      const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(envelope.ciphertext||"")));
      envelopeEvidence={
        logicalMessageId:envelope.logical_message_id||eventId,
        ciphertextSha256:[...digest].map(byte=>byte.toString(16).padStart(2,"0")).join(""),
        eventType:envelope.event_type||null,
        contentCommitment:envelope.content_commitment||null,
        causalParentIds:Array.isArray(envelope.causal_parent_ids)?envelope.causal_parent_ids:[],
        senderDevice:envelope.sender_device||null,
        identityProofSignature:envelope.identity_proof?.signature||null
      };
    }
    return new Promise((resolve,reject)=>{
      const t=this.db.transaction("records","readwrite"),store=t.objectStore("records");
      const ackReq=store.get(tombstoneKey),outboxReq=store.get(outboxKey);
      let ackReady=false,outboxReady=false,ackRecord=null,outboxRecord=null,result=null,error=null;
      const decide=()=>{
        if(!ackReady||!outboxReady)return;
        if(ackRecord){
          const prior=ackRecord.value;
          // attachDataChannel authenticates the current channel session before
          // this transaction. A pending ACK can be replayed after reconnect
          // under a different active session while still naming the exact same
          // immutable transport attempt.
          if(prior?.eventId!==eventId||prior?.transportEventId!==transportEventId){
            error=new Error("ACK transport identity conflicts with its durable confirmation tombstone");
            return;
          }
          result="duplicate";
          return;
        }
        if(!outboxRecord){result="missing";return;}
        if(!envelopeSnapshot){result="pending";return;}
        const envelope=outboxRecord.value?.envelope;
        if(!envelope||envelope.event_id!==eventId||
          JSON.stringify(envelope)!==envelopeSnapshot){
          result="stale";
          return;
        }
        store.put({key:tombstoneKey,value:{eventId,transportEventId,sessionId,confirmedAt:Date.now(),...envelopeEvidence}});
        store.delete(outboxKey);
        result="accepted";
      };
      ackReq.onsuccess=()=>{ackRecord=ackReq.result||null;ackReady=true;decide();};
      outboxReq.onsuccess=()=>{outboxRecord=outboxReq.result||null;outboxReady=true;decide();};
      ackReq.onerror=()=>{error=ackReq.error;};
      outboxReq.onerror=()=>{error=outboxReq.error;};
      t.oncomplete=()=>error?reject(error):resolve(result);
      t.onerror=()=>reject(t.error||error||new Error("IndexedDB ACK retirement failed"));
      t.onabort=()=>reject(t.error||error||new Error("IndexedDB ACK retirement aborted"));
    });
  }
  async delete(key) {
    if (!this.db) return;
    await new Promise((resolve,reject)=>{const t=this.db.transaction("records","readwrite");t.objectStore("records").delete(key);t.oncomplete=resolve;t.onerror=()=>reject(t.error);t.onabort=()=>reject(t.error||new Error("IndexedDB delete aborted"));});
  }
  // State projection is a monotonic compare-and-set in one IndexedDB
  // transaction. A late SENT continuation can never overwrite a later receipt state
  // (RECEIVED, ACKNOWLEDGED or UNDERSTOOD), even when independent async paths race.
  async advanceMessageState(messageId,nextState) {
    if (!this.db) throw new Error("Persistent SUCP state requires IndexedDB");
    const ranks={PENDING_SEND:0,SENT:1,RECEIVED:2,ACKNOWLEDGED:3,UNDERSTOOD:4};
    if (!(nextState in ranks)) throw new Error("Unknown SUCP state "+nextState);
    return new Promise((resolve,reject)=>{
      const t=this.db.transaction("records","readwrite"),store=t.objectStore("records");
      const key="message:"+messageId,q=store.get(key);
      let result=null,error=null;
      q.onsuccess=()=>{
        const record=q.result;
        if(!record){error=new Error("Сообщение не найдено");return;}
        const message=record.value;
        const currentRank=ranks[message.state]??-1;
        if(ranks[nextState]>currentRank){message.state=nextState;store.put({key,value:message});}
        result=message;
      };
      q.onerror=()=>{error=q.error;};
      t.oncomplete=()=>error?reject(error):resolve(result);
      t.onerror=()=>reject(t.error||error);
      t.onabort=()=>reject(t.error||error||new Error("SUCP state transaction aborted"));
    });
  }
  // Inbox item, rendered message and replay identity are committed in ONE
  // IndexedDB transaction. A P2P ACK is sent only after this promise resolves.
  async acceptInbox(envelope, message) {
    if (!this.db) throw new Error("Persistent SUCP inbox requires IndexedDB");
    const replayKey="replay:"+[envelope.session_id,envelope.epoch,envelope.sender_device,envelope.sequence].join(":");
    const logicalId=envelope.logical_message_id||envelope.event_id;
    const inboxKey="inbox:"+logicalId;
    const messageKey="message:"+logicalId;
    return new Promise((resolve,reject)=>{
      const t=this.db.transaction("records","readwrite"),store=t.objectStore("records");
      const inboxReq=store.get(inboxKey),replayReq=store.get(replayKey);
      let inboxReady=false,replayReady=false,inboxValue,replayValue,result="rejected";
      const decide=()=>{
        if(!inboxReady||!replayReady)return;
        if(inboxValue){result="duplicate";return;}
        if(replayValue){result="replay";return;}
        store.put({key:replayKey,value:{sessionId:envelope.session_id,epoch:envelope.epoch,senderDevice:envelope.sender_device,sequence:envelope.sequence,claimedAt:Date.now()}});
        store.put({key:inboxKey,value:{envelope,acceptedAt:Date.now()}});
        store.put({key:messageKey,value:message});
        result="accepted";
      };
      inboxReq.onsuccess=()=>{inboxValue=inboxReq.result;inboxReady=true;decide();};
      replayReq.onsuccess=()=>{replayValue=replayReq.result;replayReady=true;decide();};
      inboxReq.onerror=()=>reject(inboxReq.error);replayReq.onerror=()=>reject(replayReq.error);
      t.oncomplete=()=>resolve(result);
      t.onerror=()=>reject(t.error);
      t.onabort=()=>reject(t.error||new Error("SUCP inbox transaction aborted"));
    });
  }
  // A verified receipt is one durable state transition: replay claim, inbox
  // evidence, monotonic message projection, signed witness and sync cursor commit
  // together. Recovery can therefore observe either the whole transition or none.
  async commitReceipt(envelope,payload,witnessEvent,cursor,conversationId) {
    if(!this.db)throw new Error("Persistent SUCP receipt commit requires IndexedDB");
    const ranks={PENDING_SEND:0,SENT:1,RECEIVED:2,ACKNOWLEDGED:3,UNDERSTOOD:4};
    if(!(payload?.state in ranks)||!payload?.messageId)throw new Error("Invalid receipt projection");
    const replayKey="replay:"+[envelope.session_id,envelope.epoch,envelope.sender_device,envelope.sequence].join(":");
    const logicalId=envelope.logical_message_id||envelope.event_id;
    const inboxKey="inbox:"+logicalId;
    const messageKey="message:"+payload.messageId;
    const witnessKey=witnessEvent
      ?"sng-receipt-event:"+payload.messageId+":"+payload.state
      :payload.state==="ACKNOWLEDGED"?"sng-pending-acknowledgement:"+payload.messageId
      :payload.state==="UNDERSTOOD"?"sng-pending-understanding:"+payload.messageId:null;
    const cursorKey="cursor:"+conversationId;
    return new Promise((resolve,reject)=>{
      const t=this.db.transaction("records","readwrite"),store=t.objectStore("records");
      const requests={
        inbox:store.get(inboxKey),replay:store.get(replayKey),
        message:store.get(messageKey),cursor:store.get(cursorKey)
      };
      if(witnessKey)requests.witness=store.get(witnessKey);
      let remaining=Object.keys(requests).length,error=null,result=null,aborting=false;
      // A synchronous abort can deactivate this transaction before the
      // remaining writes in the same request callback are queued. Stop at
      // that boundary and let onabort reject the atomic transition normally.
      const queueWrite=record=>{
        if(aborting||error)return false;
        try{store.put(record);return true;}
        catch(cause){
          error=cause;aborting=true;
          try{t.abort();}catch{}
          return false;
        }
      };
      const decide=()=>{
        if(aborting||error)return;
        if(--remaining!==0)return;
        const inbox=requests.inbox.result;
        const replay=requests.replay.result;
        const messageRecord=requests.message.result;
        if(inbox&&JSON.stringify(inbox.value?.envelope)!==JSON.stringify(envelope)){
          error=new Error("Receipt event conflicts with its durable inbox evidence");t.abort();return;
        }
        if(replay&&!inbox){
          error=new Error("Receipt replay marker exists without matching inbox evidence");t.abort();return;
        }
        if(!messageRecord){
          error=new Error("Receipt references a missing logical message");t.abort();return;
        }
        const message=messageRecord.value;
        const currentRank=ranks[message.state]??-1;
        if(currentRank<ranks.SENT){
          error=new Error("Receipt cannot advance a message that was not durably sent");t.abort();return;
        }
        if(ranks[payload.state]>currentRank+1){
          error=new Error("Receipt state transition is not monotonic");t.abort();return;
        }
        const projected={...message};
        if(ranks[payload.state]>currentRank)projected.state=payload.state;
        if(!inbox){
          if(!queueWrite({key:replayKey,value:{sessionId:envelope.session_id,epoch:envelope.epoch,senderDevice:envelope.sender_device,sequence:envelope.sequence,claimedAt:Date.now()}}))return;
          if(!queueWrite({key:inboxKey,value:{envelope,acceptedAt:Date.now()}}))return;
          // The accepted receipt itself is durable evidence: one message-store
          // record per receipt event, keyed by the receipt envelope's own
          // event_id — the same projection the inbox path commits for logical
          // messages. Replay hits the duplicate branch and must not create a
          // second record.
          if(!queueWrite({key:"message:"+envelope.event_id,value:{type:"receipt",state:payload.state,messageId:payload.messageId,at:payload.at||new Date().toISOString()}}))return;
        }
        if(!queueWrite({key:messageKey,value:projected}))return;
        if(witnessKey){
          const witness=requests.witness?.result;
          if(witness){
            // A re-certifying receipt for the same (message, state) proves the
            // same fact again. Its signature was already verified against the
            // pinned peer key before this transaction, so it cannot be a
            // witness substitution. Reject only a different actor; keep the
            // first durable witness and let the re-certifying envelope live
            // in the inbox evidence.
            const evidence=witnessEvent||payload.signed;
            const incomingActor=witnessEvent?.actorId||evidence?.payload?.fromDevice||null;
            const durableActor=witness.value?.actorId||witness.value?.payload?.fromDevice||null;
            if(incomingActor&&durableActor&&incomingActor!==durableActor){
              error=new Error("Receipt witness conflicts with its durable evidence");t.abort();return;
            }
          }else{
            if(!queueWrite({key:witnessKey,value:witnessEvent||payload.signed}))return;
          }
        }
        const priorCursor=Number(requests.cursor.result?.value)||0;
        if(!queueWrite({key:cursorKey,value:Math.max(priorCursor,Number(cursor)||0)}))return;
        result={accepted:inbox?"duplicate":"accepted",projected};
      };
      for(const request of Object.values(requests)){
        request.onsuccess=decide;
        request.onerror=()=>{error=request.error;t.abort();};
      }
      t.oncomplete=()=>error?reject(error):resolve(result);
      t.onerror=()=>reject(t.error||error||new Error("Atomic SUCP receipt transaction failed"));
      t.onabort=()=>reject(error||t.error||new Error("Atomic SUCP receipt transaction aborted"));
    });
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
  #sucpMessages .sucp-state{display:block;font-size:.78em;opacity:.75;margin-top:5px}
  #sucpMessages .sucp-understood{margin-top:6px;font:inherit;padding:5px 9px;border-radius:7px}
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
    this.vault=new LocalVault("sucp"); this.peers=new Map(); this.cursor=0; this.ws=null; this.pending=new Map(); this.linkId=null; this.rtc=new Map(); this.transport="relay";this.iceServers=[{urls:"stun:stun.l.google.com:19302"}];this.iceQueues=new Map();this.seenEvents=new Set();this.rtcStarting=new Set();this.sessionOffers=new Map();this.sessionPending=new Map();this.sessions=new Map();this.deferredSignals=new Map();this.mediaStreams=new Map();this.iceTransportPolicy="all";this.outgoingStateCache=new Map();this.receiptLocks=new Map();this.receiveLocks=new Map();this.receiptFlushLocks=new Map();this.outboxFlushLocks=new Map();this.relayCatchupTimer=null;this.relaySyncTimeout=null;this.relaySyncInFlight=false;
    this.account=localStorage.getItem("sg:sucp:account")||randomId(20);
    this.device=localStorage.getItem("sg:sucp:device")||randomId(14);
    localStorage.setItem("sg:sucp:account",this.account);localStorage.setItem("sg:sucp:device",this.device);
  }
  async start() {
    makePanel();
    // A browser process can be hard-killed while its IndexedDB lock is still
    // held. Retrying the open is required; fabricating a fresh identity
    // because the durable key could not be read is forbidden — that would
    // silently break device pins and the non-copyable key contract.
    let vaultError=null;
    for(let attempt=0;attempt<30&&!this.vault.db;attempt++){
      try{ await this.vault.open(); }
      catch(error){ vaultError=error; }
      if(!this.vault.db) await new Promise(resolve=>setTimeout(resolve,500));
    }
    if(!this.vault.db){
      this.status("IndexedDB недоступна: "+(vaultError?.message||"хранилище не открылось"));
      throw new Error("Persistent SUCP storage unavailable: "+(vaultError?.message||"IndexedDB did not open after retries"));
    }
    // Account/device routing identifiers are durable identity, not disposable
    // browser preferences. localStorage may be lost on an OS-process SIGKILL
    // before Chromium flushes its LevelDB log, while IndexedDB transaction
    // completion is the durability boundary used by the SUCP vault.
    // Migrate the legacy localStorage values once, then always prefer the
    // committed IndexedDB record on every subsequent process start.
    const storedDeviceIdentity=await this.vault.get("device:local");
    if(storedDeviceIdentity!==null){
      if(storedDeviceIdentity?.version!==1
        ||typeof storedDeviceIdentity.account!=="string"||!storedDeviceIdentity.account
        ||typeof storedDeviceIdentity.device!=="string"||!storedDeviceIdentity.device){
        throw new Error("Persistent SUCP device identity record is malformed; refusing to mint a replacement identity");
      }
      this.account=storedDeviceIdentity.account;
      this.device=storedDeviceIdentity.device;
    }else{
      await this.vault.put("device:local",{
        version:1,account:this.account,device:this.device,createdAt:Date.now()
      });
    }
    try{
      localStorage.setItem("sg:sucp:account",this.account);
      localStorage.setItem("sg:sucp:device",this.device);
    }catch(error){
      // IndexedDB remains authoritative; a blocked localStorage mirror must
      // not prevent the durable SUCP identity from being restored.
      this.status("SUCP identity restored from IndexedDB; localStorage mirror unavailable: "+error.message);
    }
    this.identity=await this.vault.get("identity:local");
    if(!this.identity?.signingPrivateKey) this.identity=await createIdentity();
    else this.identity=await protectIdentity(this.identity);
    // Persist only non-extractable private CryptoKey handles. Existing JWK
    // identities are migrated once on startup; public JWKs remain wire-compatible.
    await this.vault.put("identity:local",this.identity);
    this.fingerprint=await fingerprint(this.identity.publicKey,this.identity.signingPublicKey);
    $("sucpFingerprint").textContent=this.fingerprint;
    $("sucpVerify").onclick=async()=>{const v=$("sucpCompare").value.toLowerCase().replace(/\s+/g,"");const peer=[...this.peers.values()].find(p=>p.fingerprint.toLowerCase().replace(/\s+/g,"")===v);if(!peer){$("sucpVerifyResult").textContent="Совпадений нет. Вставь полный отпечаток обнаруженного собеседника, сверенный по независимому каналу.";return;}peer.verified=true;await this.vault.put("peer:"+peer.device,peer);$("sucpVerifyResult").textContent="Отпечаток совпал с ключом "+peer.name+". Устройство отмечено проверенным.";this.renderPeers();await this.drainDeferredSignals(peer);this.startSession(peer).catch(e=>this.status("SUCP handshake: "+e.message));this.startRtc(peer).catch(e=>this.status("P2P: "+e.message));};
    $("sucpForm").onsubmit=e=>{e.preventDefault();this.sendText($("sucpText").value.trim()).catch(err=>this.status("Ошибка: "+err.message));};
    await this.restore();
    await this.loadRtcConfig();
    this.connect();
  }
  status(s){const el=$("sucpStatus");if(el)el.textContent=s;}
  async loadRtcConfig(){try{const r=await fetch("/config",{cache:"no-store"});if(r.ok){const cfg=await r.json();if(Array.isArray(cfg.iceServers)&&cfg.iceServers.length)this.iceServers=cfg.iceServers;if(cfg.iceTransportPolicy==="relay"||cfg.iceTransportPolicy==="all")this.iceTransportPolicy=cfg.iceTransportPolicy;}}catch{}}
  rtcConfig(){return {iceServers:this.iceServers,iceTransportPolicy:this.iceTransportPolicy};}
  connect(){
    const url=(location.protocol==="https:"?"wss:":"ws:")+"//"+location.host+"/ws";
    const ws=new WebSocket(url);this.ws=ws;
    ws.onopen=()=>ws.send(JSON.stringify({type:"join",room:this.room,name:this.name+" · SUCP",needs:{}}));
    ws.onmessage=ev=>{let m;try{m=JSON.parse(ev.data)}catch{return}this.onMessage(m).catch(e=>this.status("Обработка: "+e.message));};
    ws.onclose=()=>{
      this.stopRelayCatchup();
      for(const [eventId,p] of this.pending){clearTimeout(p.timer);p.reject(new Error("Relay connection closed before ACK for "+eventId));}
      this.pending.clear();
      this.status("SUCP отключён; повторное подключение…");
      const retry=()=>{
        if(this.ws!==ws)return;
        if(!navigator.onLine){window.addEventListener("online",retry,{once:true});return;}
        this.connect();
      };
      setTimeout(retry,1800);
    };
    ws.onerror=()=>this.status("Ошибка сетевого канала SUCP");
  }
  send(o){if(this.ws?.readyState!==WebSocket.OPEN)throw new Error("Нет соединения с релеем");this.ws.send(JSON.stringify(o));}
  startRelayCatchup(){
    this.stopRelayCatchup();
    // Relay push is the fast path; cursor sync is the durable catch-up path.
    // A modest poll also repairs a missed live broadcast without creating a
    // second logical event. Keep comfortably below the Relay's 20/10s limit.
    this.relayCatchupTimer=setInterval(()=>{
      if(this.ws?.readyState!==WebSocket.OPEN||this.relaySyncInFlight)return;
      this.relaySyncInFlight=true;
      try{
        this.send({type:"sucp:sync",conversation_id:this.conversationId,after:this.cursor,limit:100});
        this.relaySyncTimeout=setTimeout(()=>{
          this.relaySyncInFlight=false;this.relaySyncTimeout=null;
        },2200);
      }catch(error){this.relaySyncInFlight=false;this.status("Relay catch-up ожидает соединения: "+error.message);}
    },2500);
  }
  stopRelayCatchup(){
    if(this.relayCatchupTimer){clearInterval(this.relayCatchupTimer);this.relayCatchupTimer=null;}
    if(this.relaySyncTimeout){clearTimeout(this.relaySyncTimeout);this.relaySyncTimeout=null;}
    this.relaySyncInFlight=false;
  }
  async onMessage(m){
    if(m.type==="joined"){this.linkId=m.id;this.status("SUCP подключён · синхронизация");this.send({type:"sucp:sync",conversation_id:this.conversationId,after:this.cursor,limit:100});await this.publishKey();this.startRelayCatchup();return;}
    if(m.type==="sucp:event"){await this.receive(m.envelope,m.cursor);return;}
    if(m.type==="signal" && (m.payload?.sucpHandshake || m.payload?.sucpRtc)){
      const peer=[...this.peers.values()].find(p=>p.linkId===m.from);
      if(!peer || !peer.verified){
        const queue=this.deferredSignals.get(m.from)||[];
        queue.push(m.payload);
        this.deferredSignals.set(m.from,queue);
        return;
      }
      if(m.payload.sucpHandshake) await this.onHandshakeSignal(m.from,m.payload.sucpHandshake);
      else await this.onRtcSignal(m.from,m.payload.sucpRtc);
      return;
    }
    if(m.type==="sucp:sync-result"){
      try{for(const item of m.events||[])await this.receive(item.envelope,item.cursor);}
      finally{if(this.relaySyncTimeout){clearTimeout(this.relaySyncTimeout);this.relaySyncTimeout=null;}this.relaySyncInFlight=false;}
      // Events deferred because their session was not yet re-established after
      // a process restart are retried here once the session map is populated.
      this.retryDeferredSessionEvents().catch(error=>this.status("Повтор отложенных событий: "+error.message));
      this.status("SUCP готов · "+this.peers.size+" ключ(ей) обнаружено");return;
    }
    if(m.type==="sucp:accepted"){
      const p=this.pending.get(m.event_id);
      if(p){this.pending.delete(m.event_id);clearTimeout(p.timer);p.resolve({eventId:m.event_id,cursor:m.cursor,duplicate:!!m.duplicate});}
      this.status("Зашифрованное событие долговременно принято релеем · курсор "+m.cursor);
      return;
    }
    if(m.type==="sucp:error"||m.type==="error"){
      if(this.relaySyncTimeout){clearTimeout(this.relaySyncTimeout);this.relaySyncTimeout=null;}this.relaySyncInFlight=false;
      const pendingId=m.event_id;
      const p=pendingId?this.pending.get(pendingId):null;
      if(p){this.pending.delete(pendingId);clearTimeout(p.timer);p.reject(new Error(m.error||m.message||"Relay rejected publish"));}
      this.status("SUCP: "+(m.error||m.message));
    }
  }
  baseMeta(type,scope="group"){
    return {conversation_id:this.conversationId,event_id:"evt_"+randomId(20),sender_account:this.account,sender_device:this.device,
      scope:{kind:"group",group_id:this.conversationId,epoch:0},event_type:type,content_type:"application/octet-stream"};
  }
  async attachIdentityCommitment(metadata,plaintext){
    const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(plaintext)));
    const contentCommitment="sha256:"+[...digest].map(byte=>byte.toString(16).padStart(2,"0")).join("");
    metadata.content_commitment=contentCommitment;
    metadata.identity_proof=await signIdentity(this.identity,{
      protocol:"SUCP-IDENTITY-COMMITMENT-2",
      logical_message_id:metadata.logical_message_id,
      conversation_id:metadata.conversation_id,
      sender_account:metadata.sender_account,
      sender_device:metadata.sender_device,
      event_type:metadata.event_type,
      content_commitment:contentCommitment,
      causal_parent_ids:metadata.causal_parent_ids
    });
    return metadata;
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
    if(!envelope||envelope.conversation_id!==this.conversationId||envelope.sender_device===this.device)return false;
    const eventId=envelope.event_id;
    if(!eventId)return false;
    const previous=this.receiveLocks.get(eventId)||Promise.resolve();
    const current=previous.catch(()=>{}).then(async()=>{
      const logicalId=envelope.logical_message_id||eventId;
      // Receipt replay must reach the durable inbox projection even when the
      // transport event is already in the in-memory seen set. A prior attempt
      // may have marked it seen before the signed witness/state projection was
      // committed; acceptInbox() is the durable idempotency arbiter.
      if(this.seenEvents.has(eventId)&&envelope.event_type!=="receipt")return true;
      // A receipt's inbox marker may have committed just before a process
      // crash interrupted its message-state/witness projection. Re-run the
      // idempotent receipt projection on recovery instead of skipping it.
      if(envelope.event_type!=="receipt"&&await this.vault.get("inbox:"+logicalId))return true;
      return this.receiveOnce(envelope,cursor);
    });
    this.receiveLocks.set(eventId,current);
    try{return await current;}
    finally{if(this.receiveLocks.get(eventId)===current)this.receiveLocks.delete(eventId);}
  }
  async receiveOnce(envelope,cursor){
    if(!envelope||envelope.conversation_id!==this.conversationId||envelope.sender_device===this.device)return false;
    const logicalId=envelope.logical_message_id||envelope.event_id;
    const messageKey="message:"+logicalId;
    if(envelope.event_type==="message"){
      const prior=await this.vault.get(messageKey);
      if(prior){
        const peer=this.peers.get(envelope.sender_device);
        if(peer?.verified){
          await this.queueReceipt(peer,logicalId,"RECEIVED");
          await this.flushPendingReceipts(peer).catch(error=>this.status("Квитанция ожидает соединения: "+error.message));
        }
        this.cursor=Math.max(this.cursor,cursor||0);
        await this.vault.put("cursor:"+this.conversationId,this.cursor);
        return true;
      }
    }else if(envelope.event_type!=="receipt"&&(this.seenEvents.has(envelope.event_id)||await this.vault.get("inbox:"+(envelope.logical_message_id||envelope.event_id)))){
      return true;
    }
    if(envelope.event_type==="key-package"){
      try{
        const pkg=JSON.parse(dec.decode(unb64(envelope.ciphertext)));
        const raw=pkg.payload;
        if(!raw || !(await verifyIdentitySignature(raw,pkg.proof)) || JSON.stringify(raw.signingPublicKey)!==JSON.stringify(pkg.proof.publicKey)) { this.status("ОТКЛОНЕНО: подпись идентичности SUCP недействительна"); return false; }
        const expectedFingerprint=await fingerprint(raw.publicKey,raw.signingPublicKey);
        if(raw.fingerprint!==expectedFingerprint){this.status("ОТКЛОНЕНО: fingerprint не соответствует ключам");return false;}
        if(raw.device===this.device)return false;
        const prior=this.peers.get(raw.device);
        if(prior && prior.fingerprint!==raw.fingerprint){this.status("ОТКЛОНЕНО: ключ устройства изменился; требуется повторная проверка");this.peers.set(raw.device,{...raw,verified:false});}
        const samePinnedKey=!!prior && prior.fingerprint===raw.fingerprint;
        const routeChanged=!!prior && prior.linkId!==raw.linkId;
        if(routeChanged){
          this.sessions.delete(raw.device);
          this.sessionOffers.delete(raw.device);
          const oldRtc=this.rtc.get(raw.device);
          if(oldRtc){try{oldRtc.pc.close();}catch{}this.rtc.delete(raw.device);}
          this.iceQueues.delete(raw.device);
        }
        this.peers.set(raw.device,{...raw,verified:samePinnedKey && !!prior.verified});
        await this.vault.put("peer:"+raw.device,this.peers.get(raw.device));
        this.seenEvents.add(envelope.event_id);
        this.cursor=Math.max(this.cursor,cursor||0);
        await this.vault.put("cursor:"+this.conversationId,this.cursor);
        this.renderPeers();
        if(this.peers.get(raw.device).verified){
          await this.drainDeferredSignals(this.peers.get(raw.device));
          this.startSession(this.peers.get(raw.device)).catch(e=>this.status("SUCP handshake: "+e.message));
          this.startRtc(this.peers.get(raw.device)).catch(e=>this.status("P2P: "+e.message));
        }
      }catch(error){this.status("Пакет идентичности отклонён: "+error.message);}
      return false;
    }
    const peer=this.peers.get(envelope.sender_device);
    if(!peer || !peer.verified){this.status("Получено событие от неизвестного или непроверенного ключа — отклонено");return false;}
    if(envelope.event_type==="receipt"){
      try{
        const session=this.sessions.get(peer.device);
        if(!session||session.sessionId!==envelope.session_id)throw new Error("Нет активной сессии для квитанции");
        // Reprocessing an already accepted receipt is allowed only when the
        // complete encrypted envelope exactly matches the durable inbox copy.
        // AES-GCM still authenticates the bytes; changed ciphertext/nonce under
        // a reused sequence remains a hard replay failure.
        const durableInbox=await this.vault.get("inbox:"+(envelope.logical_message_id||envelope.event_id));
        const allowExactReplay=!!durableInbox?.envelope
          && JSON.stringify(durableInbox.envelope)===JSON.stringify(envelope);
        const raw=await decryptSessionRecord(session,envelope,{allowExactReplay,deferReplayCommit:true});
        const signed=JSON.parse(raw);
        const payload=signed?.payload;
        if(!payload||!(await verifyReceipt(signed,{
          peer,localDevice:this.device,conversationId:this.conversationId,messageId:payload.messageId
        })))throw new Error("Подпись или адресация квитанции не подтверждены");
        const witnessEvent=payload.state==="RECEIVED"?toSngCommReceiptEvent(signed):null;
        return await this.withReceiptLock(payload.messageId,async()=>{
          const original=await this.vault.get("message:"+payload.messageId);
          if(!original||original.from!=="Вы"||original.toDevice!==peer.device)throw new Error("Квитанция не относится к исходящему сообщению этого собеседника");
          const current=this.outgoingStateCache.get(payload.messageId)||original.state||"UNKNOWN";
          const rank={SENT:0,RECEIVED:1,ACKNOWLEDGED:2,UNDERSTOOD:3};
          const currentRank=rank[current],incomingRank=rank[payload.state];
          if(currentRank===undefined||incomingRank===undefined||incomingRank>currentRank+1)throw new Error("Нарушен порядок SENT → RECEIVED → ACKNOWLEDGED → UNDERSTOOD");
          // Inbox/replay evidence, signed witness, monotonic projection and
          // cursor checkpoint are one IndexedDB commit. No crash can expose a
          // partially applied receipt that recovery must guess how to complete.
          const committed=await this.vault.commitReceipt(envelope,{...payload,signed},witnessEvent,cursor,this.conversationId);
          if(payload.state==="RECEIVED"&&typeof window!=="undefined")window.__lastReceivedReceiptEnvelope=structuredClone(envelope);
          // Replay protection becomes visible in memory only after the same
          // event has a durable IndexedDB commit. A failed verification or
          // aborted transaction must remain retryable after reconnect/recovery.
          session.rxSeen.add(envelope.sequence);
          const accepted=committed.accepted;
          const projected=committed.projected;
          this.outgoingStateCache.set(payload.messageId,projected.state);
          // Retire only after the signed receipt and its replay marker are
          // durable and the monotonic projection has been committed.
          if(payload.state==="RECEIVED"||payload.state==="ACKNOWLEDGED"||payload.state==="UNDERSTOOD"){
            const queued=await this.vault.getAll("outbox:");
            for(const item of queued){
              if(item.kind==="message"&&item.logical?.logicalId===payload.messageId){
                await this.vault.delete("outbox:"+(item.outboxId||item.envelope?.event_id));
              }
            }
          }
          this.seenEvents.add(envelope.event_id);
          this.cursor=Math.max(this.cursor,cursor||0);
          this.updateMessageStatus(payload.messageId,projected.state,peer);
          return accepted==="accepted"||accepted==="duplicate";
        });
      }catch(error){this.status("Квитанция отклонена: "+error.message);return false;}
    }
    if(envelope.event_type!=="message")return false;
    try{
      let text;
      if(envelope.protocol==="sucp-session"){
        const session=this.sessions.get(peer.device);
        if(!session||session.sessionId!==envelope.session_id){
          // A process restart empties the in-memory session map while the Relay
          // still holds envelopes encrypted under the previous session. Dropping
          // such an event here loses it forever: a later event in the same sync
          // batch (for example the peer's re-published key package) advances the
          // durable cursor past it, so no catch-up ever re-delivers it. Defer it
          // durably and retry once the authenticated session is re-established.
          await this.deferSessionEvent(envelope,cursor,peer.device);
          this.status("Событие ожидает аутентифицированную сессию — повтор после подтверждения сессии");
          return false;
        }
        text=await decryptSessionRecord(session,envelope);
      }else{
        throw new Error("Статический ECDH envelope запрещён: требуется SUCP session");
      }
      const message={text,from:peer.name,fromDevice:peer.device,at:envelope.created_at||Date.now(),id:logicalId,state:"RECEIVED"};
      const accepted=await this.vault.acceptInbox(envelope,message);
      if(accepted==="replay")throw new Error("Persistent SUCP replay rejected");
      this.seenEvents.add(envelope.event_id);
      this.cursor=Math.max(this.cursor,cursor||0);
      try{await this.vault.put("cursor:"+this.conversationId,this.cursor);}
      catch(error){this.status("Inbox durable; cursor checkpoint deferred: "+error.message);}
      if(accepted==="accepted"){
        try{
          this.renderMessage(peer.name,text,false,logicalId,"RECEIVED",peer);
          window.__sgUI?.addMsg({id:logicalId,name:peer.name,text,at:message.at,via:"SUCP",deliveryState:"RECEIVED"});
        }catch(error){this.status("Inbox durable; message render deferred: "+error.message);}
      }
      await this.queueReceipt(peer,logicalId,"RECEIVED");
      await this.flushPendingReceipts(peer).catch(error=>this.status("Сообщение сохранено; квитанция ожидает соединения: "+error.message));
      return accepted==="accepted"||accepted==="duplicate";
    }catch(error){this.status("Не удалось расшифровать или сохранить: "+error.message);return false;}
  }

  async deferSessionEvent(envelope,cursor,peerDevice){
    const key="deferred:event:"+envelope.event_id;
    const prior=await this.vault.get(key);
    await this.vault.put(key,{envelope,cursor:cursor||0,peerDevice,attempts:prior?.attempts||0,createdAt:prior?.createdAt||Date.now()});
  }
  async retryDeferredSessionEvents(peerDevice=null){
    // peerDevice=null retries only records whose peer already has an active
    // session, so periodic syncs cannot burn the bounded attempt budget while
    // the peer is still handshaking. An explicit peerDevice (session just
    // activated) retries that peer's records unconditionally.
    const deferred=await this.vault.getAll("deferred:event:");
    for(const record of deferred){
      if(!record?.envelope?.event_id)continue;
      if(peerDevice&&record.peerDevice!==peerDevice)continue;
      if(!peerDevice&&!this.sessions.has(record.peerDevice))continue;
      if((record.attempts||0)>=10){
        await this.vault.delete("deferred:event:"+record.envelope.event_id);
        continue;
      }
      await this.vault.put("deferred:event:"+record.envelope.event_id,{...record,attempts:(record.attempts||0)+1});
      const processed=await this.receive(record.envelope,record.cursor).catch(()=>false);
      if(processed)await this.vault.delete("deferred:event:"+record.envelope.event_id);
    }
  }

  async withReceiptLock(messageId,callback){
    const previous=this.receiptLocks.get(messageId)||Promise.resolve();
    const current=previous.catch(()=>{}).then(callback);
    this.receiptLocks.set(messageId,current);
    try{return await current;}
    finally{if(this.receiptLocks.get(messageId)===current)this.receiptLocks.delete(messageId);}
  }

  async queueReceipt(peer,messageId,state){
    if(!peer?.verified)throw new Error("Квитанция возможна только проверенному устройству");
    // The IndexedDB get→sign→put sequence is not atomic. Live receive, Relay
    // replay and explicit human confirmation can request the same receipt in
    // parallel. Serialize by the full receipt identity so only one signed
    // source record can be created for (peer, message, state).
    const lockKey="receipt-source:"+peer.device+":"+messageId+":"+state;
    return this.withReceiptLock(lockKey,async()=>{
      const key="pending-receipt:"+peer.device+":"+messageId+":"+state;
      if(await this.vault.get(key))return key;
      const payload=createReceiptPayload({
        conversationId:this.conversationId,messageId,fromDevice:this.device,toDevice:peer.device,
        state,at:new Date().toISOString()
      });
      const receipt=await signReceipt(this.identity,payload);
      await this.vault.put(key,{key,peerDevice:peer.device,messageId,state,receipt,createdAt:Date.now()});
      return key;
    });
  }

  async flushPendingReceipts(peer){
    if(!peer?.verified||!this.sessions.has(peer.device))return 0;
    const previous=this.receiptFlushLocks.get(peer.device)||Promise.resolve();
    const current=previous.catch(()=>{}).then(()=>this.flushPendingReceiptsOnce(peer));
    this.receiptFlushLocks.set(peer.device,current);
    try{return await current;}
    finally{if(this.receiptFlushLocks.get(peer.device)===current)this.receiptFlushLocks.delete(peer.device);}
  }

  async flushPendingReceiptsOnce(peer){
    const pending=await this.vault.getAll("pending-receipt:"+peer.device+":");
    pending.sort((a,b)=>(a.state==="RECEIVED"?0:1)-(b.state==="RECEIVED"?0:1)||a.createdAt-b.createdAt);
    const outbox=await this.vault.getAll("outbox:");
    let queued=0;
    for(const receipt of pending){
      // A pending signed receipt is the source record. Its outbox projection
      // is idempotently created and linked back to that source record. Do not
      // retire the source merely because a local queue write succeeded.
      let item=outbox.find(candidate=>candidate.kind==="receipt"&&candidate.pendingReceiptKey===receipt.key);
      if(!item){
        const meta={...this.baseMeta("receipt"),content_type:"application/json; charset=utf-8",created_at:Date.now()};
        const storageKey="outbox:receipt:"+encodeURIComponent(receipt.key);
        const candidate={
          envelope:null,outboxId:meta.event_id,storageKey,queuedAt:Date.now(),kind:"receipt",peerDevice:peer.device,
          pendingReceiptKey:receipt.key,
          logical:{receipt:receipt.receipt,metadata:meta}
        };
        item=await this.vault.putReceiptOutboxIfAbsent(storageKey,candidate);
        outbox.push(item);
      }
      queued++;
    }
    await this.flushPendingOutbox(peer);
    return queued;
  }

  async flushPendingOutbox(peer){
    const session=this.sessions.get(peer?.device);
    if(!peer?.verified||!session)return 0;
    const previous=this.outboxFlushLocks.get(peer.device)||Promise.resolve();
    const current=previous.catch(()=>{}).then(()=>this.flushPendingOutboxOnce(peer));
    this.outboxFlushLocks.set(peer.device,current);
    try{return await current;}
    finally{if(this.outboxFlushLocks.get(peer.device)===current)this.outboxFlushLocks.delete(peer.device);}
  }

  async markRecoveredMessageRelayAccepted(item,peer){
    const messageId=item.logical?.logicalId;
    if(item.kind!=="message"||!messageId)return null;
    return this.withReceiptLock(messageId,async()=>{
      const latest=await this.vault.advanceMessageState(messageId,"SENT");
      this.outgoingStateCache.set(messageId,latest.state);
      this.updateMessageStatus(messageId,latest.state,peer);
      return latest.state;
    });
  }

  async flushPendingOutboxOnce(peer){
    const session=this.sessions.get(peer?.device);
    if(!peer?.verified||!session)return 0;
    const records=await this.vault.getAll("outbox:");
    // Human receipts are latency-critical evidence. Never let an older
    // message retry (which may wait for a Relay ACK timeout) head-of-line
    // block RECEIVED/UNDERSTOOD receipts for the same peer.
    records.sort((a,b)=>(a.kind==="receipt"?0:1)-(b.kind==="receipt"?0:1)||a.queuedAt-b.queuedAt);
    let sent=0;
    for(const item of records){
      if(item.peerDevice!==peer.device)continue;
      let envelope=item.envelope;
      if(!envelope||envelope.session_id!==session.sessionId){
        if(!item.logical?.metadata){
          this.status("Исходящая запись "+(envelope?.event_id||"без ID")+" требует ручного восстановления: логическое содержимое не сохранено");
          continue;
        }
        const previousEventId=envelope?.event_id||item.outboxId;
        const metadata={...item.logical.metadata,event_id:"evt_"+randomId(20)};
        if(item.kind==="message"&&typeof item.logical.text==="string"){
          metadata.logical_message_id=item.logical.logicalId||metadata.logical_message_id||previousEventId;
          await this.attachIdentityCommitment(metadata,item.logical.text);
          item.logical.metadata=metadata;
          envelope=await encryptSessionRecord(session,metadata,item.logical.text);
        }else if(item.kind==="receipt"&&item.logical.receipt){
          envelope=await encryptSessionRecord(session,metadata,JSON.stringify(item.logical.receipt));
        }else{
          this.status("Неизвестный формат логической записи исходящей очереди");
          continue;
        }
        item.envelope=envelope;
        item.outboxId=envelope.event_id;
        item.reencryptedAt=Date.now();
        item.relayAcceptedSessionId=null;
        item.relayAcceptedAt=null;
        item.relayCursor=null;
        // Commit the replacement envelope before retiring the previous key.
        // A crash between these writes may leave two copies of one logical item;
        // it must never leave the durable outbox empty.
        const projection=item.kind==="message"&&item.logical?.logicalId
          ? await this.vault.putOutboxUnlessAcknowledged("outbox:"+envelope.event_id,item,item.logical.logicalId)
          : (await this.vault.put(item.storageKey||("outbox:"+envelope.event_id),item),"stored");
        // Receipt rows use a stable source-derived storage key across re-encryption.
        // Deleting item.storageKey here would delete the replacement just written above.
        // Message rows still retire the prior event-keyed projection after replacement commit.
        if(previousEventId&&previousEventId!==envelope.event_id&&!item.storageKey)
          await this.vault.delete("outbox:"+previousEventId);
        if(projection==="already-acknowledged")continue;
      }
      if(item.relayAcceptedSessionId===session.sessionId){
        // A crash can happen after the ACK metadata is committed but before
        // receipt-source cleanup. Finish that cleanup on the next flush; do
        // not strand an already-accepted signed receipt forever.
        if(item.kind==="receipt"){
          if(item.pendingReceiptKey)await this.vault.delete(item.pendingReceiptKey);
          await this.vault.delete(item.storageKey||("outbox:"+envelope.event_id));
        }else{
          // Recover the monotonic SENT projection if the browser crashed after
          // persisting Relay acceptance but before advancing the message state.
          await this.markRecoveredMessageRelayAccepted(item,peer);
        }
        continue;
      }
      const accepted=await this.transmitEnvelope(envelope,peer);
      // The peer may durably accept this exact attempt while the Relay
      // transmission is still awaiting its response. Its ACK handler retires
      // the outbox key. Never let this stale async continuation recreate it.
      const currentProjection=await this.vault.get(item.storageKey||("outbox:"+envelope.event_id));
      if(!currentProjection||JSON.stringify(currentProjection.envelope)!==JSON.stringify(envelope)){
        continue;
      }
      item.relayAcceptedSessionId=session.sessionId;
      item.relayAcceptedAt=Date.now();
      item.relayCursor=accepted.cursor;
      if(item.kind==="message"&&item.logical?.logicalId){
        await this.vault.putOutboxUnlessAcknowledged("outbox:"+envelope.event_id,item,item.logical.logicalId);
      }else{
        await this.vault.put(item.storageKey||("outbox:"+envelope.event_id),item);
      }
      // The relay ACK is sent only after the mailbox store's durable publish
      // succeeds. Keep message records until peer RECEIVED; a receipt record
      // can retire once its signed envelope is durably accepted by the relay.
      if(item.kind==="receipt"){
        // Retire the signed source record only after the matching Relay ACK
        // has been durably recorded in this outbox item. A crash or lost ACK
        // leaves both records available for idempotent retry.
        if(item.pendingReceiptKey)await this.vault.delete(item.pendingReceiptKey);
        await this.vault.delete(item.storageKey||("outbox:"+envelope.event_id));
      }else{
        // Relay acceptance is the durable SENT boundary. Keep this projection
        // under the same per-message lock as RECEIVED/UNDERSTOOD application.
        await this.markRecoveredMessageRelayAccepted(item,peer);
      }
      sent++;
    }
    if(sent)this.status("Исходящая очередь восстановлена · передано записей: "+sent);
    return sent;
  }

  async updateMessageState(messageId,nextState){
    const message=await this.vault.get("message:"+messageId);
    if(!message)throw new Error("Сообщение не найдено");
    const current=message.state||"UNKNOWN";
    const allowed=(current==="SENT"&&nextState==="RECEIVED")||(current==="RECEIVED"&&nextState==="ACKNOWLEDGED")||(current==="ACKNOWLEDGED"&&nextState==="UNDERSTOOD");
    if(!allowed&&current!==nextState)throw new Error("Недопустимый переход "+current+" → "+nextState);
    return this.vault.advanceMessageState(messageId,nextState);
  }

  async confirmAcknowledged(messageId,peer,button){
    if(button)button.disabled=true;
    try{
      await this.queueReceipt(peer,messageId,"ACKNOWLEDGED");
      const message=await this.updateMessageState(messageId,"ACKNOWLEDGED");
      this.updateMessageStatus(messageId,message.state,peer);
    }catch(error){
      if(button)button.disabled=false;
      this.status("Подтверждение получения не создано: "+error.message);
      return;
    }
    try{
      await this.flushPendingReceipts(peer);
      this.status("ACKNOWLEDGED · ваше подтверждение получения сохранено и передано собеседнику");
    }catch(error){
      this.status("ACKNOWLEDGED · подтверждение сохранено; отправка квитанции ожидает соединения: "+error.message);
    }
  }

  async confirmUnderstood(messageId,peer,button){
    if(button)button.disabled=true;
    try{
      await this.queueReceipt(peer,messageId,"UNDERSTOOD");
      const message=await this.updateMessageState(messageId,"UNDERSTOOD");
      this.updateMessageStatus(messageId,message.state,peer);
    }catch(error){
      if(button)button.disabled=false;
      this.status("Подтверждение понимания не создано: "+error.message);
      return;
    }
    try{
      await this.flushPendingReceipts(peer);
      this.status("UNDERSTOOD · ваше подтверждение сохранено и передано собеседнику");
    }catch(error){
      this.status("UNDERSTOOD · подтверждение сохранено; отправка квитанции ожидает соединения: "+error.message);
    }
  }

  async drainDeferredSignals(peer){
    if(!peer?.verified || !peer.linkId)return;
    const queued=this.deferredSignals.get(peer.linkId)||[];
    this.deferredSignals.delete(peer.linkId);
    for(const payload of queued){
      if(payload?.sucpHandshake) await this.onHandshakeSignal(peer.linkId,payload.sucpHandshake);
      else if(payload?.sucpRtc) await this.onRtcSignal(peer.linkId,payload.sucpRtc);
    }
  }
  signalPeer(peer,payload){if(!peer?.linkId)throw new Error("LINK peer route unavailable");this.send({type:"signal",to:peer.linkId,payload:{sucpHandshake:payload}});}
  async startSession(peer){
    if(!peer?.verified||this.sessions.has(peer.device)||this.sessionOffers.has(peer.device))return;
    if((this.device<peer.device?-1:this.device>peer.device?1:0)>0)return;
    const local=await createSessionOffer(this.identity,{conversationId:this.conversationId,initiatorDevice:this.device,responderDevice:peer.device});
    this.sessionOffers.set(peer.device,local);
    this.signalPeer(peer,{kind:"hello",signedOffer:{offer:local.offer,signature:local.signature}});
    this.status("SUCP: ожидается аутентифицированный ответ собеседника");
  }
  async onHandshakeSignal(from,payload){
    const peer=[...this.peers.values()].find(p=>p.linkId===from);
    if(!peer||!peer.verified)throw new Error("Handshake от непроверенного участника отклонён");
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
      this.flushPendingReceipts(peer).catch(error=>this.status("Восстановление исходящей очереди ожидает соединения: "+error.message));
      this.retryDeferredSessionEvents(peer.device).catch(error=>this.status("Повтор отложенных событий: "+error.message));
      const rtc=this.rtc.get(peer.device);
      if(rtc?.channel)this.flushPendingP2PAcks(rtc,rtc.channel).catch(error=>this.status("P2P ACK recovery: "+error.message));
      this.status("SUCP: двустороннее подтверждение сессии завершено · "+peer.name);
      return;
    }
    if(payload.kind==="finish-ack"){
      const pending=this.sessionPending.get(peer.device);if(!pending||pending.phase!=="await-finish-ack")throw new Error("Неожиданный FINISH_ACK");
      if(!(await verifySessionFinishAck(pending.session,payload.acknowledgement)))throw new Error("Неверный FINISH_ACK");
      this.sessions.set(peer.device,pending.session);this.sessionPending.delete(peer.device);
      this.flushPendingReceipts(peer).catch(error=>this.status("Восстановление исходящей очереди ожидает соединения: "+error.message));
      this.retryDeferredSessionEvents(peer.device).catch(error=>this.status("Повтор отложенных событий: "+error.message));
      const rtc=this.rtc.get(peer.device);
      if(rtc?.channel)this.flushPendingP2PAcks(rtc,rtc.channel).catch(error=>this.status("P2P ACK recovery: "+error.message));
      this.status("SUCP: двустороннее подтверждение сессии завершено · "+peer.name);
    }
  }

  async startRtc(peer){
    if(!window.RTCPeerConnection || !peer?.linkId || !peer.verified || this.rtc.has(peer.device) || this.rtcStarting.has(peer.device))return;
    // Deterministic initiator avoids simultaneous-offer glare.
    if((this.device<peer.device?-1:this.device>peer.device?1:0)>0)return;
    this.rtcStarting.add(peer.device);
    try{
      const pc=new RTCPeerConnection(this.rtcConfig());const state={pc,channel:null,peer,remoteReady:false,iceQueue:[]};this.rtc.set(peer.device,state);
      const dc=pc.createDataChannel("sucp-v1",{ordered:true});this.attachDataChannel(state,dc);
      this.attachLocalMedia(state);this.bindRemoteMedia(state);
        pc.onsignalingstatechange=()=>{if(pc.signalingState==="stable"&&state.mediaNegotiationPending&&(this.device<peer.device?-1:this.device>peer.device?1:0)<0)this.negotiateMedia(state).catch(error=>this.status("Media renegotiation: "+error.message));};
      pc.onicecandidate=e=>{if(e.candidate)this.send({type:"signal",to:peer.linkId,payload:{sucpRtc:{kind:"ice",candidate:e.candidate}}});};
      pc.onconnectionstatechange=()=>{if(["failed","closed","disconnected"].includes(pc.connectionState)){state.channel=null;this.scheduleRtcRecovery(state);}else if(pc.connectionState==="connected"){this.transport="p2p";this.status("SUCP · прямой P2P DataChannel активен");}};
      const offer=await pc.createOffer();await pc.setLocalDescription(offer);this.send({type:"signal",to:peer.linkId,payload:{sucpRtc:{kind:"offer",description:pc.localDescription}}});
    }finally{this.rtcStarting.delete(peer.device);}
  }
  attachLocalMedia(state){
    const stream=this.mediaStreams.get(state.peer.device);if(!stream)return;
    state.mediaSenders??=new Map();
    for(const track of stream.getTracks()){
      if(state.mediaSenders.has(track.kind)){
        const existing=state.mediaSenders.get(track.kind);
        const transceiver=state.pc.getTransceivers().find(item=>item.sender===existing);
        if(transceiver && transceiver.direction!=="sendrecv")transceiver.direction="sendrecv";
        continue;
      }
      let sender;
      // When answering an offer that already contains this media section,
      // reuse its recvonly transceiver. Creating a second transceiver here can
      // leave the negotiated m-line recvonly (Firefox/WebKit are strict about
      // the offer/answer m-line mapping).
      const reusable=state.pc.getTransceivers().find(item=>
        item.receiver.track?.kind===track.kind && !item.sender.track &&
        item.direction!=="inactive"
      );
      if(reusable){
        sender=state.pc.addTrack(track,stream);
      }else if(track.kind==="video"){
        try{
          const transceiver=state.pc.addTransceiver(track,{direction:"sendrecv",streams:[stream],sendEncodings:[
            {rid:"h",active:true,scaleResolutionDownBy:1,maxBitrate:2500000},
            {rid:"m",active:true,scaleResolutionDownBy:2,maxBitrate:900000},
            {rid:"l",active:true,scaleResolutionDownBy:4,maxBitrate:250000}
          ]});
          sender=transceiver.sender;
        }catch{sender=state.pc.addTrack(track,stream);}
      }else sender=state.pc.addTrack(track,stream);
      state.mediaSenders.set(track.kind,sender);
    }
  }
  async replaceMediaTrack(peerDevice,track){
    const state=this.rtc.get(peerDevice);if(!state)throw new Error("No active WebRTC peer");
    state.mediaSenders??=new Map();
    const sender=state.mediaSenders.get(track.kind);
    if(sender){
      await sender.replaceTrack(track);
      const transceiver=state.pc.getTransceivers().find(item=>item.sender===sender);
      if(transceiver && transceiver.direction!=="sendrecv")transceiver.direction="sendrecv";
    }else{
      const stream=this.mediaStreams.get(peerDevice);
      if(!stream)throw new Error("No local media stream");
      stream.addTrack(track);this.attachLocalMedia(state);
    }
    this.status("SUCP · "+track.kind+" track replaced without restarting the session");
  }
  async sampleMediaQuality(peerDevice){
    const state=this.rtc.get(peerDevice);if(!state)return null;
    const stats=await state.pc.getStats();
    let available=0,loss=0;
    for(const report of stats.values()){
      if(report.type==="candidate-pair"&&(report.selected||report.nominated&&report.state==="succeeded")){
        available=Math.max(available,report.availableOutgoingBitrate||0);
      }else if(report.type==="remote-inbound-rtp"&&report.kind==="video"){
        loss=Math.max(loss,report.fractionLost||0);
      }
    }
    const profile=available<500000||loss>0.08?"low":available<1600000||loss>0.03?"balanced":"high";
    if(profile!==state.mediaQualityProfile){
      const changed=await this.adaptMediaQuality(peerDevice,profile);
      if(changed)state.mediaQualityProfile=profile;
    }
    return {profile,availableOutgoingBitrate:available,fractionLost:loss};
  }
  startMediaAdaptation(peerDevice){
    const state=this.rtc.get(peerDevice);if(!state||!state.mediaSenders?.has("video"))return;
    this.stopMediaAdaptation(peerDevice);
    const sample=()=>this.sampleMediaQuality(peerDevice).catch(error=>this.status("Media adaptation: "+error.message));
    state.mediaAdaptationTimer=setInterval(sample,3000);
    sample();
  }
  stopMediaAdaptation(peerDevice){
    const state=this.rtc.get(peerDevice);
    if(state?.mediaAdaptationTimer){clearInterval(state.mediaAdaptationTimer);state.mediaAdaptationTimer=null;}
  }
  async adaptMediaQuality(peerDevice,profile="balanced"){
    const state=this.rtc.get(peerDevice);if(!state)throw new Error("No active WebRTC peer");
    const profiles={
      low:{bitrates:[180000,100000,50000],framerate:15},
      balanced:{bitrates:[900000,350000,150000],framerate:24},
      high:{bitrates:[2500000,900000,300000],framerate:30}
    };
    const selected=profiles[profile];if(!selected)throw new Error("Unknown media quality profile");
    const sender=state.mediaSenders?.get("video");
    if(!sender)return false;
    const params=sender.getParameters();params.encodings??=[{}];
    params.encodings.forEach((encoding,index)=>{
      encoding.active=true;
      encoding.maxBitrate=selected.bitrates[Math.min(index,selected.bitrates.length-1)];
      encoding.maxFramerate=selected.framerate;
    });
    if("degradationPreference" in params)params.degradationPreference="maintain-framerate";
    await sender.setParameters(params);
    window.dispatchEvent(new CustomEvent("sucp:media-quality",{detail:{peerDevice,profile}}));
    return true;
  }
  async negotiateMedia(state){
    if(!state.mediaNegotiationPending||state.pc.signalingState!=="stable")return;
    state.mediaNegotiationPending=false;
    const offer=await state.pc.createOffer();await state.pc.setLocalDescription(offer);
    this.send({type:"signal",to:state.peer.linkId,payload:{sucpRtc:{kind:"offer",description:state.pc.localDescription}}});
  }
  bindRemoteMedia(state){
    state.pc.ontrack=event=>{
      const detail={peerDevice:state.peer.device,track:event.track,streams:event.streams};
      window.dispatchEvent(new CustomEvent("sucp:remote-track",{detail}));
      this.status("SUCP · получен удалённый "+event.track.kind+"-трек");
    };
  }
  async startMedia(peerDevice,constraints={audio:true,video:true}){
    if(!navigator.mediaDevices?.getUserMedia)throw new Error("Media capture requires a secure context and browser permission");
    const peer=this.peers.get(peerDevice);
    if(!peer?.verified)throw new Error("Verify the peer fingerprint before starting media");
    const stream=await navigator.mediaDevices.getUserMedia(constraints);
    const previous=this.mediaStreams.get(peerDevice);
    this.mediaStreams.set(peerDevice,stream);
    let state=this.rtc.get(peerDevice);
    if(!state && (this.device<peer.device?-1:this.device>peer.device?1:0)<0){
      await this.startRtc(peer);state=this.rtc.get(peerDevice);
    }
    if(!state && (this.device<peer.device?-1:this.device>peer.device?1:0)>0){
      // The deterministic offerer owns SDP creation. Keep local tracks ready;
      // the incoming offer path adds them before creating the answer.
      this.send({type:"signal",to:peer.linkId,payload:{sucpRtc:{kind:"renegotiate-request"}}});
      this.status("SUCP · медиатрек готов; ожидается SDP offer собеседника");
      return stream;
    }
    if(!state)throw new Error("WebRTC negotiation could not be started");
    state.mediaSenders??=new Map();
    for(const track of stream.getTracks()){
      const sender=state.mediaSenders.get(track.kind);
      if(sender)await sender.replaceTrack(track);
    }
    this.attachLocalMedia(state);
    if(previous && previous!==stream)for(const track of previous.getTracks())track.stop();
    state.mediaNegotiationPending=true;
    if((this.device<peer.device?-1:this.device>peer.device?1:0)<0){
      if(state.pc.signalingState==="stable")await this.negotiateMedia(state);
    }else{
      this.send({type:"signal",to:peer.linkId,payload:{sucpRtc:{kind:"renegotiate-request"}}});
    }
    this.startMediaAdaptation(peerDevice);
    this.status("SUCP · локальные аудио/видео треки подключены");
    return stream;
  }
  stopMedia(peerDevice){
    const stream=this.mediaStreams.get(peerDevice);if(!stream)return;
    this.stopMediaAdaptation(peerDevice);
    for(const track of stream.getTracks())track.stop();
    this.mediaStreams.delete(peerDevice);
    const state=this.rtc.get(peerDevice);
    if(state)for(const sender of state.pc.getSenders())if(sender.track)state.pc.removeTrack(sender);
    this.status("SUCP · локальные медиатрекы остановлены");
  }
  scheduleRtcRecovery(state){
    const peer=state.peer,device=peer?.device;
    if(!device || this.rtc.get(device)!==state || state.recoveryScheduled)return;
    state.recoveryScheduled=true;
    this.transport="relay";
    this.stopMediaAdaptation(device);
    this.status("P2P потерян · Relay активен · восстанавливаем прямой канал");
    try{state.pc.close();}catch{}
    this.rtc.delete(device);
    setTimeout(()=>{
      if(peer.verified && !this.rtc.has(device)){
        this.startRtc(peer).catch(error=>this.status("P2P recovery: "+error.message));
      }
    },250);
  }
  async transportEventId(envelope){
    return deriveTransportEventId(envelope);
  }
  async sendP2PAck(dc,envelope,sessionId=envelope.session_id){
    const transportEventId=await this.transportEventId(envelope);
    const key="transport-ack:"+transportEventId;
    await this.vault.put(key,{eventId:envelope.event_id,transportEventId,
      originalSessionId:envelope.session_id,sessionId,peerDevice:envelope.sender_device});
    if(dc.readyState==="open")dc.send(JSON.stringify({kind:"ack",session_id:sessionId,
      event_id:envelope.event_id,transport_event_id:transportEventId}));
  }
  async flushPendingP2PAcks(state,dc){
    if(dc.readyState!=="open")return;
    const session=this.sessions.get(state.peer.device);
    if(!session?.sessionId)return;
    for(const pending of await this.vault.getAll("transport-ack:")){
      if(pending.peerDevice!==state.peer.device)continue;
      if(dc.readyState!=="open")return;
      dc.send(JSON.stringify({kind:"ack",session_id:session.sessionId,
        event_id:pending.eventId,transport_event_id:pending.transportEventId}));
    }
  }

  attachDataChannel(state,dc){
    state.channel=dc;
    // Rust sends UTF-8 JSON as binary SCTP payloads. Normalize binaryType
    // and decode both ArrayBuffer and Blob so mixed Rust/browser frames take
    // the same authenticated receive path as browser text frames.
    try{dc.binaryType="arraybuffer";}catch{}
    dc.onopen=()=>{this.transport="p2p";this.status("SUCP · P2P DataChannel активен");
      this.flushPendingP2PAcks(state,dc).catch(error=>this.status("P2P ACK recovery: "+error.message));};
    dc.onclose=()=>{state.channel=null;this.scheduleRtcRecovery(state);};
    dc.onerror=()=>{state.channel=null;this.scheduleRtcRecovery(state);};
    dc.onmessage=async e=>{
      let packet;
      try{
        let raw=e.data;
        if(typeof raw!=="string"){
          if(raw instanceof ArrayBuffer)raw=new TextDecoder().decode(raw);
          else if(ArrayBuffer.isView(raw))raw=new TextDecoder().decode(raw);
          else if(typeof Blob!=="undefined"&&raw instanceof Blob)raw=await raw.text();
          else throw new Error("Unsupported DataChannel payload type");
        }
        packet=JSON.parse(raw);
      }catch(error){this.status("P2P frame decode: "+error.message);return;}
      try{
        if(packet.kind==="envelope"){
          const accepted=await this.receive(packet.envelope,0);
          // The ACK boundary is the durable inbox record, not cursor/UI work
          // after commit. Verify the committed envelope identity before ACK.
          const logicalId=packet.envelope.logical_message_id||packet.envelope.event_id;
          const committed=accepted ? null : await this.vault.get("inbox:"+logicalId);
          const durable=accepted || (
            committed?.envelope?.sender_device===packet.envelope.sender_device &&
            (committed?.envelope?.event_id===packet.envelope.event_id || committed?.envelope?.logical_message_id===logicalId)
          );
          if(durable && dc.readyState==="open"){
            await this.sendP2PAck(dc,packet.envelope);
          }
        }else if(packet.kind==="ack"){
          const activeSession=this.sessions.get(state.peer.device);
          if(!activeSession?.sessionId||activeSession.sessionId!==packet.session_id)
            throw new Error("ACK belongs to a different active SUCP session");
          const pending=await this.vault.get("outbox:"+packet.event_id);
          let envelopeSnapshot=null;
          if(pending){
            const expected=await this.transportEventId(pending.envelope);
            if(expected!==packet.transport_event_id)throw new Error("ACK transport_event_id does not match the persisted attempt");
            envelopeSnapshot=JSON.stringify(pending.envelope);
          }
          const retired=await this.vault.retireOutboxForTransportAck(
            packet.event_id,packet.transport_event_id,packet.session_id,envelopeSnapshot
          );
          if(retired==="accepted"||retired==="duplicate"){
            // A durable tombstone survives loss of this non-durable DataChannel
            // write. A duplicate ACK re-enters this branch and sends confirmation.
            if(dc.readyState==="open")dc.send(JSON.stringify({kind:"ack-confirm",
              session_id:packet.session_id,event_id:packet.event_id,
              transport_event_id:packet.transport_event_id}));
            this.status("Собеседник подтвердил сохранение сообщения · "+packet.event_id);
          }else if(retired==="stale"){
            throw new Error("ACK no longer matches the persisted outbound attempt");
          }
        }else if(packet.kind==="ack-confirm"){
          const activeSession=this.sessions.get(state.peer.device);
          if(!activeSession?.sessionId||activeSession.sessionId!==packet.session_id)
            throw new Error("ACK confirmation belongs to a different active SUCP session");
          const key="transport-ack:"+packet.transport_event_id;
          const pending=await this.vault.get(key);
          if(pending?.eventId===packet.event_id)await this.vault.delete(key);
        }
      }catch(error){this.status("P2P SUCP frame: "+error.message);}
    };
  }
  async onRtcSignal(from,payload){
    if(!payload?.kind)return;
    const peer=[...this.peers.values()].find(p=>p.linkId===from);if(!peer)return;
    let state=this.rtc.get(peer.device);
    if(payload.kind==="ice"){
      // Trickle ICE can overtake the offer on the signaling path. Retain candidates
      // even before a PeerConnection exists; never silently discard early candidates.
      if(!state){
        const queue=this.iceQueues.get(peer.device)||[];
        if(queue.length<256)queue.push(payload.candidate);
        this.iceQueues.set(peer.device,queue);
        return;
      }
      if(state.remoteReady){try{await state.pc.addIceCandidate(payload.candidate);}catch(error){this.status("ICE candidate rejected: "+error.message);}}
      else if(state.iceQueue.length<256)state.iceQueue.push(payload.candidate);
      return;
    }
    if(payload.kind==="renegotiate-request"){
      if((this.device<peer.device?-1:this.device>peer.device?1:0)<0&&state){
        state.mediaNegotiationPending=true;
        if(state.pc.signalingState==="stable")await this.negotiateMedia(state);
      }
      return;
    }
    if(payload.kind==="offer"){
      if(!state){
        const pc=new RTCPeerConnection(this.rtcConfig());
        state={pc,channel:null,peer,remoteReady:false,iceQueue:this.iceQueues.get(peer.device)||[]};
        this.iceQueues.delete(peer.device);this.rtc.set(peer.device,state);
        pc.ondatachannel=e=>this.attachDataChannel(state,e.channel);
        this.bindRemoteMedia(state);
        pc.onicecandidate=e=>{if(e.candidate)this.send({type:"signal",to:from,payload:{sucpRtc:{kind:"ice",candidate:e.candidate}}});};
        pc.onconnectionstatechange=()=>{if(pc.connectionState==="connected"){this.transport="p2p";this.status("SUCP · прямой P2P канал активен");}else if(["failed","closed"].includes(pc.connectionState)){state.channel=null;this.transport="relay";this.status("P2P недоступен · Relay активен");}};
      }
      if(state.pc.signalingState!=="stable" && state.pc.remoteDescription)throw new Error("Unexpected WebRTC offer in "+state.pc.signalingState);
      // The peer state may predate local media capture. Always attach newly
      // acquired tracks before answering a renegotiation offer; only doing this
      // when the RTCPeerConnection is first created silently drops the responder's
      // audio/video tracks on an already-open DataChannel session.
      await state.pc.setRemoteDescription(payload.description);state.remoteReady=true;
      // Apply local tracks only after the remote offer has created its m-lines;
      // addTrack() can then bind to the matching recvonly transceiver.
      this.attachLocalMedia(state);
      // Preserve bidirectional media intent when tracks are attached after the
      // initial DataChannel-only offer.
      for(const transceiver of state.pc.getTransceivers()){
        if(transceiver.sender.track && transceiver.direction!=="sendrecv")transceiver.direction="sendrecv";
      }
      this.startMediaAdaptation(peer.device);
      for(const candidate of state.iceQueue.splice(0)){try{await state.pc.addIceCandidate(candidate);}catch(error){this.status("ICE candidate rejected: "+error.message);}}
      const answer=await state.pc.createAnswer();await state.pc.setLocalDescription(answer);
      this.send({type:"signal",to:from,payload:{sucpRtc:{kind:"answer",description:state.pc.localDescription}}});
    }else if(payload.kind==="answer"&&state){
      await state.pc.setRemoteDescription(payload.description);state.remoteReady=true;
      for(const candidate of state.iceQueue.splice(0)){try{await state.pc.addIceCandidate(candidate);}catch(error){this.status("ICE candidate rejected: "+error.message);}}
    }
  }
  async transmitEnvelope(envelope,peer){
    // Register before send: a fast Relay ACK may arrive in the next task.
    const accepted=await new Promise((resolve,reject)=>{
      const eventId=envelope.event_id;
      if(this.pending.has(eventId)){reject(new Error("Relay publish already pending for "+eventId));return;}
      const timer=setTimeout(()=>{
        this.pending.delete(eventId);
        reject(new Error("Relay ACK timeout for "+eventId));
      },10000);
      this.pending.set(eventId,{resolve,reject,timer});
      try{this.send({type:"sucp:publish",envelope});}
      catch(error){clearTimeout(timer);this.pending.delete(eventId);reject(error);}
    });
    // Relay ACK is the durable mailbox acceptance boundary. P2P is an
    // opportunistic duplicate path and cannot replace or downgrade that ACK.
    const state=this.rtc.get(peer.device);let p2p=false;
    if(state?.channel?.readyState==="open"){
      try{state.channel.send(JSON.stringify({kind:"envelope",envelope}));p2p=true;}
      catch{state.channel=null;}
    }
    return {...accepted,via:p2p?"p2p+relay":"relay"};
  }
  renderPeers(){
    const el=$("sucpPeers");if(!el)return;
    el.textContent="Участники SUCP: "+[...this.peers.values()].map(p=>p.name+" · "+p.fingerprint+(p.verified?" ✓ проверен":" · НЕ ПРОВЕРЕН")).join(" | ");
  }
  renderMessage(from,text,mine,messageId,state="UNKNOWN",peer=null){
    const box=$("sucpMessages");if(!box)return;
    const p=document.createElement("p");p.dataset.messageId=messageId||"";
    const b=document.createElement("b");b.textContent=(mine?"Вы":from)+": ";
    p.append(b,document.createTextNode(text));
    const status=document.createElement("small");status.className="sucp-state";status.dataset.receiptState="1";
    status.textContent=this.receiptLabel(state,mine);p.append(status);
    if(!mine&&peer?.verified){
      if(state==="RECEIVED")this.addAcknowledgementButton(p,messageId,peer);
      else if(state==="ACKNOWLEDGED")this.addUnderstandingButton(p,messageId,peer);
    }
    box.append(p);box.scrollTop=box.scrollHeight;
  }
  receiptLabel(state,mine){
    const labels={
      SENT:"SENT · зашифрованный конверт долговременно принят Relay; ожидается квитанция устройства",
      RECEIVED:"RECEIVED · зашифровано, проверено и сохранено на устройстве получателя",
      ACKNOWLEDGED:mine?"ACKNOWLEDGED · получатель явно подтвердил получение":"ACKNOWLEDGED · вы явно подтвердили получение",
      UNDERSTOOD:mine?"UNDERSTOOD · получатель явно подтвердил понимание":"UNDERSTOOD · вы явно подтвердили понимание",
      PENDING_SEND:"Ожидает отправки",
      UNKNOWN:"Статус не подтверждён"
    };
    return labels[state]||"Статус не подтверждён";
  }
  addAcknowledgementButton(messageElement,messageId,peer){
    if(messageElement.querySelector(".sucp-acknowledge"))return;
    const button=document.createElement("button");button.type="button";button.className="sucp-acknowledge";
    button.textContent="Подтвердить получение";
    button.addEventListener("click",()=>this.confirmAcknowledged(messageId,peer,button));
    messageElement.append(button);
  }
  addUnderstandingButton(messageElement,messageId,peer){
    if(messageElement.querySelector(".sucp-understood"))return;
    const button=document.createElement("button");button.type="button";button.className="sucp-understood";
    button.textContent="Я понял это сообщение";
    button.addEventListener("click",()=>this.confirmUnderstood(messageId,peer,button));
    messageElement.append(button);
  }
  updateMessageStatus(messageId,state,peer){
    const box=$("sucpMessages");
    const p=box?[...box.querySelectorAll("[data-message-id]")].find(el=>el.dataset.messageId===messageId):null;
    const mine=p?.querySelector("b")?.textContent?.startsWith("Вы:");
    const status=p?.querySelector("[data-receipt-state]");
    if(status)status.textContent=this.receiptLabel(state,!!mine);
    window.__sgUI?.updateMsgStatus(messageId,state);
    if(!p)return;
    const acknowledgement=p.querySelector(".sucp-acknowledge");
    const understanding=p.querySelector(".sucp-understood");
    if(state!=="RECEIVED"&&acknowledgement)acknowledgement.remove();
    if(state==="UNDERSTOOD"&&understanding)understanding.remove();
    if(!mine&&peer?.verified){
      if(state==="RECEIVED")this.addAcknowledgementButton(p,messageId,peer);
      else if(state==="ACKNOWLEDGED")this.addUnderstandingButton(p,messageId,peer);
    }
  }
  async sendHumanMessage(message,recipient={}){
    if(!message||message.schema!=="human-message/1"||typeof message.id!=="string"||typeof message.body!=="string")
      throw new TypeError("Каноническое HumanMessage обязательно");
    const verified=[...this.peers.values()].filter(peer=>peer.verified);
    const requestedDevice=recipient.sucpDeviceId||null;
    const peer=requestedDevice
      ? verified.find(candidate=>candidate.device===requestedDevice)
      : verified.length===1?verified[0]:null;
    if(!peer)return {status:"unavailable",reason:verified.length>1&&!requestedDevice
      ?"Для нескольких проверенных устройств требуется явный выбор адресата"
      :"Нет единственного адресата с независимо сверенным отпечатком"};
    if(!this.sessions.has(peer.device))return {status:"unavailable",reason:"Защищённая сессия с адресатом ещё не установлена"};
    const result=await this.sendText(message.body,{
      logicalMessageId:message.id,createdAt:message.createdAt,contentType:message.contentType,peerDeviceId:peer.device
    });
    return {...result,peerDevice:peer.device};
  }
  async sendText(text,options={}){
    if(!text)return {status:"rejected",reason:"Пустое сообщение"};
    const peer=options.peerDeviceId
      ? [...this.peers.values()].find(candidate=>candidate.device===options.peerDeviceId&&candidate.verified)
      : [...this.peers.values()].find(candidate=>candidate.verified);
    if(!peer)throw new Error("Нет собеседника с независимо сверенным отпечатком ключа");
    const causalParentIds=options.causalParentIds??[];
    if(!Array.isArray(causalParentIds)||causalParentIds.some(id=>typeof id!=="string"||!/^[A-Za-z0-9_-]{16,128}$/.test(id))
      ||new Set(causalParentIds).size!==causalParentIds.length)throw new TypeError("Некорректные причинные родители сообщения");
    const meta={...this.baseMeta("message"),content_type:options.contentType||"text/plain; charset=utf-8",
      causal_parent_ids:[...causalParentIds].sort(),created_at:options.createdAt??Date.now()};
    const session=this.sessions.get(peer.device);if(!session)throw new Error("Защищённая сессия ещё не установлена");
    const logicalId=options.logicalMessageId||meta.event_id;
    meta.logical_message_id=logicalId;
    await this.attachIdentityCommitment(meta,text);
    const envelope=await encryptSessionRecord(session,meta,text);
    const message={text,from:"Вы",toDevice:peer.device,toName:peer.name,at:meta.created_at,id:logicalId,state:"PENDING_SEND"};
    await this.vault.put("message:"+logicalId,message);
    await this.vault.put("outbox:"+envelope.event_id,{
      envelope,outboxId:envelope.event_id,queuedAt:Date.now(),kind:"message",peerDevice:peer.device,
      logical:{text,metadata:meta,logicalId}
    });
    this.renderMessage("Вы",text,true,logicalId,"PENDING_SEND",peer);
    // Project the durable logical message into the shared conversation timeline
    // before transport I/O. Relay may be slow or unavailable; the user must
    // still see the locally committed message and its PENDING_SEND state.
    try {
      window.__sgUI?.addMsg({id:logicalId,mine:true,name:"Вы",text,at:meta.created_at,via:"SUCP",deliveryState:"PENDING_SEND"});
    } catch(error) {
      this.status("Сообщение сохранено локально; общая лента не обновилась: "+error.message);
    }
    // Serialize the transport submission and SENT projection with receipt
    // application. A fast RECEIVED receipt must never be overwritten by a
    // late SENT write from this sendText continuation.
    let via, relayCursor=null;
    const finalState=await this.withReceiptLock(logicalId,async()=>{
      const accepted=await this.transmitEnvelope(envelope,peer);
      const queued=await this.vault.get("outbox:"+envelope.event_id);
      if(!queued)throw new Error("Исходящая запись исчезла до Relay ACK");
      queued.relayAcceptedSessionId=session.sessionId;
      queued.relayAcceptedAt=Date.now();
      queued.relayCursor=accepted.cursor;
      await this.vault.put("outbox:"+envelope.event_id,queued);
      via=accepted.via;
      relayCursor=accepted.cursor;
      const latest=await this.vault.advanceMessageState(logicalId,"SENT");
      this.outgoingStateCache.set(logicalId,latest.state);
      // Keep the DOM projection inside the same per-message critical section
      // as the durable SENT compare-and-set. A RECEIVED handler queued behind
      // this lock must be the next writer; updating the DOM after releasing
      // the lock lets this stale SENT continuation overwrite its newer UI.
      this.updateMessageStatus(logicalId,latest.state,peer);
      return latest.state;
    });
    if(finalState==="SENT"){
      if(via==="relay")this.status("SENT · исходящий конверт передан Relay; ожидается RECEIVED");else this.status("SENT · исходящий конверт передан Relay и P2P; ожидается RECEIVED");
    }
    $("sucpText").value="";
    // The shared timeline was updated inside the per-message receipt lock.
    // Do not publish finalState again here: a RECEIVED receipt may have advanced
    // the durable projection after this lock was released, and this continuation
    // would otherwise regress the shared UI back to stale SENT.
    return {status:"queued",messageId:logicalId,eventId:envelope.event_id,via,cursor:relayCursor};
  }
  async restore(){
    this.cursor=await this.vault.get("cursor:"+this.conversationId)||0;
    const peers=await this.vault.getAll("peer:");
    for(const p of peers)this.peers.set(p.device,{...p,verified:!!p.verified});
    const records=await this.vault.getAll("message:");
    for(const m of records.sort((a,b)=>a.at-b.at)){
      if(m.type==="receipt"||typeof m.text!=="string")continue;
      const mine=m.from==="Вы";
      const peer=this.peers.get(mine?m.toDevice:m.fromDevice);
      this.renderMessage(m.from,m.text,mine,m.id,m.state||"UNKNOWN",peer);
      window.__sgUI?.addMsg({id:m.id,mine,name:mine?"Вы":m.from,text:m.text,at:m.at,via:"SUCP",deliveryState:m.state||"UNKNOWN"},{fresh:false});
    }
    this.renderPeers();
  }
}
export async function startSUCP(options){
  if(window.__singulyarSUCP) return window.__singulyarSUCP;
  const client=new SUCPClient(options);window.__singulyarSUCP=client;
  await client.start();return client;
}
export { securityStatus };
