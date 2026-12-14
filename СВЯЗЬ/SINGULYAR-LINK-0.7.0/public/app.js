import { startSUCP } from "./sucp-client.js";
import { createHumanMessage, createHumanSwitchboard } from "./human-switchboard.js";
// СИНГУЛЯР · ЕДИНОЕ ОКНО — клиент.
// Идея: отправитель выражает смысл один раз, а канал сам подстраивается под каждого получателя
// (текст / озвучка / субтитры / вибро-сигнал / брайль / морзе). Вход — одна ссылка из любого мессенджера.
// 0.5.4 «АЗБУКИ ВСЕХ»: всё из 0.5.3 (RTT-набор, морзе-ключ, пиктограммы не-читающим,
// письмо на бумагу, прямая связь — public/duet.js) + ЕСТЬ ЧЕЛОВЕК — НЕТ НАЦИЙ:
// морзе — 8 писем мира на выбор, брайль — одна клетка, письмо по языку сообщения.
// Таблицы: public/azbuki.js; тесты: tests/azbuki.test.mjs.
// 0.6.0 «ГОЛОС КАЖДОГО — НА ЯЗЫКЕ КАЖДОГО»: перевод входящих на язык человека —
// НА УСТРОЙСТВЕ (Chrome 138+/Edge 148+ Translator API; модель пары — по кнопке человека,
// дальше офлайн; без облака и слежки). Ядро: public/translate.js; страж: tests/translate.test.mjs.
const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem("sg:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("sg:" + k, JSON.stringify(v)); } catch {} }
};

const S = {
  ws: null, id: null, room: null, title: "", name: "",
  needs: { captions: false, speak: false, large: false },
  haptic: true,
  peers: new Map(), pcs: new Map(),
  local: new MediaStream(), mic: null, cam: null, screen: null,
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
  seen: new Set(), live: new Map(), calls: new Map(), mix: null,
  rec: null, recOn: false, leaving: false, retry: 0, audioCtx: null,
  morse: false, braille: false, rttT: 0,
  morseAlphabet: store.get("morseAlphabet", "*"),
  trans: { on: store.get("transOn", false), lang: store.get("transLang", "") }
};

/* ---------- утилиты ---------- */
const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newRoom = () => [...crypto.getRandomValues(new Uint8Array(10))].map(x => ROOM_ALPHABET[x % 32]).join("");
const joinUrl = () => `${location.origin}/?r=${S.room}${S.title ? "&t=" + encodeURIComponent(S.title) : ""}`;
const wsSend = o => { if (S.ws?.readyState === 1) S.ws.send(JSON.stringify(o)); };

// The room WebSocket is the first live adapter behind the canonical switchboard.
// "queued" means accepted by the local WebSocket send path, not delivered/read.
const humanSwitchboard = createHumanSwitchboard({
  adapters: [{
    channel: "room",
    send: async message => {
      if (S.ws?.readyState !== 1) return { status: "unavailable", reason: "Комнатное соединение не открыто" };
      wsSend({ type: "chat", text: message.body, logicalMessageId: message.id });
      return { status: "queued" };
    }
  }, {
    channel: "sucp",
    send: async (message, recipient) => {
      const client = window.__singulyarSUCP;
      if (!client) return { status: "unavailable", reason: "Защищённый канал ещё не инициализирован" };
      try {
        return await client.sendHumanMessage(message, recipient);
      } catch (error) {
        return { status: "rejected", reason: error.message };
      }
    }
  }]
});

// Channel choice is explicit. Selecting SUCP means SUCP only: never copy the
// same message into the plaintext room as a convenience fallback.
const sucpOnlyRoute = document.createElement("label");
sucpOnlyRoute.style.cssText = "display:flex;align-items:center;gap:8px;margin:6px 0;font-size:.92em";
const sucpOnlyCheckbox = document.createElement("input");
sucpOnlyCheckbox.type = "checkbox";
sucpOnlyCheckbox.id = "sucpOnlyRoute";
sucpOnlyRoute.append(sucpOnlyCheckbox, document.createTextNode("Защищённый SUCP — отправлять только проверенному устройству"));
$("chatForm").before(sucpOnlyRoute);
let toastT;
function toast(t) { const el = $("toast"); el.textContent = t; el.classList.remove("hidden"); clearTimeout(toastT); toastT = setTimeout(() => el.classList.add("hidden"), 3500); }
function show(view) { for (const v of ["start", "join", "room"]) $("view-" + v).classList.toggle("hidden", v !== view); }
function setStatus(t, on = false) { $("status").textContent = t; $("dot").classList.toggle("on", on); }

/* ---------- запуск: какой экран показать ---------- */
const q = new URLSearchParams(location.search);
S.title = (q.get("t") || "").slice(0, 40);
const urlRoom = (q.get("r") || "").toUpperCase();
$("name").value = store.get("name", "");
for (const [id, k] of [["nSpeak", "speak"], ["nCaps", "captions"], ["nLarge", "large"]]) $(id).checked = store.get("needs", {})[k] || false;
$("nHaptic").checked = store.get("haptic", true);
$("nMorse").checked = store.get("morse", false);
$("nBraille").checked = store.get("braille", false);
$("nTrans").checked = store.get("transOn", false);
applyLarge($("nLarge").checked);

fetch("/config").then(r => r.json()).then(c => { S.iceServers = c.iceServers; S.bridges = c.bridges; }).catch(() => {});

if (urlRoom && /^[A-Z0-9_-]{6,32}$/.test(urlRoom)) {
  S.room = urlRoom;
  $("joinTitle").textContent = S.title ? `Пространство «${S.title}»` : "Тебя позвали в разговор";
  show("join");
} else show("start");

$("btnCreate").onclick = () => {
  S.title = $("title").value.trim().slice(0, 40) || "Семья";
  S.room = newRoom();
  history.replaceState(null, "", joinUrl().replace(location.origin, ""));
  $("joinTitle").textContent = `Пространство «${S.title}»`;
  show("join");
};

$("btnJoin").onclick = () => {
  S.name = $("name").value.trim().slice(0, 48);
  if (!S.name) { $("name").focus(); return toast("Напиши, как тебя называть"); }
  S.needs = { speak: $("nSpeak").checked, captions: $("nCaps").checked, large: $("nLarge").checked };
  S.haptic = $("nHaptic").checked;
  S.morse = $("nMorse").checked; S.braille = $("nBraille").checked;
  S.trans = { on: $("nTrans").checked, lang: $("nTransLang").value || S.trans.lang || guessTransLang() };
  store.set("name", S.name); store.set("needs", S.needs); store.set("haptic", S.haptic);
  store.set("morse", S.morse); store.set("braille", S.braille);
  store.set("transOn", S.trans.on); store.set("transLang", S.trans.lang);
  S.leaving = false;
  S.audioCtx ||= new (window.AudioContext || window.webkitAudioContext)(); // жест пользователя: звук разрешён
  S.audioCtx.resume?.();
  syncSettings();
  show("room");
  $("roomTitle").textContent = S.title || "Пространство";
  connect();
  startSUCP({ room: S.room, name: S.name }).catch(e => console.warn("SUCP init", e));
};

