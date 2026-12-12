'use strict';
(function(root){
const DEFAULT_FALLBACK=Object.freeze(['text']);
const TERMINAL_STATUSES=new Set(['not-connected','disabled','unavailable','error']);
function copy(value){return value==null?value:JSON.parse(JSON.stringify(value));}
function makeTrace(step,details={}){return {step,...details};}
function createIntentEngine(options={}){
 const core=options.core||(typeof module!=='undefined'&&module.exports?require('./core'):root.SingulyarCore);
 const registry=options.adapterRegistry||(typeof module!=='undefined'&&module.exports?require('./adapters'):root.SingulyarAdapters);
 const transforms=Array.isArray(options.transformations)?options.transformations.slice():[];
 if(!core||!registry)throw new Error('SNG-INTENT-ENGINE/1 requires the existing core and adapter registry');
 function listAdapters(){return typeof registry.list==='function'?registry.list():[];}
 function getAdapter(id){return typeof registry.get==='function'?registry.get(id):listAdapters().find(x=>x.id===id)||null;}
 function transformFor(from,to,capabilities){
  if(from===to)return {id:'identity',transform:value=>value};
  return transforms.find(t=>t&&t.from===from&&t.to===to&&t.enabled===true&&typeof t.transform==='function'&&(!t.capabilityId||capabilities.transforms&&capabilities.transforms[t.capabilityId]===true))||null;
 }
 function resolve(input={}){
  const intent=input.intent;
  const errors=core.validateIntent(intent);
  if(errors.length)return {version:'SNG-INTENT-ENGINE/1',status:'blocked',reason:'invalid-intent',errors,trace:[makeTrace('validate-intent',{errors})]};
  const capabilities=input.capabilities||{};
  const preferences=input.preferences||{};
  const trace=[makeTrace('validate-intent',{valid:true,eventId:intent.eventId})];
  const source=intent.content.fromModality;
  const desired=intent.content.toModality;
  const excluded=new Set(Array.isArray(preferences.excludedModalities)?preferences.excludedModalities:[]);
  const preferred=Array.isArray(preferences.preferredModalities)?preferences.preferredModalities:[];
  const order=[desired,...preferred,...(preferences.allowTextFallback===false?[]:DEFAULT_FALLBACK)];
  const modalities=[...new Set(order)].filter(m=>core.MODALITIES.includes(m)&&!excluded.has(m));
  const runtimeAdapters=capabilities.adapters||{};
  const availableModalities=capabilities.modalities||{};
  const choices=Array.isArray(input.choices)?input.choices:[];
  const ranked=core.rankChoices(intent,choices,input.context||{});
  trace.push(makeTrace('rank-choices',{count:ranked.length,choiceIds:ranked.map(c=>c.id||null)}));
  const adapters=listAdapters();
  for(const modality of modalities){
   if(availableModalities[modality]!==true){trace.push(makeTrace('skip-modality',{modality,reason:'capability-not-confirmed'}));continue;}
   const conversion=transformFor(source,modality,capabilities);
   if(!conversion){trace.push(makeTrace('skip-modality',{modality,reason:'transformation-unavailable',from:source,to:modality}));continue;}
   for(const choice of ranked){
    const adapterId=choice.adapterId||choice.capabilityId;
    const adapter=adapters.find(a=>a.id===adapterId)||getAdapter(adapterId);
    if(!adapter){trace.push(makeTrace('skip-choice',{choiceId:choice.id||null,reason:'adapter-not-registered'}));continue;}
    const state=runtimeAdapters[adapter.id]||{};
    const status=state.status||adapter.status;
    const enabled=state.enabled===undefined?adapter.enabled===true:state.enabled===true;
    if(!enabled||TERMINAL_STATUSES.has(status)||status==='not-connected'||status==='capability-check-required'&&state.capabilityConfirmed!==true){
     trace.push(makeTrace('skip-adapter',{adapterId:adapter.id,status,reason:'adapter-not-available'}));continue;
    }
    if(!Array.isArray(adapter.supportedIntents)||!adapter.supportedIntents.includes(intent.intent)){trace.push(makeTrace('skip-adapter',{adapterId:adapter.id,reason:'intent-not-supported'}));continue;}
    if(!Array.isArray(adapter.supportedFrom)||!adapter.supportedFrom.includes(source)||!Array.isArray(adapter.supportedTo)||!adapter.supportedTo.includes(modality)){trace.push(makeTrace('skip-adapter',{adapterId:adapter.id,reason:'modality-not-supported',source,modality}));continue;}
    if(adapter.transport===true&&(status!=='connected'||state.connected!==true&&state.status!=='connected')){trace.push(makeTrace('skip-adapter',{adapterId:adapter.id,reason:'transport-not-connected'}));continue;}
    const transformed=conversion.transform(intent.content.text,{intent:copy(intent),from:source,to:modality});
    if(typeof transformed!=='string'&&(!transformed||typeof transformed!=='object')){trace.push(makeTrace('skip-transformation',{transformId:conversion.id,reason:'invalid-output'}));continue;}
    const representation={modality,content:transformed,transformId:conversion.id,sourceModality:source};
    trace.push(makeTrace('selected-route',{choiceId:choice.id||null,adapterId:adapter.id,modality,transformId:conversion.id,transport:adapter.transport===true}));
    return {version:'SNG-INTENT-ENGINE/1',status:'ready',intentId:intent.eventId,intent:copy(intent),recipient:intent.recipient,representation,choice:copy(choice),adapterId:adapter.id,delivery:'not-started',trace};
   }
  }
  trace.push(makeTrace('fallback-local-draft',{reason:'no-eligible-route'}));
  const draft=getAdapter('local-draft');
  const textAvailable=availableModalities.text===true&&!excluded.has('text');
  if(draft&&textAvailable&&draft.supportedIntents.includes(intent.intent)&&draft.supportedFrom.includes(source)&&draft.supportedTo.includes('text')){
   const conversion=transformFor(source,'text',capabilities);
   if(conversion){return {version:'SNG-INTENT-ENGINE/1',status:'draft',intentId:intent.eventId,intent:copy(intent),recipient:intent.recipient,representation:{modality:'text',content:conversion.transform(intent.content.text,{intent:copy(intent),from:source,to:'text'}),transformId:conversion.id,sourceModality:source},choice:null,adapterId:'local-draft',delivery:'not-started',trace};}
  }
  return {version:'SNG-INTENT-ENGINE/1',status:'blocked',reason:'no-permitted-representation-or-route',intentId:intent.eventId,trace};
 }
 async function execute(plan,input={}){
  if(!plan||plan.version!=='SNG-INTENT-ENGINE/1'||plan.status!=='ready')return {status:'blocked',reason:'plan-not-executable'};
  const intent=input.intent||plan.intent;
  if(intent.eventId!==plan.intentId||intent.recipient!==plan.recipient||JSON.stringify(intent)!==JSON.stringify(plan.intent))return {status:'blocked',reason:'intent-or-recipient-changed'};
  const adapter=input.adapter||getAdapter(plan.adapterId);
  if(!adapter||adapter.id!==plan.adapterId)return {status:'blocked',reason:'planned-adapter-mismatch'};
  if(!Array.isArray(adapter.supportedIntents)||!adapter.supportedIntents.includes(intent.intent)||!Array.isArray(adapter.supportedFrom)||!adapter.supportedFrom.includes(intent.content.fromModality)||!Array.isArray(adapter.supportedTo)||!adapter.supportedTo.includes(plan.representation.modality))return {status:'blocked',reason:'adapter-capability-changed'};
  if(!core.canDeliver(intent,adapter))return {status:'blocked',reason:'consent-or-adapter-preflight-failed'};
  const result=await adapter.send({intent:copy(intent),representation:copy(plan.representation),choice:copy(plan.choice)});
  if(result&&result.status==='delivered'&&result.receipt)return {status:'delivered',receipt:result.receipt,providerResult:result};
  if(result&&['accepted','queued','sent-to-provider'].includes(result.status))return {status:'sent-to-provider',providerResult:result};
  return {status:'unknown',providerResult:result};
 }
 return Object.freeze({resolve,execute});
}
const api={VERSION:'SNG-INTENT-ENGINE/1',createIntentEngine};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
root.SingulyarIntentEngine=api;
})(typeof globalThis!=='undefined'?globalThis:this);
