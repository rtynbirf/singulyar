import test from 'node:test';
import assert from 'node:assert/strict';
import {создатьСообщение} from '../БИБЛИОТЕКИ/ткань/ткань.mjs';
import {перечислитьМаршруты,планироватьСообщение,авторизоватьМаршрут,исполнитьМаршрут} from '../БИБЛИОТЕКИ/ткань/маршруты.mjs';
import {создатьСвидетельствоКоммуникации,добавитьСобытиеСвидетельства} from '../БИБЛИОТЕКИ/ткань/свидетельство-коммуникации.mjs';
import {createCommunicationBridge} from '../БИБЛИОТЕКИ/adapter-os/src/communication-bridge.mjs';

const now='2026-12-12T12:00:00.000Z';
const edge=(id,from,to,extra={})=>({id,from,to,adapterId:id,status:'READY',trustState:'bundled',privacyClass:'local',latencyP50Ms:10,latencyP95Ms:20,accuracyEstimate:.98,languages:['ru'],loses:[],consent:[],...extra});
const common={senderId:'alice',recipientId:'bob',counterpartyId:'bob',purpose:'communication',now};
const state=async()=>({status:'READY',trustState:'bundled'});

test('сохраняет все пути: within_policy, needs_consent и outside_preferences',()=>{
  const edges=[edge('local','text','speech'),edge('cloud','text','speech',{privacyClass:'cloud',consent:[{party:'self',scope:'cloud-processing'}]}),edge('slow','text','speech',{latencyP95Ms:500})];
  const p=перечислитьМаршруты({...common,source:'text',target:'speech',edges,preferences:{allowedPrivacy:['local'],maxLatencyBudgetMs:100}});
  assert.equal(p.routes.length,3);
  assert.ok(p.routes.some(r=>r.status==='within_policy'));
  assert.ok(p.routes.some(r=>r.status==='needs_consent'&&r.outsidePreferences));
  assert.ok(p.routes.some(r=>r.status==='outside_preferences'));
});

test('отозванный адаптер остаётся видимым как unavailable',()=>{
  const p=перечислитьМаршруты({...common,source:'text',target:'aac',edges:[edge('revoked','text','aac',{revoked:true})]});
  assert.equal(p.routes.length,1); assert.equal(p.routes[0].status,'unavailable');
});

test('язык, неизвестное доверие и privacy fail closed, но путь не скрывают',()=>{
  const p=перечислитьМаршруты({...common,source:'text',target:'tactile',language:'ru',edges:[edge('lang','text','tactile',{languages:['de']})]});
  assert.equal(p.routes[0].status,'unavailable');
  const q=перечислитьМаршруты({...common,source:'x',target:'y',edges:[edge('trust','x','y',{trustState:'unknown'})]});
  assert.equal(q.routes.length,1); assert.equal(q.routes[0].status,'unavailable');
  const z=перечислитьМаршруты({...common,source:'x',target:'y',edges:[edge('privacy','x','y',{privacyClass:'unknown'})]});
  assert.equal(z.routes[0].status,'unavailable');
});

test('maxRoutes и maxHops не скрывают ограничение перечисления',()=>{
  const edges=[edge('a','s','a'),edge('b','s','b'),edge('c','a','t'),edge('d','b','t')];
  const p=перечислитьМаршруты({...common,source:'s',target:'t',edges,preferences:{maxRoutes:1}});
  assert.equal(p.routes.length,1); assert.equal(p.truncated,true);
  const q=перечислитьМаршруты({...common,source:'s',target:'t',edges:[edge('1','s','a'),edge('2','a','b'),edge('3','b','t')],preferences:{maxHops:2}});
  assert.equal(q.truncated,true); assert.ok(q.diagnostics.some(x=>x.reason.includes('maxHops')));
});

test('SNG-MSG/1 не меняется: план хранит только messageRef',async()=>{
  const message=создатьСообщение({id:'m-1',conversationId:'hall-1',body:{kind:'text',text:'Привет',language:'ru'}});
  const before=JSON.stringify(message);
  const p=await планироватьСообщение({...common,message,source:'text',target:'braille',edges:[edge('braille','text','braille')]});
  assert.equal(JSON.stringify(message),before);
  assert.deepEqual(p.messageRef,{protocol:'SNG-MSG/1',id:'m-1'});
  assert.equal('representation' in message,false); assert.equal('transport' in message,false);
});