/* 0.5.1: любой жест будит звук — труба микса не должна висеть suspended у тех,
   кто вошёл по ссылке без клика (смена ведущего не должна рвать звук мосту). */
for (const ev of ["pointerdown", "keydown"]) document.addEventListener(ev, () => S.audioCtx?.resume?.(), { capture: true, passive: true });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") S.audioCtx?.resume?.(); }); // 0.5.1: вернулся в приложение — труба тёплая

/* ---------- настройки «под человека» ---------- */
function applyLarge(on) { document.documentElement.classList.toggle("large", !!on); }
function syncSettings() {
  $("sSpeak").checked = S.needs.speak; $("sCaps").checked = S.needs.captions;
  $("sLarge").checked = S.needs.large; $("sHaptic").checked = S.haptic;
  $("sMorse").checked = S.morse; $("sBraille").checked = S.braille;
  $("sTrans").checked = S.trans.on; $("sTransLang").value = S.trans.lang;
  transStateUpdate();
  applyLarge(S.needs.large);
}
function pushProfile() {
  store.set("needs", S.needs); store.set("haptic", S.haptic);
  wsSend({ type: "profile", needs: S.needs });
  applyLarge(S.needs.large);
}
$("sSpeak").onchange = e => { S.needs.speak = e.target.checked; pushProfile(); };
$("sCaps").onchange = e => { S.needs.captions = e.target.checked; pushProfile(); };
$("sLarge").onchange = e => { S.needs.large = e.target.checked; pushProfile(); };
$("sHaptic").onchange = e => { S.haptic = e.target.checked; pushProfile(); };
$("sMorse").onchange = e => { S.morse = e.target.checked; store.set("morse", S.morse); };
$("sBraille").onchange = e => { S.braille = e.target.checked; store.set("braille", S.braille); renderBraille(); };
$("sTrans").onchange = e => setTrans(e.target.checked);
$("sTransLang").onchange = e => setTrans(S.trans.on, e.target.value);
$("nTrans").onchange = e => setTrans(e.target.checked);
$("nTransLang").onchange = e => setTrans(S.trans.on, e.target.value);

