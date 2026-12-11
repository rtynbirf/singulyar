'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const Core=require('../src/core');
const EngineApi=require('../src/intent-engine');
const hubHtml=fs.readFileSync(path.join(__dirname,'../../../../СИНГУЛЯР_43_ЕДИНОЕ_ОКНО_КОММУНИКАЦИИ.html'),'utf8');
assert.match(hubHtml,/id="намерениеФорма"|data-intent="сообщить"/);
const scriptPaths=['EMERGENT/src/core.js','EMERGENT/src/adapters.js','EMERGENT/src/intent-engine.js','js/sng-intent-engine-v1.js','js/sg-registry.js'];
let lastIndex=-1;
scriptPaths.forEach(fragment=>{const index=hubHtml.indexOf(fragment);assert(index>lastIndex,'missing or out-of-order ·55 script: '+fragment);lastIndex=index;});

function element(tag){
 const el={tagName:tag.toUpperCase(),childNodes:[],style:{},attributes:{},hidden:false,textContent:'',className:'',href:'',title:'',
  appendChild(node){this.childNodes.push(node);return node;},
  removeChild(node){const i=this.childNodes.indexOf(node);if(i>=0)this.childNodes.splice(i,1);return node;},
  setAttribute(k,v){this.attributes[k]=String(v);},
  getAttribute(k){return this.attributes[k]||null;}
 };
 return el;
}
const listeners={};
const button=element('button');
button.getAttribute=k=>k==='data-intent'?'сообщить':null;
button.addEventListener=(name,fn)=>{listeners[name]=fn;};
const anchors=[
 {getAttribute:k=>k==='href'?'СИНГУЛЯР_22_СВЯЗЬ.html':null,textContent:'СВЯЗЬ ·22'},
 {getAttribute:k=>k==='href'?'https://example.invalid':null,textContent:'Внешний сервис'}
];
const tile={
 getAttribute:k=>k==='data-cat'?'digital':null,
 querySelectorAll:selector=>selector==='a.route'?anchors:[],
 querySelector:()=>({textContent:'Звонки · сообщения · файлы'})
};
let panel=null;
const host={appendChild(node){if(node.id==='sng-intent-engine-routes')panel=node;return node;}};
const document={
 querySelectorAll(selector){if(selector==='[data-intent]')return [button];if(selector==='#grid .tile:not([hidden])')return [tile];return [];},
 querySelector(selector){return selector==='.intent'?host:null;},
 getElementById(id){return id==='sng-intent-engine-routes'?panel:null;},
 createElement:element
};
const window={SingulyarCore:Core,SingulyarIntentEngine:EngineApi};
const source=fs.readFileSync(path.join(__dirname,'../../../../js/sng-intent-engine-v1.js'),'utf8');
vm.runInNewContext(source,{window,document,Array,Object,String,RegExp});
assert.equal(window.__SNG_INTENT_ENGINE_55__,'SNG-INTENT-ENGINE/1');
assert.equal(typeof listeners.click,'function');
listeners.click();
assert(panel,'The bridge should append its route panel inside the existing intent section');
assert.equal(panel.attributes['aria-label'],'Предложенные способы выполнить задачу');
assert.equal(panel.childNodes[0].textContent,'ПОДХОДЯЩИЕ СПОСОБЫ');
const links=panel.childNodes.filter(node=>node.tagName==='A');
assert.equal(links.length,1,'Only a same-origin local door link should be considered');
assert.equal(links[0].href,'СИНГУЛЯР_22_СВЯЗЬ.html');
assert.match(links[0].textContent,/СВЯЗЬ ·22/);
assert.match(links[0].style.cssText,/min-height:44px/,'route links must meet the project touch-target baseline');
assert.match(panel.childNodes.map(node=>node.textContent).join(' '),/сообщение не отправляется/);
assert.equal(typeof window.SingulyarIntentHubBridge.refresh,'function');
console.log('PASS existing ·55 intent button routes through SNG-INTENT-ENGINE/1');
console.log('PASS route uses an existing local door link; external URLs are excluded');
console.log('PASS recommendations use plain language, an announced region and 44px touch targets');
console.log('\n4/4 hub intent integration tests passed');
