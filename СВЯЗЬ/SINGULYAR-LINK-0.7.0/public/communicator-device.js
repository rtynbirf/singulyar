import { CommunicatorDeviceStore } from "./communicator-device-store.js";
const $ = id => document.getElementById(id);
const state = { ws:null, room:"", name:"", id:null, retry:0, seen:new Set(), pending:new Map(), acknowledgements:new Map(), intentional:false, deviceStore:null, deviceIdentity:null, flushing:false, outboxRetryTimer:null };
const params = new URLSearchParams(location.search);
$("room").value = params.get("room") || "";
function status(text,good=false){$("connection").textContent=text;$("connection").dataset.state=good?"connected":"waiting";}
function addMessage(m){
  if(!m || typeof m.id!=="string" || state.seen.has(m.id))return;
  state.seen.add(m.id);
  const el=document.createElement("article");el.className="message"+(m.from===state.id?" mine":"");el.dataset.logicalMessageId=m.id;
  const meta=document.createElement("div");meta.className="meta";meta.textContent=(m.from===state.id?"Вы":m.name||"Участник")+" · "+new Date(m.at||Date.now()).toLocaleString();
  const body=document.createElement("div");body.textContent=m.text||"";
  el.append(meta,body);
  const actions=document.createElement("div");actions.className="message-actions";
  if(m.from!==state.id){
    const ack=document.createElement("button");ack.type="button";ack.textContent="Получил";
    ack.addEventListener("click",()=>sendHumanAck(m.id,"acknowledged"));actions.append(ack);
    const understood=document.createElement("button");understood.type="button";understood.textContent="Понял";
    understood.addEventListener("click",()=>sendHumanAck(m.id,"understood"));actions.append(understood);
  }
  const receipt=document.createElement("small");receipt.className="message-receipt";receipt.textContent=acknowledgementLabel(state.acknowledgements.get(m.id));
  actions.append(receipt);el.append(actions);
  $("messages").append(el);$("messages").scrollTop=$("messages").scrollHeight;
  state.pending.delete(m.id);
}
function acknowledgementLabel(stage){return stage==="understood"?"Человек подтвердил понимание":stage==="acknowledged"?"Человек подтвердил получение":""}
async function sendHumanAck(logicalMessageId,stage){
  try{
    await initializeDevice();
    await state.deviceStore.signHumanAcknowledgement(logicalMessageId,stage);
    await flushHumanAckOutbox();
    if(state.ws?.readyState!==WebSocket.OPEN)status("Подтверждение сохранено на устройстве · ждёт связи");
  }catch(error){status("Не удалось подписать подтверждение: "+error.message)}
}
async function flushHumanAckOutbox(){
  if(state.ws?.readyState!==WebSocket.OPEN||!state.deviceStore)return;
  try{
    for(const deviceAcknowledgement of await state.deviceStore.pendingHumanAcknowledgements()){
      if(state.ws?.readyState!==WebSocket.OPEN)break;
      state.ws.send(JSON.stringify({type:"message:human-ack",logicalMessageId:deviceAcknowledgement.logicalMessageId,stage:deviceAcknowledgement.stage,deviceAcknowledgement}));
    }
  }catch(error){status("Очередь подтверждений недоступна: "+error.message)}
}
function applyHumanAck(event){
  const current=state.acknowledgements.get(event.logicalMessageId);
  if(event.stage==="understood"||!current)state.acknowledgements.set(event.logicalMessageId,event.stage);
  const el=document.querySelector('[data-logical-message-id="'+CSS.escape(event.logicalMessageId)+'"] .message-receipt');
  if(el)el.textContent=acknowledgementLabel(state.acknowledgements.get(event.logicalMessageId));
}
async function initializeDevice(){
  if(state.deviceStore)return;
  state.deviceStore=new CommunicatorDeviceStore();
  state.deviceIdentity=await state.deviceStore.open();
  const badge=document.getElementById("device-identity");
  if(badge)badge.textContent="Устройство · "+state.deviceIdentity.deviceId.slice(0,16);
  if(!state.outboxRetryTimer)state.outboxRetryTimer=setInterval(()=>{flushOutbox();flushHumanAckOutbox()},5000);
  status("Локальная идентичность устройства сохранена",true);
}
async function flushOutbox(){
  if(state.flushing||state.ws?.readyState!==WebSocket.OPEN||!state.deviceStore)return;
  state.flushing=true;
  try{
    const queued=await state.deviceStore.pending();
    for(const envelope of queued){
      if(state.ws?.readyState!==WebSocket.OPEN)break;
      state.ws.send(JSON.stringify({type:"chat",logicalMessageId:envelope.logicalMessageId,text:envelope.text,kind:envelope.kind,deviceMessage:envelope}));
    }
    if(queued.length)status("В очереди на доставку: "+queued.length);
  }catch(error){status("Очередь устройства недоступна: "+error.message)}
  finally{state.flushing=false}
}
function connect(){
  state.intentional=false;const scheme=location.protocol==="https:"?"wss:":"ws:";
  const ws=new WebSocket(`${scheme}//${location.host}/ws`);state.ws=ws;status("Подключаемся…");
  ws.onopen=()=>ws.send(JSON.stringify({type:"join",room:state.room,name:state.name,needs:{}}));
  ws.onmessage=e=>{let m;try{m=JSON.parse(e.data)}catch{return}
    if(m.type==="welcome"){state.id=m.id;return}
    if(m.type==="joined"){state.id=m.id;state.retry=0;status("Связь установлена",true);$("entry").classList.add("hidden");$("conversation").classList.remove("hidden");$("room-title").textContent="Разговор · "+state.room;$("members").textContent=`Участников сейчас: ${(m.peers||[]).length+1}`;for(const item of m.messageAcks||[])applyHumanAck(item);for(const item of m.history||[])addMessage(item);flushOutbox();flushHumanAckOutbox();return}
    if(m.type==="peer-joined"||m.type==="peer-left"){$("members").textContent=m.type==="peer-joined"?"К разговору присоединился участник":"Участник отключился";return}
    if(m.type==="chat")addMessage(m.msg);
    if(m.type==="message:human-ack-recorded"){applyHumanAck(m);if(m.deviceEventId)state.deviceStore?.markHumanAcknowledgementStored(m.deviceEventId).catch(error=>status("Не удалось закрыть очередь подтверждений: "+error.message));}
    if(m.type==="message:ack-rejected")status("Подтверждение отклонено: "+m.reason);
    if(m.type==="message:relay-stored"){state.deviceStore?.markRelayStored(m.logicalMessageId).then(()=>status("Relay сохранил сообщение · "+m.logicalMessageId,true)).catch(error=>status("Не удалось закрыть запись очереди: "+error.message));}
    if(m.type==="message:rejected")status("Сообщение отклонено: "+m.reason);
    if(m.type==="error")status("Ошибка: "+m.message);
  };
  ws.onclose=()=>{if(state.intentional)return;status("Связь потеряна · повторное подключение");setTimeout(()=>{if(!state.intentional)connect()},Math.min(1000*2**state.retry++,15000))};
  ws.onerror=()=>status("Ошибка сетевого соединения");
}
$("join-form").addEventListener("submit",async e=>{e.preventDefault();state.room=$("room").value.trim().toUpperCase();state.name=$("name").value.trim();if(state.room.length<6||!state.name)return;try{await initializeDevice();params.set("room",state.room);history.replaceState(null,"",location.pathname+"?"+params);connect()}catch(error){status("Нельзя безопасно открыть устройство: "+error.message)}});
$("send-form").addEventListener("submit",async e=>{e.preventDefault();const text=$("body").value.trim();if(!text)return;try{await initializeDevice();const envelope=await state.deviceStore.enqueue(text,"text");state.pending.set(envelope.logicalMessageId,text);$("body").value="";if(state.ws?.readyState===WebSocket.OPEN)state.ws.send(JSON.stringify({type:"chat",logicalMessageId:envelope.logicalMessageId,text:envelope.text,kind:envelope.kind,deviceMessage:envelope}));else status("Сообщение сохранено на устройстве · ждёт связи")}catch(error){status("Сообщение не поставлено в очередь: "+error.message)}});
$("copy-invite").addEventListener("click",async()=>{const url=new URL(location.href);url.searchParams.set("room",state.room);try{await navigator.clipboard.writeText(url.href);$("copy-invite").textContent="Ссылка скопирована"}catch{$("copy-invite").textContent=url.href}});
window.addEventListener("pagehide",()=>{state.intentional=true;state.ws?.close()});