function speak(text) {
  if (!("speechSynthesis" in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = navigator.language || "ru-RU";
  speechSynthesis.speak(u);
}
const PATTERNS = { wait: [80, 60, 80], ok: [60], love: [60, 40, 60, 40, 200], call: [250, 120, 250, 120, 250], urgent: [500, 150, 500, 150, 500], water: [60, 60, 60], hurt: [400], here: [60, 40, 60], danger: [500, 120, 500, 120, 500, 120, 500] };
const LABELS = { wait: "✋ просит подождать", ok: "👍 понял(а)", love: "❤️ шлёт любовь", call: "🔔 просит позвонить", urgent: "🆘 СРОЧНО, нужен ответ", water: "💧 нужна ВОДА", hurt: "🤕 БОЛИТ, нужна помощь", here: "📍 Я ЗДЕСЬ, всё в порядке", danger: "⚠️ ОПАСНО, уходи/иди сюда" };
function beep(freq = 880, ms = 160) {
  try {
    const c = S.audioCtx; if (!c) return;
    const o = c.createOscillator(), g = c.createGain();
    o.frequency.value = freq; g.gain.value = 0.06; o.connect(g); g.connect(c.destination);
    o.start(); o.stop(c.currentTime + ms / 1000);
  } catch {}
}
function onNudge(m) {
  addSys(`${m.name} ${LABELS[m.kind] || ""}`);
  toast(`${m.name} ${LABELS[m.kind] || ""}`);
  if (S.haptic) { navigator.vibrate?.(PATTERNS[m.kind] || [100]); beep(m.kind === "urgent" ? 1200 : 880, m.kind === "urgent" ? 500 : 160); }
  if (S.needs.speak) speak(`${m.name} ${LABELS[m.kind]?.replace(/^\S+\s/, "") || ""}`);
}
document.querySelectorAll("[data-nudge]").forEach(b => b.onclick = () => { wsSend({ type: "nudge", kind: b.dataset.nudge }); addSys(`Ты ${LABELS[b.dataset.nudge]}`); });

/* ---------- сообщения ---------- */
function addSys(text) {
  const el = document.createElement("div"); el.className = "msg sys"; el.textContent = text;
  $("messages").append(el); $("messages").scrollTop = 1e9;
}
function deliveryStateLabel(state) {
  return ({
    PENDING_SEND: "Ожидает отправки",
    SENT: "Отправлено · Relay подтвердил сохранение",
    RECEIVED: "Принято устройством получателя",
    ACKNOWLEDGED: "Получение подтверждено человеком",
    UNDERSTOOD: "Понимание подтверждено человеком"
  })[state] || "Статус доставки не подтверждён";
}
const DELIVERY_STATE_RANK = Object.freeze({ PENDING_SEND: 0, SENT: 1, RECEIVED: 2, ACKNOWLEDGED: 3, UNDERSTOOD: 4 });
function updateMsgStatus(messageId, state) {
  const item = [...document.querySelectorAll("[data-logical-message-id]")].find(node => node.dataset.logicalMessageId === messageId);
  if (!item || !(state in DELIVERY_STATE_RANK)) return;
  const current = item.dataset.deliveryState;
  if (current && DELIVERY_STATE_RANK[state] < (DELIVERY_STATE_RANK[current] ?? -1)) return;
  let label = item.querySelector("[data-delivery-state]");
  if (!label) {
    label = document.createElement("small");
    label.className = "message-delivery-state";
    label.dataset.deliveryState = "1";
    item.append(label);
  }
  item.dataset.deliveryState = state;
  label.textContent = deliveryStateLabel(state);
}
function updateMsgChannelEvidence(evidence) {
  if (!evidence || typeof evidence.messageId !== "string" || typeof evidence.channel !== "string") return;
  const item = [...document.querySelectorAll("[data-logical-message-id]")].find(node => node.dataset.logicalMessageId === evidence.messageId);
  if (!item) return;
  let list = item.querySelector("[data-channel-evidence-list]");
  if (!list) {
    list = document.createElement("div");
    list.dataset.channelEvidenceList = "1";
    list.className = "message-channel-evidence";
    item.append(list);
  }
  const key = evidence.channel + ":" + String(evidence.recipientId || "");
  let row = [...list.children].find(node => node.dataset.evidenceKey === key);
  if (!row) {
    row = document.createElement("small");
    row.dataset.evidenceKey = key;
    list.append(row);
  }
  const labels = {
    PROVIDER_ACCEPTED: "SMS · провайдер принял запрос (доставка телефону не подтверждена)",
    PROVIDER_REJECTED: "SMS · провайдер отклонил запрос",
    PROVIDER_DELIVERED: "SMS · оператор подтвердил доставку на телефон",
    PROVIDER_UNDELIVERED: "SMS · оператор сообщил, что доставка не состоялась",
    CALL_RINGING: "SIP · вызов идёт, ответа ещё нет",
    CALL_CONNECTED: "SIP · соединение установлено (это не подтверждает понимание)",
    CALL_ENDED: "SIP · звонок завершён",
    CALL_FAILED: "SIP · вызов не состоялся"
  };
  row.textContent = labels[evidence.status] || (evidence.channel.toUpperCase() + " · " + String(evidence.status || "UNKNOWN"));
}
function addMsg(m, { fresh = true } = {}) {
  if (S.seen.has(m.id)) {
    if (m.deliveryState) updateMsgStatus(m.id, m.deliveryState);
    return;
  }
  S.seen.add(m.id);
  const mine = m.mine === true || (m.from && m.from === S.id);
  const el = document.createElement("div"); el.className = "msg" + (mine ? " mine" : "");
  el.dataset.logicalMessageId = m.id;
  const who = document.createElement("div"); who.className = "who";
  who.textContent = `${mine ? "Ты" : m.name} · ${new Date(m.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  if (m.via) { const t = document.createElement("span"); t.className = "tag"; t.textContent = "из " + m.via; who.append(t); }
  if (m.kind === "speech") { const t = document.createElement("span"); t.className = "tag"; t.textContent = "🎙 речь"; who.append(t); }
  const body = document.createElement("div"); body.textContent = m.text;
  el.append(who, body);
  if (m.deliveryState) {
    el.dataset.deliveryState = m.deliveryState;
    const delivery = document.createElement("small");
    delivery.className = "message-delivery-state";
    delivery.dataset.deliveryState = "1";
    delivery.textContent = deliveryStateLabel(m.deliveryState);
    el.append(delivery);
  }
  if (S.braille) { const b = document.createElement("div"); b.className = "braille"; b.textContent = textToBraille(m.text); el.append(b); }
  $("messages").append(el); $("messages").scrollTop = 1e9;
  const trP = mine ? null : translateIncoming(m, el);            // 0.6.0: перевод входящих
  if (fresh && !mine) {
    if (S.needs.speak) {
      if (trP) trP.then(r => speak(`${m.name}. ${r && r.status === "translated" ? r.text : m.text}`));
      else speak(`${m.name}. ${m.text}`);
    }
    if (S.haptic && !S.morse) navigator.vibrate?.([60]);            // тактильный тик: сообщение пришло
    if (S.morse) vibrateMorse(m.text);                              // тактиль-морзе: слепоглухому под палец
  }
}
$("chatForm").onsubmit = async e => {
  e.preventDefault();
  const body = $("msg").value.trim(); if (!body) return;
  const message = createHumanMessage({
    id: crypto.randomUUID(),
    conversationId: "room-" + S.room,
    sender: { id: S.id || "local-device", displayName: S.name || "Вы" },
    body
  });
  try {
    const route = sucpOnlyCheckbox.checked ? "sucp" : "room";
    const result = await humanSwitchboard.deliver(message, { id: "room-participants" }, [route]);
    const delivery = result.results[0];
    if (delivery?.status !== "queued" && delivery?.status !== "accepted") {
      toast(route === "sucp"
        ? "Защищённый SUCP не отправил сообщение: " + (delivery?.reason || "нет проверенного устройства и активной сессии")
        : "Комнатный канал недоступен: сообщение не отправлено");
      return;
    }
    $("msg").value = "";
    wsSend({ type: "caption", text: "", final: true }); // RTT: строка набора гаснет — мысль ушла сообщением
    if (route === "sucp") toast("SUCP: конверт принят транспортом; получение и понимание ещё не подтверждены");
  } catch (error) {
    toast("Не удалось отправить: " + error.message);
  }
};

/* RTT (Real-Time Text, практика RFC 4103 / EAA для глухих): текст едет по буквам,
   пока пишешь — без кнопки «отправить». Удачно вписано в канал субтитров. */
$("msg").addEventListener("input", () => {
  const v = $("msg").value;
  if (!v) return wsSend({ type: "caption", text: "", final: true });
  const now = Date.now();
  if (now - S.rttT < 250) return;
  S.rttT = now;
  wsSend({ type: "caption", text: "✍ " + v.slice(0, 120), final: false });
});

function renderLive() {
  $("live").textContent = [...S.live.values()].map(x => `${x.name}: ${x.text}`).join("  ·  ");
}

/* ---------- участники ---------- */
function renderPeers() {
  const box = $("peers"); box.replaceChildren();
  const all = [{ id: S.id, name: S.name + " (ты)", needs: S.needs }, ...S.peers.values()];
  for (const p of all) {
    const d = document.createElement("div"); d.className = "peer";
    const n = document.createElement("div"); n.textContent = p.name; d.append(n);
    const chips = document.createElement("div"); chips.className = "chips";
    for (const [on, t] of [[p.needs?.captions, "📝 субтитры"], [p.needs?.speak, "🔊 озвучка"], [p.needs?.large, "🔎 крупно"]]) {
      if (on) { const c = document.createElement("span"); c.className = "chip"; c.textContent = t; chips.append(c); }
    }
    if (chips.children.length) d.append(chips);
    box.append(d);
  }
  if (S.bridgesActive?.length) { $("bridgeNote").textContent = "Мосты: " + S.bridgesActive.join(", "); $("bridgeNote").classList.remove("hidden"); }
  maybeAutoCaptions();
}

/* ---------- сигналинг ---------- */
function connect() {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`);
  S.ws = ws;
  setStatus("соединяюсь…");
  ws.onopen = () => ws.send(JSON.stringify({ type: "join", room: S.room, name: S.name, needs: S.needs }));
  ws.onmessage = ev => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    switch (m.type) {
      case "welcome": S.id = m.id; break;
      case "joined":
        S.id = m.id; S.retry = 0; S.bridgesActive = m.bridges;
        $("btnPhone").classList.toggle("hidden", !(m.bridges || []).includes("sip-phone"));
        setStatus(`в пространстве · ${m.peers.length + 1} чел.`, true);
        S.peers.clear();
        for (const h of m.history) addMsg(h, { fresh: false });
        for (const evidence of (m.evidence || [])) updateMsgChannelEvidence(evidence);
        for (const p of m.peers) { S.peers.set(p.id, p); createPeer(p.id); }
        for (const c of m.calls || []) joinBridge(c);
        renderPeers();
        break;
      case "peer-joined": S.peers.set(m.peer.id, m.peer); createPeer(m.peer.id); addSys(`${m.peer.name} в пространстве`); renderPeers(); updateCount(); break;
      case "peer-updated": S.peers.set(m.peer.id, m.peer); renderPeers(); break;
      case "peer-left": addSys(`${m.name} вышел(а)`); S.peers.delete(m.id); S.live.delete(m.id); renderLive(); closePeer(m.id); renderPeers(); updateCount(); break;
      case "signal":
        (m.from.startsWith("bridge:") ? bridgeSignal(m.from, m.payload || {}) : handleSignal(m.from, m.payload || {})).catch(e => console.warn("signal", e)); break;
      case "call-bridge": joinBridge(m); break;
      case "call-bridge-mixer": { const c = S.calls.get(m.id); if (c) { c.mixer = m.mixer; applyMixerRole(c); } break; }
      case "call-bridge-end": leaveBridge(m.id); break;
      case "chat": addMsg(m.msg); break;
      case "channel-evidence": updateMsgChannelEvidence(m.evidence); break;
      case "caption":
        if (m.final || !m.text) S.live.delete(m.from); else S.live.set(m.from, { name: m.name, text: m.text });
        renderLive(); break;
      case "nudge": onNudge(m); break;
      case "error": toast(m.message); break;
    }
  };
  ws.onclose = () => {
    for (const id of [...S.calls.keys()]) leaveBridge(id);
    for (const id of [...S.pcs.keys()]) closePeer(id);
    S.peers.clear(); renderPeers();
    if (S.leaving) return setStatus("не в комнате");
    setStatus("связь потеряна, переподключаюсь…");
    setTimeout(() => { if (!S.leaving) connect(); }, Math.min(1000 * 2 ** S.retry++, 15000));
  };
}
const updateCount = () => setStatus(`в пространстве · ${S.peers.size + 1} чел.`, true);

