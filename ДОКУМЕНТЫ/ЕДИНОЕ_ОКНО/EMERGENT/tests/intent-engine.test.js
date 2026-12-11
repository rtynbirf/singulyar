'use strict';
const assert=require('node:assert/strict');
const core=require('../src/core');
const adapters=require('../src/adapters');
const {createIntentEngine}=require('../src/intent-engine');
const textCapability={modalities:{text:true},adapters:{}};
let passed=0;
async function test(name,fn){await fn();passed++;console.log('PASS',name);}
(async()=>{
 const engine=createIntentEngine();
 await test('invalid intent fails closed',()=>{const r=engine.resolve({intent:{}});assert.equal(r.status,'blocked');assert.equal(r.reason,'invalid-intent');});
 await test('legacy core contract remains unchanged',()=>{const i=core.createIntent({text:'hello'});assert.deepEqual(core.validateIntent(i),[]);assert.equal(core.canDeliver(i,{enabled:true,status:'connected',send(){}}),false);});
 await test('unconfirmed modality is never selected',()=>{const i=core.createIntent({text:'hello'});assert.equal(engine.resolve({intent:i,choices:[{id:'draft',adapterId:'local-draft',classes:['messaging']}],capabilities:{modalities:{}}}).status,'blocked');});
 await test('local draft is fallback when text capability is confirmed',()=>{const i=core.createIntent({text:'hello'});const r=engine.resolve({intent:i,choices:[],capabilities:textCapability});assert.equal(r.status,'draft');assert.equal(r.adapterId,'local-draft');assert.equal(r.representation.content,'hello');});
 await test('excluded text prevents silent fallback',()=>{const i=core.createIntent({text:'hello'});assert.equal(engine.resolve({intent:i,choices:[],capabilities:textCapability,preferences:{excludedModalities:['text']}}).status,'blocked');});
 await test('different modality requires a registered transformation',()=>{const i=core.createIntent({text:'hello',toModality:'speech'});const r=engine.resolve({intent:i,choices:[{id:'tts',adapterId:'system-tts',classes:['accessibility']}],capabilities:{modalities:{speech:true},adapters:{'system-tts':{status:'available',enabled:true,capabilityConfirmed:true}}}});assert.equal(r.status,'blocked');});
 await test('registered transformation and confirmed device capability select speech route',()=>{const i=core.createIntent({text:'hello',toModality:'speech'});const e=createIntentEngine({transformations:[{id:'test-tts',from:'text',to:'speech',enabled:true,transform:v=>'spoken:'+v}]});const r=e.resolve({intent:i,choices:[{id:'tts',adapterId:'system-tts',classes:['accessibility']}],capabilities:{modalities:{speech:true},adapters:{'system-tts':{status:'available',enabled:true,capabilityConfirmed:true}}}});assert.equal(r.status,'ready');assert.equal(r.representation.content,'spoken:hello');assert.equal(r.representation.transformId,'test-tts');});
 await test('unconnected Matrix adapter is not selected',()=>{const i=core.createIntent({text:'hello'});const r=engine.resolve({intent:i,choices:[{id:'matrix',adapterId:'matrix',classes:['messaging']}],capabilities:textCapability});assert.equal(r.status,'draft');assert.equal(r.adapterId,'local-draft');});
 await test('unsupported intent cannot use an incompatible adapter',()=>{const i=core.createIntent({intent:'publish',text:'hello'});const r=engine.resolve({intent:i,choices:[{id:'matrix',adapterId:'matrix',classes:['messaging']}],capabilities:textCapability});assert.equal(r.status,'draft');assert.equal(r.adapterId,'local-draft');});
 await test('recipient cannot be changed during execution',async()=>{const i=core.createIntent({text:'hello',recipient:'person-A',consentToSend:true});const p={version:'SNG-INTENT-ENGINE/1',status:'ready',intentId:i.eventId,intent:i,recipient:'person-A',representation:{modality:'text',content:'hello'},choice:null,adapterId:'fake'};const r=await engine.execute(p,{intent:{...i,recipient:'person-B'},adapter:{enabled:true,status:'connected',send(){throw new Error('must not send');}}});assert.equal(r.status,'blocked');assert.equal(r.reason,'intent-or-recipient-changed');});
 await test('execution requires consent and a connected send-capable adapter',async()=>{const i=core.createIntent({text:'hello'});const p={version:'SNG-INTENT-ENGINE/1',status:'ready',intentId:i.eventId,intent:i,recipient:null,representation:{modality:'text',content:'hello'},choice:null,adapterId:'fake'};const r=await engine.execute(p,{adapter:{enabled:true,status:'connected',send(){throw new Error('must not send');}}});assert.equal(r.status,'blocked');});
 await test('route selection never claims delivery',()=>{const i=core.createIntent({text:'hello'});const r=engine.resolve({intent:i,choices:[{id:'draft',adapterId:'local-draft',classes:['messaging']}],capabilities:textCapability});assert.equal(r.delivery,'not-started');});
 console.log('Adapters preserved:',adapters.list().map(a=>a.id).join(', '));
 console.log(`\n${passed}/${passed} SNG-INTENT-ENGINE/1 tests passed`);
})().catch(error=>{console.error(error);process.exitCode=1;});