test('outside_preferences требует проверяемое действие, boolean не подходит',async()=>{
  const route=перечислитьМаршруты({...common,source:'text',target:'speech',edges:[edge('slow','text','speech',{latencyP95Ms:500})],preferences:{maxLatencyBudgetMs:100}}).routes[0];
  const ctx={...common,getAdapterState:state};
  assert.equal((await авторизоватьМаршрут(route,{...ctx,chosenByPerson:true})).authorized,false);
  const humanAction={routeId:route.id,actorId:'alice',purpose:common.purpose,recipientId:'bob',scopes:[]};
  const ok=await авторизоватьМаршрут(route,{...ctx,humanAction,verifyHumanAction:async()=>true});
  assert.equal(ok.authorized,true);
});

test('явный выбор отправителя не заменяет согласие собеседника',async()=>{
  const route=перечислитьМаршруты({...common,source:'text',target:'speech',edges:[edge('record','text','speech',{consent:[{party:'counterparty',scope:'recording'}]})]}).routes[0];
  const humanAction={routeId:route.id,actorId:'alice',purpose:common.purpose,recipientId:'bob',scopes:['recording']};
  const result=await авторизоватьМаршрут(route,{...common,getAdapterState:state,humanAction,verifyHumanAction:async()=>true,consentStore:{hasActiveConsent:async()=>false}});
  assert.equal(result.authorized,false); assert.match(result.reason,/counterparty\/recording/);
});

test('собственное согласие может быть дано явным проверенным действием',async()=>{
  const route=перечислитьМаршруты({...common,source:'text',target:'speech',edges:[edge('self','text','speech',{consent:[{party:'self',scope:'local-processing'}]})]}).routes[0];
  const humanAction={routeId:route.id,actorId:'alice',purpose:common.purpose,recipientId:'bob',scopes:['local-processing']};
  const result=await авторизоватьМаршрут(route,{...common,getAdapterState:state,humanAction,verifyHumanAction:async()=>true,consentStore:{hasActiveConsent:async()=>false}});
  assert.equal(result.authorized,true);
});

test('отзыв адаптера после планирования блокирует исполнение',async()=>{
  const route=перечислитьМаршруты({...common,source:'text',target:'braille',edges:[edge('a','text','braille')]}).routes[0];
  const result=await исполнитьМаршрут(route,{...common,getAdapterState:async()=>({status:'READY',trustState:'verified',revoked:true})},async()=>({status:'accepted'}));
  assert.equal(result.status,'blocked');
});

test('PERMISSION_REQUIRED получает needs_consent и требует разрешение устройства',async()=>{
  const route=перечислитьМаршруты({...common,source:'text',target:'speech',edges:[edge('mic','text','speech',{status:'PERMISSION_REQUIRED'})]}).routes[0];
  assert.equal(route.status,'needs_consent');
  const denied=await авторизоватьМаршрут(route,{...common,getAdapterState:async()=>({status:'PERMISSION_REQUIRED',trustState:'bundled'}),permissionGranted:async()=>false});
  assert.equal(denied.authorized,false);
  const allowed=await авторизоватьМаршрут(route,{...common,getAdapterState:async()=>({status:'PERMISSION_REQUIRED',trustState:'bundled'}),permissionGranted:async()=>true});
  assert.equal(allowed.authorized,true);
});

test('provider acceptance не равна доставке; delivered требует проверенной квитанции',async()=>{
  const route=перечислитьМаршруты({...common,source:'text',target:'braille',edges:[edge('a','text','braille')]}).routes[0];
  const ctx={...common,getAdapterState:state};
  assert.equal((await исполнитьМаршрут(route,ctx,async()=>({status:'accepted'}))).status,'sent-to-provider');
  assert.equal((await исполнитьМаршрут(route,ctx,async()=>({status:'delivered',receipt:{id:'r'}}))).status,'unknown');
  assert.equal((await исполнитьМаршрут(route,{...ctx,verifyDeliveryReceipt:async()=>true},async()=>({status:'delivered',receipt:{id:'r'}}))).status,'delivered');
});