/* ---------- WebRTC (Perfect Negotiation, mesh) ---------- */
/* Firefox бросает NS_ERROR_UNEXPECTED (пустое сообщение) на iceServers, которые ему не нравятся
   (например, stun:127.0.0.1:1), Chromium молча терпит. Рана: чужая конфигурация убивала всю комнату.
   Фикс: если с серверами не вышло — живём без них, но не падаем. */
function newPC() {
  try { return new RTCPeerConnection({ iceServers: S.iceServers }); }
  catch { return new RTCPeerConnection(); }
}
function createPeer(id) {
  if (S.pcs.has(id)) return S.pcs.get(id);
  const pc = newPC();
  const peer = { pc, polite: S.id > id, making: false, ignore: false, settingAnswer: false, senders: {}, pendingCandidates: [], restartTimer: null, restartAttempts: 0 };
  S.pcs.set(id, peer);
  for (const t of S.local.getTracks()) peer.senders[t.kind] = pc.addTrack(t, S.local);

  pc.ontrack = e => {
    const stream = e.streams[0] || new MediaStream([e.track]);
    let tile = document.querySelector(`[data-peer="${id}"]`);
    if (!tile) {
      tile = document.createElement("div"); tile.className = "tile"; tile.dataset.peer = id;
      const v = document.createElement("video"); v.autoplay = true; v.playsInline = true;
      const l = document.createElement("span"); l.textContent = S.peers.get(id)?.name || "";
      tile.append(v, l); $("tiles").append(tile);
    }
    const v = tile.querySelector("video"); v.srcObject = stream; v.play().catch(() => {});
    peer.stream = stream; refreshMix();
  };
  pc.onnegotiationneeded = async () => {
    try { peer.making = true; await pc.setLocalDescription(); wsSend({ type: "signal", to: id, payload: { description: pc.localDescription } }); }
    catch (e) { console.warn("negotiation", e); } finally { peer.making = false; }
  };
  pc.onicecandidate = e => { if (e.candidate) wsSend({ type: "signal", to: id, payload: { candidate: e.candidate } }); };
  // ICE restart must be negotiated and signalled; restartIce() alone only marks
  // the next offer as an ICE restart and does not send that offer to the peer.
  const scheduleIceRestart = (delay = 0) => {
    if (peer.restartTimer || pc.signalingState === "closed") return;
    peer.restartTimer = setTimeout(async () => {
      peer.restartTimer = null;
      if (pc.signalingState === "closed" || peer.making) return;
      if (pc.signalingState !== "stable") return scheduleIceRestart(1200);
      try {
        peer.making = true;
        pc.restartIce();
        const offer = await pc.createOffer({ iceRestart: true });
        await pc.setLocalDescription(offer);
        wsSend({ type: "signal", to: id, payload: { description: pc.localDescription } });
        peer.restartAttempts++;
      } catch (e) {
        console.warn("ICE restart", e);
        scheduleIceRestart(Math.min(1000 * 2 ** peer.restartAttempts, 15000));
      } finally { peer.making = false; }
    }, delay);
  };
  pc.oniceconnectionstatechange = () => {
    if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") {
      peer.restartAttempts = 0;
      if (peer.restartTimer) { clearTimeout(peer.restartTimer); peer.restartTimer = null; }
    } else if (pc.iceConnectionState === "disconnected") {
      // Wi-Fi handoffs are often transient; give ICE a short grace period.
      scheduleIceRestart(4000);
    } else if (pc.iceConnectionState === "failed") scheduleIceRestart();
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "failed") scheduleIceRestart();
  };
  return peer;
}
async function handleSignal(from, payload) {
  const peer = createPeer(from), pc = peer.pc;
  if (payload.description) {
    const d = payload.description;
    const ready = !peer.making && (pc.signalingState === "stable" || peer.settingAnswer);
    const collision = d.type === "offer" && !ready;
    peer.ignore = !peer.polite && collision;
    if (peer.ignore) return;
    peer.settingAnswer = d.type === "answer";
    await pc.setRemoteDescription(d);
    peer.settingAnswer = false;
    for (const candidate of peer.pendingCandidates.splice(0)) {
      try { await pc.addIceCandidate(candidate); } catch (e) { console.warn("queued ICE", e); }
    }
    if (d.type === "offer") { await pc.setLocalDescription(); wsSend({ type: "signal", to: from, payload: { description: pc.localDescription } }); }
  } else if (payload.candidate) {
    if (!pc.remoteDescription) { peer.pendingCandidates.push(payload.candidate); return; }
    try { await pc.addIceCandidate(payload.candidate); } catch (e) { if (!peer.ignore) console.warn("ice", e); }
  }
}
function closePeer(id) {
  const p = S.pcs.get(id); if (p) { if (p.restartTimer) clearTimeout(p.restartTimer); try { p.pc.close(); } catch {} S.pcs.delete(id); }
  document.querySelector(`[data-peer="${id}"]`)?.remove();
  refreshMix();
}

