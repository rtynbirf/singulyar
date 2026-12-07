/* S20 local phonetic adapter. It romanizes text; it never translates or plays audio. */
(function(root){
  'use strict';
  const VERSION='0.1.0';
  const CAPABILITY=Object.freeze({
    id:'singulyar.s20.phonetics.romanize.v1',
    door_id:'s20',
    operation:'romanize_local',
    risk_class:'low',
    side_effect:'local text transformation only',
    forbidden_actions:['translation','tts_playback','network-dispatch']
  });

  function describe(){
    return {adapter:'S20PhoneticsAdapter',version:VERSION,capability:CAPABILITY,
      contract:'Local phonetic romanization only; no translation and no audio playback'};
  }

  function probe(){
    const api=root.S20_API, d=root.document;
    const missing=[];
    if(!api || typeof api.romanize!=='function') missing.push('window.S20_API.romanize');
    if(!api || typeof api.chips!=='function') missing.push('window.S20_API.chips');
    for(const id of ['txtIn','btnRoma','btnSpeak','chips','status']){
      if(!d || !d.getElementById(id)) missing.push('#'+id);
    }
    const ready=!!(api && typeof api.ready==='function' && api.ready());
    return {status:missing.length?'UNAVAILABLE':(ready?'READY':'LOADING'),
      capability_id:CAPABILITY.id,local_only:true,tts_playback:false,missing};
  }

  function waitFor(check,timeoutMs){
    const start=Date.now();
    return new Promise(resolve=>{
      (function tick(){
        let value=false;
        try{value=check();}catch(_){}
        if(value){resolve(value);return;}
        if(Date.now()-start>=timeoutMs){resolve(false);return;}
        setTimeout(tick,40);
      })();
    });
  }

  async function romanize(input,options={}){
    const api=root.S20_API, d=root.document;
    const p=probe();
    if(p.status==='UNAVAILABLE') return {status:'UNAVAILABLE',missing:p.missing};
    const ready=await waitFor(()=>api.ready(),options.timeoutMs||8000);
    if(!ready) return {status:'UNKNOWN',reason:'local any-ascii bundle did not become ready'};
    const text=String(input && input.text || '');
    if(!text.trim()) return {status:'REJECTED',reason:'text is required'};
    const field=d.getElementById('txtIn');
    const run=d.getElementById('btnRoma');
    field.value=text;
    field.dispatchEvent(new root.Event('input',{bubbles:true}));
    run.click();
    const uiReady=await waitFor(()=>{
      const chips=d.getElementById('chips');
      return chips && !chips.hidden && chips.children.length>0;
    },options.timeoutMs||5000);
    const result=api.romanize(text);
    const chips=api.chips(text);
    if(!uiReady || !result || !Array.isArray(chips) || !chips.length){
      return {status:'UNKNOWN',reason:'S20 UI or local romanization did not produce a readback'};
    }
    const status=d.getElementById('status');
    return {status:'ROMANIZATION_CONFIRMED',capability_id:CAPABILITY.id,
      input:text,romanized:result,
      syllables:chips.map(x=>({original:x.о,romanized:x.р})),
      language:api.language(text),
      ui_status:status ? status.textContent : '',
      tts_played:false,network_dispatch:false};
  }

  const api=Object.freeze({VERSION,CAPABILITY,describe,probe,romanize});
  root.S20_PHONETICS_ADAPTER=api;
  root.SNG_DOOR_ADAPTERS = root.SNG_DOOR_ADAPTERS || Object.create(null);
  root.SNG_DOOR_ADAPTERS[CAPABILITY.door_id] = api;
  if(typeof module!=='undefined' && module.exports) module.exports=api;
})(typeof globalThis!=='undefined'?globalThis:this);
