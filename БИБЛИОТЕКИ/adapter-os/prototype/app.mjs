import { CapabilityModel, AdapterRegistry, MeaningRouter } from '../src/core.mjs';
import { browserAdapters } from '../adapters/basic.mjs';
import { allOptionalContracts } from '../adapters/contracts.mjs';
import { put, exportRecord } from '../src/store.mjs';
import { createCommunicationBridge } from '../src/communication-bridge.mjs';
import { создатьСообщение } from '../../ткань/сообщение.mjs';

const $ = id => document.getElementById(id);
const capabilities = new CapabilityModel({ preferences: { output: { preferred: ['output.text'] }, speech: { lang: 'ru-RU', rate: .9, pitch: 1, volume: 1 } } });
capabilities.setCapability('display', true); capabilities.setCapability('speechSynthesis', 'speechSynthesis' in globalThis); capabilities.setCapability('vibration', 'vibrate' in navigator); capabilities.setCapability('speechRecognition', !!(globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition)); capabilities.setCapability('camera', !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)); capabilities.setCapability('microphone', !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia));
const registry = new AdapterRegistry(); [...browserAdapters, ...allOptionalContracts].forEach(a => registry.register(a));
const router = new MeaningRouter({ capabilities, registry });
const bundledAdapters = new Map([...browserAdapters, ...allOptionalContracts].map(adapter => [adapter.id, adapter]));
const communication = createCommunicationBridge({ registry, verifyAdapterTrust: (adapter,id) => bundledAdapters.get(id) === adapter });
const LOCAL_SENDER = 'local-person';
const LOCAL_RECIPIENT = 'local-device';
const LOCAL_PURPOSE = 'local-representation';

function log(s) { $('log').textContent = `[${new Date().toLocaleTimeString()}] ${s}\n` + $('log').textContent; }
function render() {
 $('capabilities').textContent = JSON.stringify(capabilities.snapshot().capabilities, null, 2);
 $('adapters').textContent = JSON.stringify(registry.statuses(), null, 2);
 const route = router.route({ type:'text', text:$('meaning').value }, { direction:'output', preferred: ['output.text'] });
 $('route').textContent = JSON.stringify(route, null, 2);
}


function routeLabel(status) {
 const labels={within_policy:'Разрешён локальной политикой',needs_consent:'Нужно разрешение устройства / согласие',outside_preferences:'Вне предпочтений — нужен явный выбор',unavailable:'Недоступен'};
 return labels[status]||status;
}
async function refreshCommunicationRoutes() {
 const host=$('commRoutes');
 if(!host)return;
 host.replaceChildren();
 const text=String($('meaning').value||'').trim();
 if(!text){host.textContent='Введите сообщение выше. Планировщик ничего не запускает и не отправляет.';return;}
 host.textContent='Проверяю текущий реестр адаптеров…';
 try {
  const message=создатьСообщение({body:{kind:'text',text,language:$('lang').value||'ru-RU'},origin:{moduleId:'adapter-os',deviceId:LOCAL_RECIPIENT}});
  const target=$('commTarget').value;
  const plan=await communication.planMessage({
   message,source:'text',target,senderId:LOCAL_SENDER,recipientId:LOCAL_RECIPIENT,
   counterpartyId:LOCAL_RECIPIENT,purpose:LOCAL_PURPOSE,now:new Date().toISOString(),
   language:$('lang').value||'ru-RU',preferences:{}
  });
  host.replaceChildren();
  const summary=document.createElement('p');
  summary.textContent='SNG-COMM-PLAN/0.1 · '+plan.routes.length+' маршрут(а) · '+(plan.truncated?'перечень ограничен':'перечень полный в заданных пределах')+'. Ничего не отправлено.';
  host.appendChild(summary);
  if(!plan.routes.length){const empty=document.createElement('p');empty.textContent='Маршрут не найден в текущем реестре.';host.appendChild(empty);}
  for(const route of plan.routes){
   const card=document.createElement('article');
   card.style.cssText='border:1px solid #d5dce5;border-radius:10px;padding:10px;margin:8px 0';
   const title=document.createElement('strong');
   title.textContent=route.adapterIds.join(' → ')+' · '+routeLabel(route.status);
   card.appendChild(title);
   const detail=document.createElement('p');
   detail.textContent=route.reasons.length?route.reasons.join('; '):'Проверка маршрута пройдена. Это локальное представление, не доставка собеседнику.';
   card.appendChild(detail);
   const fidelity=document.createElement('small');
   fidelity.textContent='Fidelity: NOT_ASSESSED · '+(route.fidelity.knownLosses.length?'Известные потери: '+route.fidelity.knownLosses.join(', '):'Потери не заявлены; сохранение намерения не доказано.');
   card.appendChild(fidelity);
   if(route.status==='within_policy'||route.status==='outside_preferences'){
    const use=document.createElement('button');
    use.type='button';use.textContent=route.status==='outside_preferences'?'Явно выбрать этот способ':'Использовать локально';
    use.addEventListener('click',async event=>{
     use.disabled=true;
     const now=new Date().toISOString();
     const humanAction=route.requiresExplicitChoice?{
      routeId:route.id,actorId:LOCAL_SENDER,purpose:LOCAL_PURPOSE,
      recipientId:LOCAL_RECIPIENT,scopes:[],userGesture:event.isTrusted===true
     }:undefined;
     const context={
      senderId:LOCAL_SENDER,recipientId:LOCAL_RECIPIENT,counterpartyId:LOCAL_RECIPIENT,
      purpose:LOCAL_PURPOSE,now,humanAction,
      verifyHumanAction:async action=>action.userGesture===true,
      permissionGranted:async()=>false
     };
     const result=await communication.execute(route,context,async selected=>{
      const id=selected.adapterIds[0], adapter=registry.get(id);
      if(!adapter)throw new Error('Адаптер исчез из реестра');
      if(id==='output.tts'){
       adapter.speak(text,{lang:$('lang').value||'ru-RU',rate:+$('rate').value,pitch:+$('pitch').value,volume:+$('volume').value,voiceName:$('voice').value});
       return {status:'executed',adapterId:id};
      }
      if(id==='output.vibration'){
       adapter.pulse([80,60,80]);
       return {status:'executed',adapterId:id};
      }
      throw new Error('Для этого адаптера нет подключённого локального исполнителя');
     });
     const outcome=document.createElement('p');
     outcome.textContent=result.status==='executed'
      ?'Команда передана локальному адаптеру. Доставка собеседнику не выполнялась.'
      :result.status==='blocked'?'Исполнение заблокировано: '+result.reason:'Результат не подтверждён: '+(result.reason||result.status);
     card.appendChild(outcome);
     use.disabled=false;
     log('SNG-COMM: '+result.status+(result.reason?' — '+result.reason:''));
    });
    card.appendChild(use);
   }
   host.appendChild(card);
  }
  for(const diagnostic of plan.diagnostics){const p=document.createElement('p');p.textContent='Диагностика: '+diagnostic.reason;host.appendChild(p);}
 } catch(error) {
  host.textContent='Планирование остановлено: '+String(error&&error.message||error);
  log('SNG-COMM planning error: '+String(error&&error.message||error));
 }
}
$('commRefresh').addEventListener('click',refreshCommunicationRoutes);
$('commTarget').addEventListener('change',refreshCommunicationRoutes);