/* ---------- звонки из других миров (мост) ----------
   Мост — особый «участник» (bridge:…): его звук приходит всем. Звук комнаты мосту отдаёт
   смешанный поток; 0.5.1: свой микс-трек держит КАЖДЫЙ браузер всегда (труба не рвётся
   при смене ведущего), а кого слушать — решает сервер (выбор ведущего на его стороне). */
function joinBridge(c) {
  const ex = S.calls.get(c.id);
  if (ex) { ex.mixer = c.mixer; return applyMixerRole(ex); }
  const pc = newPC();
  const call = { id: c.id, name: c.name, pc, mixer: c.mixer, pending: [], remoteSet: false };
  call.tr = pc.addTransceiver("audio", { direction: "sendrecv" });
  ensureMix();                                                  // 0.5.1: микс есть у каждого
  call.tr.sender.replaceTrack(S.mix.dest.stream.getAudioTracks()[0]).catch(() => {});
  S.calls.set(c.id, call);
  pc.ontrack = e => {
    if (document.querySelector(`[data-peer="${CSS.escape(c.id)}"]`)) return;
    const tile = document.createElement("div"); tile.className = "tile"; tile.dataset.peer = c.id;
    const a = document.createElement("audio"); a.autoplay = true; a.srcObject = e.streams[0] || new MediaStream([e.track]); a.play().catch(() => {});
    const big = document.createElement("div"); big.textContent = "📞"; big.style.fontSize = "2rem";
    const l = document.createElement("span"); l.textContent = c.name;
    tile.append(a, big, l); $("tiles").append(tile);
  };
  pc.onicecandidate = e => { if (e.candidate) wsSend({ type: "signal", to: c.id, payload: { candidate: e.candidate } }); };
  pc.onnegotiationneeded = async () => {
    try { await pc.setLocalDescription(); wsSend({ type: "signal", to: c.id, payload: { description: pc.localDescription } }); } catch (e) { console.warn("bridge offer", e); }
  };
  pc.oniceconnectionstatechange = () => { if (pc.iceConnectionState === "failed") pc.restartIce(); };
  addSys(`📞 ${c.name} в разговоре`);
  applyMixerRole(call);
}
async function bridgeSignal(id, payload) {
  const call = S.calls.get(id); if (!call) return;
  if (payload.description) {
    await call.pc.setRemoteDescription(payload.description); call.remoteSet = true;
    for (const c of call.pending.splice(0)) await call.pc.addIceCandidate(c).catch(() => {});
  } else if (payload.candidate) {
    if (call.remoteSet) await call.pc.addIceCandidate(payload.candidate).catch(() => {}); else call.pending.push(payload.candidate);
  }
}
function leaveBridge(id) {
  const call = S.calls.get(id); if (!call) return;
  try { call.pc.close(); } catch {}
  S.calls.delete(id);
  document.querySelector(`[data-peer="${CSS.escape(id)}"]`)?.remove();
  addSys(`📞 ${call.name} — звонок завершён`);
  refreshMix();
}
function ensureMix() {
  if (!S.mix) {
    S.mix = { dest: S.audioCtx.createMediaStreamDestination(), nodes: new Map() };
    S.audioCtx.resume?.();
  }
  return S.mix;
}
function applyMixerRole(call) {
  ensureMix();
  if (call.mixer === S.id) S.audioCtx.resume?.();               // 0.5.1: стал ведущим — труба должна течь
  refreshMix();
  const mixTrack = S.mix.dest.stream.getAudioTracks()[0];
  if (call.tr.sender.track !== mixTrack) call.tr.sender.replaceTrack(mixTrack).catch(() => {});
  if (call.mixer === S.id) toast("Ты ведущий звонка: сервер берёт твой смешанный звук для " + call.name);
}
function refreshMix() {
  if (!S.mix) return;
  const want = new Map();
  if (S.mic) want.set("mic", new MediaStream([S.mic]));
  for (const [id, p] of S.pcs) if (p.stream?.getAudioTracks().length) want.set(id, p.stream);
  for (const [k, n] of S.mix.nodes) if (!want.has(k) || n.stream !== want.get(k)) { try { n.node.disconnect(); } catch {} S.mix.nodes.delete(k); }
  for (const [k, st] of want) if (!S.mix.nodes.has(k)) {
    try { const node = S.audioCtx.createMediaStreamSource(st); node.connect(S.mix.dest); S.mix.nodes.set(k, { node, stream: st }); } catch {}
  }
}

/* ---------- микрофон / камера ---------- */
function selfTile() {
  let t = document.querySelector('[data-peer="self"]');
  const preview = S.screen || S.cam;
  if (!preview) { t?.remove(); return; }
  if (!t) {
    t = document.createElement("div"); t.className = "tile self"; t.dataset.peer = "self";
    const v = document.createElement("video"); v.autoplay = true; v.muted = true; v.playsInline = true;
    const l = document.createElement("span"); l.textContent = "Ты"; t.append(v, l); $("tiles").prepend(t);
  }
  t.querySelector("video").srcObject = new MediaStream([preview]);
}
async function toggleTrack(kind) {
  if (kind === "video" && S.screen) return toast("Останови демонстрацию экрана перед переключением камеры");
  const key = kind === "audio" ? "mic" : "cam", btn = $(kind === "audio" ? "btnMic" : "btnCam");
  if (S[key]) {
    const t = S[key]; S[key] = null; t.stop(); S.local.removeTrack(t);
    for (const p of S.pcs.values()) { const s = p.senders[kind]; if (s) { try { p.pc.removeTrack(s); } catch {} delete p.senders[kind]; } }
    btn.setAttribute("aria-pressed", "false");
    if (kind === "audio") { refreshMix(); if (S.recOn) stopCaptions(); }
  } else {
    if (!navigator.mediaDevices?.getUserMedia) return toast("Для микрофона и камеры нужен HTTPS-адрес (см. start-public)");
    try {
      const st = await navigator.mediaDevices.getUserMedia(kind === "audio" ? { audio: { echoCancellation: true, noiseSuppression: true } } : { video: { facingMode: "user", width: { ideal: 640 } } });
      const t = st.getTracks()[0]; S[key] = t; S.local.addTrack(t);
      for (const p of S.pcs.values()) p.senders[kind] = p.pc.addTrack(t, S.local);
      btn.setAttribute("aria-pressed", "true");
      if (kind === "audio") { S.audioCtx?.resume?.(); maybeAutoCaptions(); refreshMix(); } // 0.5.1: жест есть — будим звук
    } catch (e) { return toast("Нет доступа: " + (e.name === "NotAllowedError" ? "разреши в браузере" : e.message)); }
  }
  selfTile();
}
$("btnMic").onclick = () => toggleTrack("audio");
$("btnCam").onclick = () => toggleTrack("video");

