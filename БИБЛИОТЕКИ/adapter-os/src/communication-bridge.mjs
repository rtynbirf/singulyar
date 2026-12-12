/* Adapter OS ↔ SNG-COMM bridge.
 * Uses the existing live AdapterRegistry; never fabricates READY from a manifest.
 * This bridge plans local representation/capture paths. It is not a network transport.
 */
import {
  перечислитьМаршруты,
  планироватьСообщение,
  авторизоватьМаршрут,
  исполнитьМаршрут
} from '../../ткань/маршруты.mjs';

export const COMM_ADAPTER_EDGES = Object.freeze({
  'output.tts': Object.freeze({from:'text',to:'speech'}),
  'output.vibration': Object.freeze({from:'text',to:'tactile'}),
  'output.braille': Object.freeze({from:'text',to:'braille'}),
  'input.browser-speech': Object.freeze({from:'speech',to:'text'}),
  'input.camera': Object.freeze({from:'camera',to:'image'}),
  'input.microphone': Object.freeze({from:'microphone',to:'audio'}),
  'input.ocr': Object.freeze({from:'image',to:'text'}),
  'input.whisper-local': Object.freeze({from:'audio',to:'text'}),
  'input.gaze': Object.freeze({from:'camera',to:'pointer'})
});

function privacyClass(value) {
  if (['local','device','local-if-used'].includes(value)) return 'local';
  if (value === 'trusted-edge' || value === 'cloud') return value;
  return 'UNKNOWN';
}
function readStatus(adapter) {
  try {
    const value = adapter && typeof adapter.status === 'function' ? adapter.status() : null;
    return value && typeof value === 'object' ? value : {state:'UNKNOWN',privacy:'UNKNOWN'};
  } catch {
    return {state:'UNKNOWN',privacy:'UNKNOWN'};
  }
}

