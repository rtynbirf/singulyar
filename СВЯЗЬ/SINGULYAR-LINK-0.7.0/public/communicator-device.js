const $ = id => document.getElementById(id);
const state = { ws:null, room:"", name:"", id:null, retry:0, seen:new Set(), pending:new Map(), intentional:false };
const params = new URLSearchParams(location.search);
$("room").value = params.get("room") || "";
function status(text,good=false){$("connection").textContent=text;$("connection").dataset.state=good?"connected":"waiting";}
function addMessage(m){
  if(!m || typeof m.id!=="string" || state.seen.has(m.id))return;
  state.seen.add(m.id);
  const el=document.createElement("article");el.className="message"+(m.from===state.id?" mine":"");el.dataset.logicalMessageId=m.id;
  const meta=document.createElement("div");meta.className="meta";meta.textContent=(m.from===state.id?"Вы":m.name||"Участник")+" · "+new Date(m.at||Date.now()).toLocaleString();
  const body=document.createElement("div");body.textContent=m.text||"";
  el.append(meta,body);$("messages").append(el);$("messages").scrollTop=$("messages").scrollHeight;
  state.pending.delete(m.id);
}
function connect(){
  state.intentional=false;const scheme=location.protocol==="https:"?"wss:":"ws:";
  const ws=new WebSocket(`${scheme}//${location.host}/ws`);state.ws=ws;status("Подключаемся…");
  ws.onopen=()=>ws.send(JSON.stringify({type:"join",room:state.room,name:state.name,needs:{}}));
  ws.onmessage=e=>{let m;try{m=JSON.parse(e.data)}catch{return}
    if(m.type==="welcome"){state.id=m.id;return}
    if(m.type==="joined"){state.id=m.id;state.retry=0;status("Связь установлена",true);$("entry").classList.add("hidden");$("conversation").classList.remove("hidden");$("room-title").textContent="Разговор · "+state.room;$("members").textContent=`Участников сейчас: ${(m.peers||[]).length+1}`;for(const item of m.history||[])addMessage(item);return}
    if(m.type==="peer-joined"||m.type==="peer-left"){$("members").textContent=m.type==="peer-joined"?"К разговору присоединился участник":"Участник отключился";return}
    if(m.type==="chat")addMessage(m.msg);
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