// Демонстрация экрана — отдельный источник RTP-видео. Если камера уже передаётся,
// используем тот же RTCRtpSender (без второго видеотрека); иначе создаём sender.
async function stopScreenShare() {
  const track = S.screen;
  if (!track) return;
  S.screen = null;
  track.onended = null;
  track.stop();
  for (const p of S.pcs.values()) {
    const sender = p.senders.video;
    if (!sender) continue;
    try {
      if (S.cam?.readyState === "live") await sender.replaceTrack(S.cam);
      else {
        p.pc.removeTrack(sender);
        delete p.senders.video;
      }
    } catch (e) { console.warn("screen restore", e); }
  }
  $("btnScreen").setAttribute("aria-pressed", "false");
  $("btnScreen").textContent = "🖥 Демонстрация экрана";
  selfTile();
}
async function toggleScreenShare() {
  if (S.screen) return stopScreenShare();
  if (!navigator.mediaDevices?.getDisplayMedia) return toast("Демонстрация экрана не поддерживается этим браузером");
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 15, max: 30 }, displaySurface: "monitor" },
      audio: false
    });
    const track = stream.getVideoTracks()[0];
    if (!track) { stream.getTracks().forEach(t => t.stop()); return toast("Источник экрана не получен"); }
    S.screen = track;
    for (const p of S.pcs.values()) {
      let sender = p.senders.video;
      if (sender) await sender.replaceTrack(track);
      else p.senders.video = p.pc.addTrack(track, stream);
    }
    track.onended = () => { if (S.screen === track) stopScreenShare(); };
    $("btnScreen").setAttribute("aria-pressed", "true");
    $("btnScreen").textContent = "■ Остановить демонстрацию";
    selfTile();
  } catch (e) {
    if (e.name !== "NotAllowedError") toast("Не удалось начать демонстрацию: " + e.message);
  }
}
$("btnScreen").onclick = toggleScreenShare;

/* ---------- речь → текст (субтитры и мост в мессенджеры) ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
function startCaptions() {
  if (!SR) return toast("Этот браузер не распознаёт речь (нужен Chrome, Edge или Safari)");
  if (S.recOn) return;
  const r = new SR(); r.lang = navigator.language || "ru-RU"; r.continuous = true; r.interimResults = true;
  let last = 0;
  r.onresult = e => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i], text = res[0].transcript.trim(); if (!text) continue;
      if (res.isFinal) { wsSend({ type: "chat", text, kind: "speech" }); wsSend({ type: "caption", text: "", final: true }); }
      else if (Date.now() - last > 500) { last = Date.now(); wsSend({ type: "caption", text, final: false }); }
    }
  };
  r.onend = () => { if (S.recOn) try { r.start(); } catch {} };
  r.onerror = e => { if (["not-allowed", "service-not-allowed"].includes(e.error)) { stopCaptions(); toast("Распознавание речи запрещено"); } };
  try { r.start(); S.rec = r; S.recOn = true; $("btnCaps").setAttribute("aria-pressed", "true"); } catch (e) { toast(e.message); }
}
function stopCaptions() {
  S.recOn = false; try { S.rec?.stop(); } catch {} S.rec = null;
  $("btnCaps").setAttribute("aria-pressed", "false"); wsSend({ type: "caption", text: "", final: true });
}
$("btnCaps").onclick = () => S.recOn ? stopCaptions() : startCaptions();
// Эмерджентность: если кому-то в комнате нужны субтитры — моя речь автоматически превращается в текст.
function maybeAutoCaptions() {
  if (S.mic && !S.recOn && SR && [...S.peers.values()].some(p => p.needs?.captions)) {
    startCaptions(); if (S.recOn) toast("Кому-то нужны субтитры — твоя речь пишется текстом");
  }
}

/* ---------- звонок на обычный телефон (мост sip-phone, 0.5.5) ---------- */
$("btnPhone").onclick = () => {
  const number = prompt("Номер обычного телефона — например +79001234567. Телефон станет участником разговора:");
  if (!number) return;
  wsSend({ type: "call-out", number: number.trim() });
};

/* ---------- приглашения ---------- */
function openInvite() {
  const url = joinUrl();
  const text = `Присоединяйся к разговору${S.title ? " «" + S.title + "»" : ""}. Нажми ссылку — ничего устанавливать не нужно:
${url}`;
  const e = encodeURIComponent;
  $("inviteUrl").value = url;
  try { const qr = qrcode(0, "M"); qr.addData(url); qr.make(); $("qr").innerHTML = qr.createSvgTag({ scalable: true, margin: 0, cellSize: 4 }); } catch { $("qr").textContent = ""; }
  const items = [
    ["WhatsApp", `https://wa.me/?text=${e(text)}`],
    ["Viber", `viber://forward?text=${e(text)}`],
    ["Telegram", `https://t.me/share/url?url=${e(url)}&text=${e("Присоединяйся к разговору")}`],
    ["Teams", `https://teams.microsoft.com/share?href=${e(url)}&msgText=${e("Присоединяйся к разговору")}`],
    ["СМС", `sms:?&body=${e(text)}`],
    ["Почта", `mailto:?subject=${e("Приглашение в разговор")}&body=${e(text)}`]
  ];
  const box = $("inviteBtns"); box.replaceChildren();
  if (navigator.share) {
    const b = document.createElement("button"); b.className = "wide primary"; b.textContent = "Отправить через меню телефона…";
    b.onclick = () => navigator.share({ title: "СИНГУЛЯР", text, url }).catch(() => {}); box.append(b);
  }
  for (const [n, href] of items) { const a = document.createElement("a"); a.textContent = n; a.href = href; a.target = "_blank"; a.rel = "noopener"; box.append(a); }
  const copy = (label, val) => {
    const b = document.createElement("button"); b.textContent = label;
    b.onclick = async () => { try { await navigator.clipboard.writeText(val); toast("Скопировано"); } catch { $("inviteUrl").select(); toast("Выдели и скопируй вручную"); } };
    box.append(b);
  };
  copy("Скопировать ссылку", url); copy("Signal: скопировать текст", text);
  $("inviteDlg").classList.remove("hidden");
}
$("btnInvite").onclick = openInvite;
$("inviteClose").onclick = () => $("inviteDlg").classList.add("hidden");
$("inviteDlg").onclick = e => { if (e.target === $("inviteDlg")) $("inviteDlg").classList.add("hidden"); };
addEventListener("keydown", e => { if (e.key === "Escape") $("inviteDlg").classList.add("hidden"); });

