const $ = id => document.getElementById(id);
const state = { ws:null, room:"", name:"", id:null, retry:0, seen:new Set(), pending:new Map(), acknowledgements:new Map(), intentional:false };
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
function sendHumanAck(logicalMessageId,stage){
  if(state.ws?.readyState!==WebSocket.OPEN)return status("Нет связи: подтверждение не отправлено");
  state.ws.send(JSON.stringify({type:"message:human-ack",logicalMessageId,stage}));
}
function applyHumanAck(event){
  const current=state.acknowledgements.get(event.logicalMessageId);
  if(event.stage==="understood"||!current)state.acknowledgements.set(event.logicalMessageId,event.stage);
  const el=document.querySelector('[data-logical-message-id="'+CSS.escape(event.logicalMessageId)+'"] .message-receipt');
  if(el)el.textContent=acknowledgementLabel(state.acknowledgements.get(event.logicalMessageId));
}
function connect(){
  state.intentional=false;const scheme=location.protocol==="https:"?"wss:":"ws:";
  const ws=new WebSocket(`${scheme}//${location.host}/ws`);state.ws=ws;status("Подключаемся…");
  ws.onopen=()=>ws.send(JSON.stringify({type:"join",room:state.room,name:state.name,needs:{}}));
  ws.onmessage=e=>{let m;try{m=JSON.parse(e.data)}catch{return}
    if(m.type==="welcome"){state.id=m.id;return}
    if(m.type==="joined"){state.id=m.id;state.retry=0;status("Связь установлена",true);$("entry").classList.add("hidden");$("conversation").classList.remove("hidden");$("room-title").textContent="Разговор · "+state.room;$("members").textContent=`Участников сейчас: ${(m.peers||[]).length+1}`;for(const item of m.messageAcks||[])applyHumanAck(item);for(const item of m.history||[])addMessage(item);return}
    if(m.type==="peer-joined"||m.type==="peer-left"){$("members").textContent=m.type==="peer-joined"?"К разговору присоединился участник":"Участник отключился";return}
    if(m.type==="chat")addMessage(m.msg);
    if(m.type==="message:human-ack-recorded")applyHumanAck(m);
    if(m.type==="message:ack-rejected")status("Подтверждение отклонено: "+m.reason);
    if(m.type==="message:relay-stored")status("Relay сохранил сообщение · "+m.logicalMessageId,true);
    if(m.type==="message:rejected")status("Сообщение отклонено: "+m.reason);
    if(m.type==="error")status("Ошибка: "+m.message);
  };
  ws.onclose=()=>{if(state.intentional)return;status("Связь потеряна · повторное подключение");setTimeout(()=>{if(!state.intentional)connect()},Math.min(1000*2**state.retry++,15000))};
  ws.onerror=()=>status("Ошибка сетевого соединения");
}
$("join-form").addEventListener("submit",e=>{e.preventDefault();state.room=$("room").value.trim().toUpperCase();state.name=$("name").value.trim();if(state.room.length<6||!state.name)return;params.set("room",state.room);history.replaceState(null,"",location.pathname+"?"+params);connect()});
$("send-form").addEventListener("submit",e=>{e.preventDefault();const text=$("body").value.trim();if(!text||state.ws?.readyState!==WebSocket.OPEN)return;const id=crypto.randomUUID();state.pending.set(id,text);state.ws.send(JSON.stringify({type:"chat",logicalMessageId:id,text,kind:"text"}));$("body").value=""});
$("copy-invite").addEventListener("click",async()=>{const url=new URL(location.href);url.searchParams.set("room",state.room);try{await navigator.clipboard.writeText(url.href);$("copy-invite").textContent="Ссылка скопирована"}catch{$("copy-invite").textContent=url.href}});
window.addEventListener("pagehide",()=>{state.intentional=true;state.ws?.close()});
