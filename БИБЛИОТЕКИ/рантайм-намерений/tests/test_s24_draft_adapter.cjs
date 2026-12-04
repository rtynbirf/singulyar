'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const source=fs.readFileSync(path.join(__dirname,'../src/s24_draft_adapter.js'),'utf8');
function makeDoor(identity=null){
  const clicks={compose:0,draft:0,send:0};
  const fields={};
  for(const id of ['btnНаписать','btnЧерновик','полеКому','полеТема','полеТекст','btnОтправить']){
    fields[id]={id,value:'',click(){if(id==='btnНаписать')clicks.compose++;if(id==='btnЧерновик'){clicks.draft++;drafts=[{id:'d1',папка:'черновики',кому:['test@singulyar'],тема:'Проверка адаптера'}];}if(id==='btnОтправить')clicks.send++;},dispatchEvent(){return true;}};
  }
  let drafts=[];
  const sandbox={
    K24:{я:()=>identity,письма:()=>drafts},
    document:{getElementById:id=>fields[id]||null},
    Event:class{constructor(type,options){this.type=type;this.options=options;}},
    Date, setTimeout, Promise, Array, String, Object, Math,
    module:{exports:{}}
  };
  vm.createContext(sandbox);
  vm.runInContext(source,sandbox,{filename:'s24_draft_adapter.js'});
  return {api:sandbox.S24_DRAFT_ADAPTER,clicks,fields,get drafts(){return drafts;}};
}

test('S24 adapter discovers the actual read-only K24 contract and compose controls',()=>{
  const door=makeDoor();
  assert.equal(door.api.probe().status,'READY');
  assert.equal(door.api.describe().capability.id,'singulyar.s24.mail.draft.v1');
  assert.equal(door.api.health().status,'READY');
});

test('S24 adapter refuses draft creation when identity is absent and performs no click',async()=>{
  const door=makeDoor(null);
  const result=await door.api.prepareDraft({to:'test@singulyar',subject:'Проверка',body:'Текст'});
  assert.equal(result.status,'NEEDS_IDENTITY');
  assert.deepEqual(door.clicks,{compose:0,draft:0,send:0});
});

test('S24 adapter saves only a local draft and never invokes send',async()=>{
  const door=makeDoor({имя:'TEST',тип:'person',адрес:'test@singulyar'});
  const result=await door.api.prepareDraft({to:'test@singulyar',subject:'Проверка адаптера',body:'Текст черновика'});
  assert.equal(result.status,'DRAFT_CONFIRMED');
  assert.equal(result.draft.folder,'черновики');
  assert.deepEqual(door.clicks,{compose:1,draft:1,send:0});
});