/* ---------- выход ---------- */
$("btnLeave").onclick = () => {
  S.leaving = true; stopCaptions();
  for (const k of ["mic", "cam"]) { S[k]?.stop(); S[k] = null; }
  for (const t of S.local.getTracks()) S.local.removeTrack(t);
  for (const id of [...S.calls.keys()]) leaveBridge(id);
  S.mix = null;
  for (const id of [...S.pcs.keys()]) closePeer(id);
  document.querySelector('[data-peer="self"]')?.remove();
  $("btnMic").setAttribute("aria-pressed", "false"); $("btnCam").setAttribute("aria-pressed", "false");
  S.ws?.close(); $("messages").replaceChildren(); S.seen.clear();
  TR.destroy();                                            // освободить модели на устройстве
  show("join");
};

/* ---------- морзе и брайль (0.5.4 «АЗБУКИ ВСЕХ») ----------
   ЕСТЬ ЧЕЛОВЕК — НЕТ НАЦИЙ: механизм один, письмо — человека.
   Морзе: 8 писем мира (латиница ITU, кириллица, греческая, иврит, арабская,
   персидская, хангыль 1888, Wabun) — азбуку выбирает человек, «Авто» по умолчанию.
   Брайль: одна 6-точечная клетка на всех; письмо — по языку сообщения
   (латиница, кириллица, греческий, иврит, арабский; цифры — числовой знак ⠼).
   Таблицы сверены по источникам и лежат в public/azbuki.js (тесты: tests/azbuki.test.mjs).
   Знака нет в сверенной таблице — знак не переводится: дом не выдумывает. */
import { morseAlphabets, morseOf, morseDecode, textToBraille } from "/azbuki.js";
import { createTranslatorCore, LANGS, langName } from "/translate.js";

/* Вибро-морзе: W3C Vibration API — максимум 10 звеньев в рисунке (круг 3, честная граница),
   поэтому вибрирует первое слово целиком, дальше — тактильный тик «есть продолжение».
   Точка 120 мс, тире 360 мс, внутри буквы пауза 80, между словами 400. */
function vibrateMorse(text) {
  const word = (morseOf(text).split(" /")[0] || "").trim();
  if (!word) { navigator.vibrate?.([60]); return; }
  const pat = [];
  for (const sym of word) {
    if (sym === ".") { pat.push(120, 80); }
    else if (sym === "-") { pat.push(360, 80); }
    else if (sym === " ") { pat.length && pat.pop(); pat.push(400); }
  }
  if (pat.length && pat.length % 2 === 0) pat.pop(); else if (pat.length % 2) pat.pop();
  if (pat.length > 10) pat.length = 10;
  if (pat.length) pat.push(600);
  navigator.vibrate?.(pat.length ? pat : [60]);
}
function renderBraille() {                      // перерисовать брайль у уже лежащих сообщений
  document.querySelectorAll(".braille").forEach(e => e.remove());
  if (!S.braille) return;
  document.querySelectorAll(".msg").forEach(el => {
    const body = [...el.children].find(c => c.tagName === "DIV" && !c.className);
    if (!body) return;
    const src = el.dataset.trans || body.textContent;   // брайль — того, что читает человек
    const b = document.createElement("div"); b.className = "braille"; b.textContent = textToBraille(src);
    el.append(b);
  });
}
/* Морзе-ключ (практика Gboard/Hello Morse: одна-две кнопки = полная клавиатура
   для людей с ограниченной подвижностью). Азбука — на выбор человека. */
let mBuf = "";
function mBufShow() {
  const ch = morseDecode(mBuf, S.morseAlphabet);
  $("morseBuf").textContent = mBuf ? [...mBuf].map(c => c === "." ? "·" : "−").join("") + (ch ? " = " + ch.toUpperCase() : "") : "—";
}
function mChar(sym) { if (mBuf.length < 7) { mBuf += sym; mBufShow(); } }
function mLetter() {
  if (!mBuf) return;
  const ch = morseDecode(mBuf, S.morseAlphabet);
  const inp = $("msg");
  inp.value += ch || "";
  if (ch) { inp.dispatchEvent(new Event("input", { bubbles: true })); beep(660, 60); } else beep(220, 120);
  mBuf = ""; mBufShow();
}
function mWord() { mLetter(); $("msg").value += " "; $("msg").dispatchEvent(new Event("input", { bubbles: true })); }
/* Селектор азбуки: «Авто» + все письма мира — один список, никто не привязан к стране */
{
  const sel = $("morseAlphabet");
  sel.innerHTML = `<option value="*">Авто · все азбуки</option>` +
    Object.entries(morseAlphabets).map(([k, a]) => `<option value="${k}">${a.имя}</option>`).join("");
  sel.value = S.morseAlphabet;
  sel.onchange = () => { S.morseAlphabet = sel.value; store.set("morseAlphabet", S.morseAlphabet); mBufShow(); };
}
$("btnMorse").onclick = () => { $("morsePad").classList.toggle("hidden"); mBufShow(); };
$("mDot").onclick = () => mChar(".");
$("mDash").onclick = () => mChar("-");
$("mLet").onclick = mLetter;
$("mWord").onclick = mWord;
$("mBack").onclick = () => { mBuf = ""; $("msg").value = $("msg").value.slice(0, -1); mBufShow(); };

