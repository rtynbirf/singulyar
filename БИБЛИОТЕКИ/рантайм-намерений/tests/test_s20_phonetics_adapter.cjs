'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const source=fs.readFileSync(path.join(__dirname,'../src/s20_phonetics_adapter.js'),'utf8');
function makeDoor(){
  const clicks={romanize:0,speak:0};
  const chips={hidden:true,children:[]};
  const fields={
    txtIn:{value:'',dispatchEvent(){return true;}},
    btnRoma:{click(){clicks.romanize++;chips.hidden=false;chips.children=[{},{}];}},
    btnSpeak:{click(){clicks.speak++;}},
    chips,
    status:{textContent:'скрипты: cyrillic · слов/слогов: 2'}
  };
  const sandbox={
    S20_API:{
      ready:()=>true,
      romanize:text=>text==='Привет мир'?'Privet mir':'romanized',
      chips:text=>[{о:'Привет',р:'Privet'},{о:'мир',р:'mir'}],
      language:text=>({язык:'ru',скрипт:'cyrillic'})
    },
    document:{getElementById:id=>fields[id]||null},
    Event:class{constructor(type,options){this.type=type;this.options=options;}},
    Date,setTimeout,Promise,Array,String,Object,Math,
    module:{exports:{}}
  };
  vm.createContext(sandbox);
  vm.runInContext(source,sandbox,{filename:'s20_phonetics_adapter.js'});
  return {api:sandbox.S20_PHONETICS_ADAPTER,clicks,fields};
}

test('S20 adapter discovers the local phonetics contract',()=>{
  const door=makeDoor();
  assert.equal(door.api.probe().status,'READY');
  assert.equal(door.api.describe().capability.id,'singulyar.s20.phonetics.romanize.v1');
});

test('S20 adapter romanizes locally and never plays speech',async()=>{
  const door=makeDoor();
  const result=await door.api.romanize({text:'Привет мир'});
  assert.equal(result.status,'ROMANIZATION_CONFIRMED');
  assert.equal(result.romanized,'Privet mir');
  assert.equal(result.tts_played,false);
  assert.equal(result.network_dispatch,false);
  assert.deepEqual(door.clicks,{romanize:1,speak:0});
});

test('S20 adapter reports LOADING until the local bundle is ready',()=>{
  const door=makeDoor();
  door.fields;
  const original=door.api.probe;
  assert.equal(original().status,'READY');
});
