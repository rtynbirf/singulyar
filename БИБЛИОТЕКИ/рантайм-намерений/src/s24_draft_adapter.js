/* S24 draft capability adapter. Browser-local only; never sends a message. */
(function(root){
  'use strict';
  const VERSION='0.1.0';
  const CAPABILITY=Object.freeze({
    id:'singulyar.s24.mail.draft.v1',
    door_id:'s24',
    operation:'prepare_local_draft',
    risk_class:'low',
    side_effect:'local draft write only',
    forbidden_actions:['send','network-dispatch','identity-create']
  });

  function describe(){
    return {adapter:'S24DraftAdapter',version:VERSION,capability:CAPABILITY,
      contract:'Prepare a local draft only; never send or create identity'};
  }

  function probe(){
    const K=root.K24, d=root.document;
    const missing=[];
    if(!K || typeof K.я!=='function') missing.push('K24.я');
    if(!K || typeof K.письма!=='function') missing.push('K24.письма');
    for(const id of ['btnНаписать','btnЧерновик','полеКому','полеТема','полеТекст','btnОтправить']){
      if(!d || !d.getElementById(id)) missing.push('#'+id);
    }
    return {status:missing.length?'UNAVAILABLE':'READY',capability_id:CAPABILITY.id,
      readback:!!(K && typeof K.письма==='function'),identity_required:true,
      send_control_present:!!(d && d.getElementById('btnОтправить')),
      missing};
  }

  function health(){
    const p=probe();
    return {status:p.status,adapter:'S24DraftAdapter',version:VERSION,capability_id:CAPABILITY.id};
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

  async function prepareDraft(input,options={}){
    const p=probe();
    if(p.status!=='READY') return {status:'UNAVAILABLE',missing:p.missing};
    const K=root.K24;
    let identity=null;
    try{identity=K.я();}catch(_){}
    if(!identity) return {status:'NEEDS_IDENTITY',
      reason:'S24 requires an existing local identity; adapter will not create one',
      side_effects:[]};
    const to=String(input && input.to || '').trim();
    const subject=String(input && input.subject || '').trim();
    const body=String(input && input.body || '');
    if(!to || !subject || !body.trim()) return {status:'REJECTED',reason:'to, subject and body are required'};
    const d=root.document;
    const open=d.getElementById('btnНаписать');
    const toField=d.getElementById('полеКому');
    const subjectField=d.getElementById('полеТема');
    const bodyField=d.getElementById('полеТекст');
    const save=d.getElementById('btnЧерновик');
    open.click();
    toField.value=to; subjectField.value=subject; bodyField.value=body;
    for(const field of [toField,subjectField,bodyField]){
      field.dispatchEvent(new root.Event('input',{bubbles:true}));
      field.dispatchEvent(new root.Event('change',{bubbles:true}));
    }
    save.click();
    const saved=await waitFor(()=>{
      const drafts=K.письма();
      return drafts.find(m=>m.папка==='черновики' && m.тема===subject &&
        Array.isArray(m.кому) && m.кому.some(x=>String(x).toLowerCase()===to.toLowerCase()));
    },options.timeoutMs||5000);
    if(!saved) return {status:'UNKNOWN',reason:'draft save was not confirmed by K24 readback',
      side_effects:['compose fields were populated','draft save control was clicked']};
    return {status:'DRAFT_CONFIRMED',capability_id:CAPABILITY.id,
      draft:{id:saved.id,folder:saved.папка,to:saved.кому,subject:saved.тема},
      side_effects:['local draft stored'],forbidden_actions_not_used:['send','network-dispatch','identity-create']};
  }

  const api=Object.freeze({VERSION,CAPABILITY,describe,probe,health,prepareDraft});
  root.S24_DRAFT_ADAPTER=api;
  root.SNG_DOOR_ADAPTERS = root.SNG_DOOR_ADAPTERS || Object.create(null);
  root.SNG_DOOR_ADAPTERS[CAPABILITY.door_id] = api;
  if(typeof module!=='undefined' && module.exports) module.exports=api;
})(typeof globalThis!=='undefined'?globalThis:this);