export function createCommunicationBridge({registry,verifyAdapterTrust,adapterTrustProvider,adapterManifestStore,resolveAdapterTrustEvidence,resolveAdapterPolicy,consentAuthority}={}) {
  if (!registry || typeof registry.get !== 'function') throw new TypeError('AdapterRegistry с методом get обязателен');
  if (typeof verifyAdapterTrust !== 'function' && !adapterTrustProvider) throw new TypeError('verifyAdapterTrust или adapterTrustProvider обязателен');
  if(adapterManifestStore){
    if(typeof adapterManifestStore.resolveTrustEvidence!=='function'||typeof adapterManifestStore.resolvePolicy!=='function')
      throw new TypeError('adapterManifestStore must expose resolveTrustEvidence and resolvePolicy');
    resolveAdapterTrustEvidence ||= adapterManifestStore.resolveTrustEvidence;
    resolveAdapterPolicy ||= adapterManifestStore.resolvePolicy;
  }
  if (adapterTrustProvider && (typeof adapterTrustProvider.verify!=='function'||typeof resolveAdapterTrustEvidence!=='function'||typeof resolveAdapterPolicy!=='function'))
    throw new TypeError('adapterTrustProvider requires a manifest store or explicit evidence/policy resolvers');
  if (consentAuthority && (typeof consentAuthority.get!=='function'||typeof consentAuthority.authorizeAndRunMany!=='function'))
    throw new TypeError('consentAuthority должен предоставлять get и authorizeAndRunMany');

  const trustCache=new Map();
  const policyCache=new Map();
  const trusted = (adapter,id) => {
    const cached=trustCache.get(id);
    if(adapterTrustProvider) {
      if(!cached||cached.status!=='verified'||cached.trusted!==true) return false;
      const policy=policyCache.get(id);
      return !!policy && typeof policy.manifestDigest==='string' && policy.manifestDigest===cached.manifestDigest;
    }
    try { return !!adapter && typeof verifyAdapterTrust==='function' && verifyAdapterTrust(adapter,id)===true; } catch { return false; }
  };

  async function refreshTrust() {
    if(!adapterTrustProvider) return {checked:0,verified:0,failed:0};
    let checked=0,verified=0,failed=0;
    for(const id of Object.keys(COMM_ADAPTER_EDGES)) {
      const adapter=registry.get(id);
      if(!adapter){trustCache.set(id,{status:'unknown',trusted:false,reason:'adapter absent'});continue;}
      checked++;
      try {
        const evidence=await resolveAdapterTrustEvidence(adapter,id);
        const result=await adapterTrustProvider.verify({...evidence,adapterId:id});
        if(result?.status==='verified'&&result.trusted===true&&result.manifestDigest===evidence.manifestDigest){
          const policy=await resolveAdapterPolicy(adapter,id);
          if(!policy||policy.manifestDigest!==result.manifestDigest) throw new Error('EHC_ADAPTER_POLICY_DIGEST_MISMATCH');
          trustCache.set(id,result); policyCache.set(id,Object.freeze({...policy})); verified++;
        }else{trustCache.set(id,result||{status:'unknown',trusted:false});policyCache.delete(id);failed++;}
      } catch(error) {
        trustCache.set(id,{status:'unknown',trusted:false,reason:String(error?.message||error)});
        policyCache.delete(id); failed++;
      }
    }
    return {checked,verified,failed};
  }

  function snapshot() {
    const edges = [];
    const adapters = {};
    for (const [id, modality] of Object.entries(COMM_ADAPTER_EDGES)) {
      const adapter = registry.get(id);
      const status = readStatus(adapter);
      const state = typeof status.state === 'string' ? status.state : 'UNKNOWN';
      const privacy = privacyClass(status.privacy);
      const trustResult=trustCache.get(id);
      let policy={};
      if(adapterTrustProvider) policy=policyCache.get(id)||{};
      else { try { policy=typeof resolveAdapterPolicy==='function'?(resolveAdapterPolicy(adapter,id)||{}):{}; } catch { policy={}; } }
      const policyBound=!adapterTrustProvider || (typeof policy.manifestDigest==='string' && policy.manifestDigest===trustResult?.manifestDigest);
      const isTrusted=trusted(adapter,id)&&policyBound;
      const available = !!adapter && state !== 'UNAVAILABLE';
      const runtime = {
        status: state,
        trustState: isTrusted ? (trustResult?.status==='verified'?'verified':'bundled') : 'UNKNOWN',
        privacyClass: privacy,
        available,
        capabilityConfirmed: state === 'BROWSER_DEPENDENT' && !!adapter,
        ...(trustResult?.manifestDigest?{manifestDigest:trustResult.manifestDigest}:{})
      };
      adapters[id] = runtime;
      edges.push({
        id, ...modality, adapterId:id, status:state,
        trustState:runtime.trustState, privacyClass:privacy,
        available,
        languages:Array.isArray(policy.languages)?policy.languages:[],
        loses:Array.isArray(policy.loses)?policy.loses:[],
        ...(Array.isArray(policy.consent)?{consent:policy.consent}:{}),
        ...(Number.isFinite(policy.latencyP50Ms)?{latencyP50Ms:policy.latencyP50Ms}:{}),
        ...(Number.isFinite(policy.latencyP95Ms)?{latencyP95Ms:policy.latencyP95Ms}:{}),
        ...(Number.isFinite(policy.cost)?{cost:policy.cost}:{}),
        ...(Number.isFinite(policy.accuracyEstimate)?{accuracyEstimate:policy.accuracyEstimate}:{}),
        ...(trustResult?.manifestDigest?{manifestDigest:trustResult.manifestDigest}:{})
      });
    }
    return Object.freeze({edges:Object.freeze(edges),runtime:Object.freeze({adapters:Object.freeze(adapters)})});
  }

  function plan(input={}) {
    const current = snapshot();
    return перечислитьМаршруты({...input,edges:current.edges,runtime:current.runtime});
  }

  async function planMessage(input={}) {
    await refreshTrust();
    const current = snapshot();
    return планироватьСообщение({...input,edges:current.edges,runtime:current.runtime});
  }

  function getAdapterState(id) {
    const adapter = registry.get(id);
    const status = readStatus(adapter);
    const state = typeof status.state === 'string' ? status.state : 'UNKNOWN';
    const trustResult=trustCache.get(id);
    return {
      status:state,
      trustState:trusted(adapter,id) ? (trustResult?.status==='verified'?'verified':'bundled') : 'UNKNOWN',
      privacyClass:privacyClass(status.privacy),
      available:!!adapter && state !== 'UNAVAILABLE',
      capabilityConfirmed:state === 'BROWSER_DEPENDENT' && !!adapter,
      ...(trustResult?.manifestDigest?{manifestDigest:trustResult.manifestDigest}:{})
    };
  }

  function consentContext(context={}) {
    if(!consentAuthority) return context;
    return {
      ...context,
      consentStore:{
        async hasActiveConsent(subject,scope,purpose,recipient,now) {
          if(typeof context.consentResource!=='string'||!context.consentResource) return false;
          const records=await consentAuthority.get(subject,recipient,purpose,context.consentResource,[scope]);
          return records.length>0;
        }
      }
    };
  }

  async function authorize(route,context={}) {
    await refreshTrust();
    return авторизоватьМаршрут(route,{
      ...consentContext(context),
      getAdapterState:async id=>getAdapterState(id)
    });
  }

  async function execute(route,context={},executor) {
    await refreshTrust();
    const guardedContext={
      ...consentContext(context),
      getAdapterState:async id=>getAdapterState(id)
    };
    if(!consentAuthority || !Array.isArray(route?.requiredConsents) || route.requiredConsents.length===0)
      return исполнитьМаршрут(route,guardedContext,executor);
    if(typeof context.consentResource!=='string'||!context.consentResource)
      return {status:'blocked',reason:'durable consentResource is required for EHC-120 execution guard'};
    const grouped=new Map();
    for(const r of route.requiredConsents) {
      const subject=r.party==='self'?context.senderId:context.counterpartyId;
      const recipient=r.party==='self'?context.recipientId:context.senderId;
      if(!subject||!recipient) return {status:'blocked',reason:'consent subject/recipient missing'};
      const key=subject+'\0'+recipient+'\0'+route.purpose;
      if(!grouped.has(key)) grouped.set(key,{subjectId:subject,recipientId:recipient,purpose:route.purpose,resource:context.consentResource,scopes:[]});
      grouped.get(key).scopes.push(r.scope);
    }
    const queries=[...grouped.values()].map(q=>({...q,scopes:[...new Set(q.scopes)].sort()}));
    return consentAuthority.authorizeAndRunMany(queries,async evidence=>{
      const result=await исполнитьМаршрут(route,guardedContext,executor);
      return result;
    }).catch(error=>({status:'blocked',reason:String(error?.message||error)}));
  }

  return Object.freeze({snapshot,plan,planMessage,authorize,execute,getAdapterState,refreshTrust});
}
