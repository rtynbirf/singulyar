'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const adapter=require('../src/sng_eir_adapter.js');
function SNG(routes) {
 const modules=[{id:'s21',файл:'СИНГУЛЯР_21_ОБЩЕНИЕ.html',имя:'ОБЩЕНИЕ'}];
 return {модуль:modules,поId:id=>modules.find(x=>x.id===id)||null,намерение:text=>routes(text)};
}
test('live SNG adapter exposes describe, health and real phrase probe',()=>{
 const s=SNG(()=>[{id:'s21',счёт:3,файл:'СИНГУЛЯР_21_ОБЩЕНИЕ.html',имя:'ОБЩЕНИЕ'}]);
 assert.equal(adapter.describe(s).id,'singulyar.sng-router');
 assert.equal(adapter.health(s).status,'READY');
 assert.equal(adapter.probe(s).status,'READY');
});
test('resolver uses actual SNG route and checks destination exists',()=>{
 const s=SNG(()=>[{id:'s21',счёт:3,файл:'СИНГУЛЯР_21_ОБЩЕНИЕ.html',имя:'ОБЩЕНИЕ'}]);
 assert.equal(adapter.resolve(s,'Объясни тему').route.module_id,'s21');
 const missing=SNG(()=>[{id:'missing',счёт:3,файл:'missing.html'}]);
 assert.equal(adapter.resolve(missing,'go').status,'CONTRADICTED');
});
test('discovers door-owned adapters through the shared registry',()=>{
 const previous=global.SNG_DOOR_ADAPTERS;
 global.SNG_DOOR_ADAPTERS={
  s20:{describe:()=>({adapter:'S20PhoneticsAdapter',version:'0.1.0',capability:{id:'singulyar.s20.phonetics.romanize.v1'}}),probe:()=>({status:'READY'})},
  s24:{describe:()=>({adapter:'S24DraftAdapter',version:'0.1.0',capability:{id:'singulyar.s24.mail.draft.v1'}}),probe:()=>({status:'NEEDS_IDENTITY'})}
 };
 try {
  const found=adapter.discoverDoorAdapters();
  assert.deepEqual(found.map(x=>x.door_id),['s20','s24']);
  assert.equal(found[0].status,'READY');
  assert.equal(found[1].status,'NEEDS_IDENTITY');
 } finally {
  if(previous===undefined) delete global.SNG_DOOR_ADAPTERS;
  else global.SNG_DOOR_ADAPTERS=previous;
 }
});

test('unknown and tied routes are not guessed',()=>{
 assert.equal(adapter.resolve(SNG(()=>[]),'qzxv').status,'UNKNOWN');
 assert.equal(adapter.resolve(SNG(()=>[{id:'s21',счёт:2},{id:'s21',счёт:2}]),'tie').status,'AMBIGUOUS');
});
test('Agent-Message envelope carries explicit route and no execution claim',()=>{
 const s=SNG(()=>[{id:'s21',счёт:3,файл:'СИНГУЛЯР_21_ОБЩЕНИЕ.html',имя:'ОБЩЕНИЕ'}]);
 const resolved=adapter.resolve(s,'Объясни тему');
 const m=adapter.toAgentMessage(resolved,{taskId:'task-1'});
 assert.equal(m.schema_version,'agent-message/0.1');
 assert.equal(m.status,'ASSIGNED');
 assert.equal(m.constraints.payload.module_id,'s21');
 assert.equal(m.verdict.status,'PENDING');
 assert.match(m.limitations.join(' '),/not executed/);
});

test('actual SNG router routes supported phrases and preserves UNKNOWN for uncovered ones',()=>{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
 const root=path.resolve(__dirname,'../../..');
 const source=fs.readFileSync(path.join(root,'singulyar-modules.js'),'utf8');
 const sandbox={window:{},navigator:{},location:{pathname:'/index.html'},document:{
   readyState:'complete',querySelector:()=>null,
   createElement:()=>({style:{},setAttribute(){},appendChild(){},removeAttribute(){}}),
   addEventListener(){},head:{appendChild(){}}
 },ResizeObserver:class{observe(){}},requestAnimationFrame(){}};
 sandbox.window.matchMedia=()=>({matches:true});
 vm.createContext(sandbox); vm.runInContext(source,sandbox,{filename:'singulyar-modules.js'});
 const SNG=sandbox.window.SNG;
 const corpus=[
  ['Объясни сложную тему простыми словами','s21'],
  ['Помоги мне разобраться','s21'],
  ['Написать письмо работодателю','s24'],
  ['Разобрать документ','docs']
 ];
 for(const [phrase,target] of corpus) {
   const result=adapter.resolve(SNG,phrase);
   assert.equal(result.status,'RESOLVED',phrase);
   assert.equal(result.route.module_id,target,phrase);
 }
 assert.equal(adapter.resolve(SNG,'qzxv-unknown-intent').status,'UNKNOWN',
   'unknown language must remain UNKNOWN instead of receiving an invented destination');
 assert.equal(adapter.resolve(SNG,'Перевести текст на немецкий').status,'UNKNOWN',
   'no translator door exists; do not misroute text translation to phonetics');
 assert.equal(adapter.probe(SNG).status,'READY');
});

test('dispatchLocal sends a resolved Agent-Message to the loopback EIR endpoint',async()=>{
 const s=SNG(()=>[{id:'s21',счёт:3,файл:'СИНГУЛЯР_21_ОБЩЕНИЕ.html',имя:'ОБЩЕНИЕ'}]);
 let request;
 const result=await adapter.dispatchLocal(s,'Поговорить',{taskId:'browser-task-1',fetchImpl:async(url,init)=>{
   request={url,init};
   return {ok:true,status:202,json:async()=>({transport_state:'accepted_by_eir',status:'PARTIAL',runtime_state:'CONFIRMED'})};
 }});
 assert.equal(request.url,'http://127.0.0.1:8765/v1/agent-messages');
 assert.equal(request.init.method,'POST');
 const body=JSON.parse(request.init.body);
 assert.equal(body.task_id,'browser-task-1');
 assert.equal(body.constraints.payload.module_id,'s21');
 assert.equal(result.status,'PARTIAL');
 assert.equal(result.runtime_state,'CONFIRMED');
});
test('dispatchLocal never sends an UNKNOWN route',async()=>{
 const result=await adapter.dispatchLocal(SNG(()=>[]),'неизвестный запрос',{taskId:'unknown-1',
   fetchImpl:async()=>{throw new Error('must not send')}});
 assert.equal(result.status,'UNKNOWN');
});