test('confidence не называется калиброванной без validation evidence',()=>{
  const edges=[edge('c','x','y')];
  const a=перечислитьМаршруты({...common,source:'x',target:'y',edges,calibrateRoute:()=>({value:.99,modelId:'m'})});
  assert.equal(a.routes[0].metrics.confidenceModel,'uncalibrated-bottleneck-estimate');
  const b=перечислитьМаршруты({...common,source:'x',target:'y',edges,calibrateRoute:()=>({value:.99,modelId:'m',validated:true,validationRef:'dataset:1'})});
  assert.equal(b.routes[0].metrics.confidenceEstimate,.99);
});

test('p50/p95 отражаются как суммы per-edge quantiles, не route percentiles',()=>{
  const p=перечислитьМаршруты({...common,source:'x',target:'z',edges:[edge('a','x','y'),edge('b','y','z')]});
  assert.equal(p.routes[0].metrics.latencyP50SumMs,20);
  assert.equal(p.routes[0].metrics.latencyP95SumMs,40);
  assert.match(p.routes[0].metrics.latencyAggregation,/not-end-to-end/);
});

test('свидетельство разделяет transport, delivery, perception и understanding',async()=>{
  let r=создатьСвидетельствоКоммуникации({messageId:'m-2',recipientId:'bob'});
  r=await добавитьСобытиеСвидетельства(r,{type:'transport_accepted',at:now,evidence:{kind:'transport-receipt',ref:'relay:1'}},{verifyEvidence:async()=>true});
  r=await добавитьСобытиеСвидетельства(r,{type:'delivered',at:now,evidence:{kind:'device-receipt',ref:'device:1'}},{verifyEvidence:async()=>true});
  await assert.rejects(()=>добавитьСобытиеСвидетельства(r,{type:'understood',at:now,actorId:'bob',evidence:{kind:'human-understanding',ref:'h:1'}},{verifyHumanEvidence:async()=>true}),/недопустимый переход/);
  r=await добавитьСобытиеСвидетельства(r,{type:'perceived',at:now,actorId:'bob',evidence:{kind:'human-perception',ref:'h:2'}},{verifyHumanEvidence:async()=>true});
  r=await добавитьСобытиеСвидетельства(r,{type:'understood',at:now,actorId:'bob',evidence:{kind:'human-understanding',ref:'h:3'}},{verifyHumanEvidence:async()=>true});
  assert.equal(r.state,'understood'); assert.equal(r.events.length,4);
});

test('свидетельство не принимает непроверенные квитанции и время назад',async()=>{
  let r=создатьСвидетельствоКоммуникации({messageId:'m-3',recipientId:'bob'});
  await assert.rejects(()=>добавитьСобытиеСвидетельства(r,{type:'transport_accepted',at:now,evidence:{kind:'transport-receipt',ref:'x'}}),/не подтверждено/);
  r=await добавитьСобытиеСвидетельства(r,{type:'transport_accepted',at:now,evidence:{kind:'transport-receipt',ref:'x'}},{verifyEvidence:async()=>true});
  await assert.rejects(()=>добавитьСобытиеСвидетельства(r,{type:'delivered',at:'2026-12-11T12:00:00.000Z',evidence:{kind:'device-receipt',ref:'d'}},{verifyEvidence:async()=>true}),/время события/);
});


test('манифест адаптера закрепляется digest и повторно сверяется перед исполнением', async () => {
  const digest = 'sha256:' + 'a'.repeat(64);
  const route = перечислитьМаршруты({...common,source:'text',target:'braille',edges:[edge('pinned','text','braille',{manifestDigest:digest})]}).routes[0];
  const result = await авторизоватьМаршрут(route,{...common,getAdapterState:async()=>({status:'READY',trustState:'verified',manifestDigest:'sha256:'+'b'.repeat(64)})});
  assert.equal(result.authorized,false);
  assert.match(result.reason,/манифест адаптера/);
});