/* ---------- перевод живого разговора (0.6.0 «ГОЛОС КАЖДОГО — НА ЯЗЫКЕ КАЖДОГО») ----------
   МИР (круг 8 ВЭБ-СЕТИ): Chrome 138+/Edge 148+ переводят НА УСТРОЙСТВЕ (Translator API):
   модель пары скачивается ОДИН РАЗ по кнопке человека (активация — требование API),
   дальше офлайн, текст не покидает устройство. Firefox/WebKit API не дали — дом честно
   показывает отказ. ВПЕРВЫЕ: перевод — свойство адресата в разговоре семьи (каждый читает
   и слышит на своём), а не облачная опция конференции с аккаунтом; переведённая строка
   идёт в тот же контур доступности: озвучка говорит перевод, брайль — по письму перевода.
   Ядро: public/translate.js (последовательная очередь — мировая практика API;
   кэш на устройстве; честные отказы без выдуманных переводов). */
const TR = createTranslatorCore({ Translator: window.Translator || null, LanguageDetector: window.LanguageDetector || null });
function guessTransLang() {
  const codes = new Set(LANGS.map(l => l.code));
  for (const l of (navigator.languages || [navigator.language || "ru"])) {
    if (codes.has(l)) return l;
    const b = (l || "").slice(0, 2).toLowerCase();
    if (codes.has(b)) return b;
  }
  return "ru";
}
if (!S.trans.lang) S.trans.lang = guessTransLang();
let noApiTold = false;
function noteOnce(text) { if (noApiTold) return; noApiTold = true; toast(text); transStateUpdate(); }
function setTrans(on, lang) {
  S.trans.on = !!on;
  if (lang) S.trans.lang = lang;
  store.set("transOn", S.trans.on); store.set("transLang", S.trans.lang);
  $("sTrans").checked = S.trans.on; $("nTrans").checked = S.trans.on;
  $("sTransLang").value = S.trans.lang; $("nTransLang").value = S.trans.lang;
  transStateUpdate();
}
function transStateUpdate() {
  const el = $("transState"); if (!el) return;
  if (!TR.hasApi()) {
    el.textContent = "Перевод на устройстве этот браузер не умеет (нужен Chrome 138+ или Edge 148+ на компьютере). Оригинал, озвучка и брайль работают как раньше.";
    el.classList.remove("hidden"); return;
  }
  if (!S.trans.on) { el.classList.add("hidden"); return; }
  el.textContent = "Перевод идёт на твоём устройстве: модель пары скачается один раз по кнопке — потом работает офлайн, текст никуда не уходит.";
  el.classList.remove("hidden");
}
function applyTranslation(el, slot, r, tgt) {
  if (r.status !== "translated") return;
  el.dataset.trans = r.text;
  const tg = document.createElement("span"); tg.className = "tag";
  tg.textContent = `перевод · ${langName(r.src)} → ${langName(tgt)}`;
  const tx = document.createElement("span"); tx.textContent = " " + r.text;
  slot.replaceChildren(tg, tx);
  if (S.braille) { const b = el.querySelector(".braille"); if (b) b.textContent = textToBraille(r.text); }
}
function translateIncoming(m, el) {
  if (!S.trans.on) return null;
  const tgt = S.trans.lang || guessTransLang();
  const slot = document.createElement("div"); slot.className = "trans"; el.append(slot);
  return TR.translate(m.text, { tgt }).then(r => {
    if (r.status === "translated") applyTranslation(el, slot, r, tgt);
    else if (r.status === "downloadable" || r.status === "downloading" || r.status === "need-action") {
      // модель пары ставится ТОЛЬКО по кнопке человека — активация пользователя, как требует API
      const b = document.createElement("button"); b.className = "ghost transbtn";
      b.textContent = `Перевести (${langName(r.src)} → ${langName(tgt)}) — установить модель на устройство`;
      b.onclick = () => {
        b.disabled = true; b.textContent = "Скачиваю модель…";
        TR.translateWithInstall(m.text, r.src, tgt, p => { b.textContent = `Скачиваю модель… ${Math.round(p * 100)}%`; })
          .then(r2 => {
            if (r2.status === "translated") applyTranslation(el, slot, r2, tgt);
            else if (r2.status === "need-action") { b.disabled = false; b.textContent = "Нажми ещё раз — браузер требует подтверждение"; }
            else slot.textContent = "перевести не вышло: " + (r2.message || "ошибка движка");
          });
      };
      slot.replaceChildren(b);
    }
    else if (r.status === "unavailable") slot.textContent = `перевода ${langName(r.src)} → ${langName(tgt)} в этом браузере нет — показываю как есть`;
    else if (r.status === "no-api") { slot.remove(); noteOnce("Перевод на устройстве этот браузер не умеет (нужен Chrome 138+ или Edge 148+). Оригинал, озвучка и брайль работают."); }
    else slot.remove();                                     // same / no-source / error — оригинал уже показан
    return r;
  }).catch(() => { slot.remove(); return null; });
}
/* Селекты «мой язык» — один список из 39 кодов Chrome: никто не привязан к стране */
{
  const opts = LANGS.map(l => `<option value="${l.code}">${l.name}</option>`).join("");
  for (const id of ["nTransLang", "sTransLang"]) { $(id).innerHTML = opts; $(id).value = S.trans.lang; }
}

/* ---------- письмо на бумагу (Easy Read: одна мысль — одна строка) ---------- */
const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function openLetter() {
  const w = window.open("", "_blank");
  if (!w) return toast("Браузер закрыл окно: разреши всплывающие окна");
  const rows = [...$("messages").querySelectorAll(".msg")]
    .filter(el => !el.classList.contains("sys"))
    .map(el => "<p>" + escHtml(el.textContent) + "</p>").join("\n");
  w.document.write(`<!doctype html><html lang="ru"><meta charset="utf-8"><title>Письмо — ${escHtml(S.title || "пространство")}</title>
  <style>body{font:16pt/1.7 Georgia,serif;margin:3cm}h1{font-size:20pt}p{margin:0 0 .6em}.who{color:#555}
  @page{margin:2cm}</style>
  <h1>Письмо из пространства «${escHtml(S.title || "")}»</h1>
  <p>Дата: ${new Date().toLocaleDateString("ru")}. Одна строка — одна мысль. Ниже — весь разговор.</p>
  <hr>${rows}
  <hr><p>Это письмо можно распечатать и передать человеку, у которого нет связи. Ответ — тем же путём.</p>
  <script>setTimeout(()=>window.print(),400)<\/script>`);
  w.document.close();
}
$("btnLetter").onclick = openLetter;

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) navigator.serviceWorker.register(new URL("sw.js", document.baseURI).href).catch(() => {});
window.__sg = S; // отладочный доступ для тестов
window.__sgUI = { addMsg, addSys, toast, updateMsgStatus, updateMsgChannelEvidence }; // общий вход и проекция состояний сообщения