$('renderText').onclick = () => { const m = $('meaning').value.trim(); $('rendered').textContent = m; log('Смысл отрендерен текстовым адаптером.'); };
$('speak').onclick = () => { const a = registry.get('output.tts'); const prefs = { lang:$('lang').value, rate:+$('rate').value, pitch:+$('pitch').value, volume:+$('volume').value, voiceName:$('voice').value }; try { a.speak($('meaning').value, prefs); log(`TTS: ${a.status().state}`); } catch(e) { log(`TTS unavailable: ${e.message}`); } };
$('pulse').onclick = () => { try { registry.get('output.vibration').pulse([80,60,80]); log('Вибрация отправлена.'); } catch(e) { log(`Вибрация: ${e.message}`); } };
$('save').onclick = async () => { const value = { text:$('meaning').value, createdAt:new Date().toISOString(), preferences:{lang:$('lang').value,rate:+$('rate').value,pitch:+$('pitch').value,volume:+$('volume').value,voiceName:$('voice').value} }; await put('last-message', value); log('Сообщение сохранено в IndexedDB.'); };
$('export').onclick = async () => { try { const blob = await exportRecord('last-message'); const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url; a.download='singulyar-message.json'; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000); log('Экспорт создан.'); } catch(e) { log(`Экспорт: ${e.message}`); } };
$('reloadVoices').onclick = loadVoices;
function loadVoices(){ const voices=(speechSynthesis && speechSynthesis.getVoices ? speechSynthesis.getVoices() : []); $('voice').replaceChildren(...voices.map(v=>new Option(`${v.name} — ${v.lang}`,v.name))); }
$('listen').onclick = () => { const a=registry.get('input.browser-speech'); try { const r=a.create($('lang').value); $('speechStatus').textContent='Слушаю…'; r.onresult=e=>{const text=e.results[0][0].transcript; $('speechText').value=text; $('meaning').value=text; render();}; r.onerror=e=>$('speechStatus').textContent=`Ошибка: ${e.error}`; r.onend=()=>{$('speechStatus').textContent='Готово';}; r.start(); } catch(e) { $('speechStatus').textContent=`Недоступно: ${e.message}`; } };
$('meaning').addEventListener('input', render);
if ('speechSynthesis' in globalThis) speechSynthesis.onvoiceschanged=loadVoices; loadVoices(); render(); refreshCommunicationRoutes(); log('Прототип инициализирован.');