test('согласие нельзя перепривязать к другому собеседнику после планирования', async () => {
  const route = перечислитьМаршруты({...common,source:'text',target:'speech',edges:[edge('record','text','speech',{consent:[{party:'counterparty',scope:'recording'}]})]}).routes[0];
  const result = await авторизоватьМаршрут(route,{...common,counterpartyId:'carol',getAdapterState:state,consentStore:{hasActiveConsent:async()=>true}});
  assert.equal(result.authorized,false);
  assert.match(result.reason,/контекст не совпадает/);
});


test('авторизация отвергает поддельный и десериализованный маршрут', async () => {
  const route = перечислитьМаршруты({...common,source:'text',target:'braille',edges:[edge('auth','text','braille')]}).routes[0];
  const forged = {...route, requiresExplicitChoice:false, requiredConsents:[], adapterRequirements:[]};
  const cloned = JSON.parse(JSON.stringify(route));
  assert.equal((await авторизоватьМаршрут(forged,{...common,getAdapterState:state})).authorized,false);
  assert.equal((await авторизоватьМаршрут(cloned,{...common,getAdapterState:state})).authorized,false);
  assert.equal((await авторизоватьМаршрут(route,{...common,getAdapterState:state})).authorized,true);
});


test('свидетельство нельзя подделать сериализованным state understood', async () => {
  const forged = {protocol:'SNG-COMM-RECEIPT/0.1',messageId:'m-forged',recipientId:'bob',state:'perceived',events:[]};
  await assert.rejects(() => добавитьСобытиеСвидетельства(forged,{type:'understood',at:now,actorId:'bob',evidence:{kind:'human-understanding',ref:'fake'}},{verifyHumanEvidence:async()=>true}),/доверенным runtime/);
});


test('Adapter OS bridge строит маршруты из live registry и исполняет локальное представление отдельно от доставки', async () => {
  const adapter={id:'output.tts',status:()=>({state:'READY',privacy:'device'}),speak:()=>{}};
  const registry={get:id=>id==='output.tts'?adapter:null};
  const bridge=createCommunicationBridge({registry,verifyAdapterTrust:(candidate,id)=>candidate===adapter&&id==='output.tts'});
  const message=создатьСообщение({body:{kind:'text',text:'Привет',language:'ru'}});
  const plan=await bridge.planMessage({...common,source:'text',target:'speech',message});
  assert.equal(plan.routes.length,1);
  assert.equal(plan.routes[0].status,'within_policy');
  const result=await bridge.execute(plan.routes[0],common,async()=>({status:'executed',adapterId:'output.tts'}));
  assert.equal(result.status,'executed');
  assert.equal(result.status==='delivered',false);
});

test('Adapter OS bridge fail-closed для browser-dependent privacy и permission-required устройств', () => {
  const browserSpeech={status:()=>({state:'BROWSER_DEPENDENT',privacy:'browser-dependent'})};
  const microphone={status:()=>({state:'PERMISSION_REQUIRED',privacy:'local-if-used'})};
  const registry={get:id=>id==='input.browser-speech'?browserSpeech:id==='input.microphone'?microphone:null};
  const bridge=createCommunicationBridge({registry,verifyAdapterTrust:(candidate,id)=>candidate===registry.get(id)});
  const speech=bridge.plan({...common,source:'speech',target:'text'});
  assert.equal(speech.routes[0].status,'unavailable');
  const mic=bridge.plan({...common,source:'microphone',target:'audio'});
  assert.equal(mic.routes[0].status,'needs_consent');
});


test('Adapter OS bridge не считает само членство в registry доказательством доверия', () => {
  const adapter={id:'output.tts',status:()=>({state:'READY',privacy:'device'})};
  const registry={get:id=>id==='output.tts'?adapter:null};
  assert.throws(()=>createCommunicationBridge({registry}),/verifyAdapterTrust/);
  const bridge=createCommunicationBridge({registry,verifyAdapterTrust:()=>false});
  const plan=bridge.plan({...common,source:'text',target:'speech'});
  assert.equal(plan.routes[0].status,'unavailable');
  assert.match(plan.routes[0].reasons.join(' '),/не доверен/);
});
