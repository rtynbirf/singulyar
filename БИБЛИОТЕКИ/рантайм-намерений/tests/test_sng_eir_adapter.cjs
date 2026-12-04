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
