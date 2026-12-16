/* EHC orchestration over SNG-MSG/1. This is planning/authorization, not transport. */
export const ВЕРСИЯ_ПЛАНА = 'SNG-COMM-PLAN/0.1';
export const СТАТУСЫ_МАРШРУТА = Object.freeze(['within_policy','needs_consent','outside_preferences','unavailable']);
const PRIVACY = { local:0, 'trusted-edge':1, cloud:2 };
const TRUST = new Set(['bundled','verified']);
// Only route objects emitted by this module instance can cross the authorization gate.
// Serialized or caller-constructed plans must be re-planned from trusted manifests.
const TRUSTED_ROUTES = new WeakSet();
const READY = new Set(['READY','ready','available','готово','живое']);
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
const isNum = x => typeof x === 'number' && Number.isFinite(x);
const iso = x => typeof x === 'string' && Number.isFinite(Date.parse(x)) && new Date(x).toISOString() === x;
const uniq = xs => [...new Set(xs)];
const freeze = x => { if (x && typeof x === 'object' && !Object.isFrozen(x)) { Object.freeze(x); Object.keys(x).forEach(k => freeze(x[k])); } return x; };

function edgeOf(raw, index) {
  if (!isObj(raw) || !['id','from','to','adapterId'].every(k => typeof raw[k] === 'string' && raw[k])) return { error:`edge[${index}]: нужны id/from/to/adapterId` };
  if (raw.from === raw.to) return { error:`edge[${index}]: петля запрещена` };
  const errors = [];
  for (const k of ['revoked','available']) if (raw[k] != null && typeof raw[k] !== 'boolean') errors.push(`${k} должен быть boolean`);
  for (const k of ['latencyP50Ms','latencyP95Ms','cost']) if (raw[k] != null && (!isNum(raw[k]) || raw[k] < 0)) errors.push(`${k} некорректен`);
  if (raw.accuracyEstimate != null && (!isNum(raw.accuracyEstimate) || raw.accuracyEstimate < 0 || raw.accuracyEstimate > 1)) errors.push('accuracyEstimate некорректен');
  if (raw.manifestDigest != null && (typeof raw.manifestDigest !== 'string' || !/^(?:sha256:)?[0-9a-f]{64}$/i.test(raw.manifestDigest))) errors.push('manifestDigest должен быть SHA-256 hex');
  if (raw.languages != null && (!Array.isArray(raw.languages) || raw.languages.some(x => typeof x !== 'string'))) errors.push('languages некорректен');
  if (raw.loses != null && (!Array.isArray(raw.loses) || raw.loses.some(x => typeof x !== 'string'))) errors.push('loses некорректен');
  if (raw.consent != null && (!Array.isArray(raw.consent) || raw.consent.some(x => !isObj(x) || !['self','counterparty'].includes(x.party) || typeof x.scope !== 'string' || !x.scope))) errors.push('consent некорректен');
  return { edge:{ index, id:raw.id, from:raw.from, to:raw.to, adapterId:raw.adapterId,
    status:typeof raw.status === 'string' ? raw.status : 'UNKNOWN', trustState:typeof raw.trustState === 'string' ? raw.trustState : 'UNKNOWN',
    privacyClass:typeof raw.privacyClass === 'string' ? raw.privacyClass : 'UNKNOWN', manifestDigest:raw.manifestDigest || null,
    revoked:raw.revoked === true, available:raw.available !== false, errors,
    latencyP50Ms:isNum(raw.latencyP50Ms) && raw.latencyP50Ms >= 0 ? raw.latencyP50Ms : null,
    latencyP95Ms:isNum(raw.latencyP95Ms) && raw.latencyP95Ms >= 0 ? raw.latencyP95Ms : null,
    accuracyEstimate:isNum(raw.accuracyEstimate) && raw.accuracyEstimate >= 0 && raw.accuracyEstimate <= 1 ? raw.accuracyEstimate : null,
    cost:isNum(raw.cost) && raw.cost >= 0 ? raw.cost : null,
    languages:Array.isArray(raw.languages) ? raw.languages : [], loses:Array.isArray(raw.loses) ? raw.loses : [],
    consent:Array.isArray(raw.consent) && !errors.some(x => x.startsWith('consent')) ? raw.consent : []
  }};
}
function consentList(edges, ctx) {
  const out = new Map();
  for (const e of edges) {
    for (const c of e.consent) {
      const subject = c.party === 'self' ? ctx.senderId : ctx.counterpartyId;
      const recipient = c.party === 'self' ? ctx.recipientId : ctx.senderId;
      out.set(`${c.party}:${c.scope}`, { party:c.party, scope:c.scope, subject, recipient });
    }
    if (e.privacyClass === 'cloud') out.set('self:cloud-processing', { party:'self', scope:'cloud-processing', subject:ctx.senderId, recipient:ctx.recipientId });
  }
  return [...out.values()];
}
function consentActive(records, req, ctx) {
  const latest = new Map();
  for (const r of Array.isArray(records) ? records : []) if (isObj(r) && typeof r.id === 'string') {
    const old = latest.get(r.id); if (!old || Number(r.version || 0) >= Number(old.version || 0)) latest.set(r.id,r);
  }
  return [...latest.values()].some(r => {
    const scopes = Array.isArray(r.scope) ? r.scope : Array.isArray(r.scopes) ? r.scopes : [];
    const granted = r.grantedAt || r.granted_at, expires = r.expiresAt || r.expires_at, revoked = r.revokedAt || r.revoked_at;
    return r.subject === req.subject && scopes.includes(req.scope) && (r.purpose === '*' || r.purpose === ctx.purpose) &&
      (r.recipient == null || r.recipient === '*' || r.recipient === req.recipient) && iso(granted) && Date.parse(granted) <= Date.parse(ctx.now) &&
      (expires == null || (iso(expires) && Date.parse(expires) > Date.parse(ctx.now))) &&
      (revoked == null || (iso(revoked) && Date.parse(revoked) > Date.parse(ctx.now)));
  });
}
function evaluate(path, ctx, prefs, runtime, records, calibrateRoute) {
  const reasons = [], technical = [], permissions = [];
  for (const e of path) {
    const hasLive = isObj(runtime.adapters) && Object.hasOwn(runtime.adapters,e.adapterId);
    const liveValue = hasLive ? runtime.adapters[e.adapterId] : {};
    const live = isObj(liveValue) ? liveValue : {};
    if (hasLive && !isObj(liveValue)) technical.push(`runtime state адаптера ${e.adapterId} некорректен`);
    const status = live.status || e.status, trust = live.trustState || e.trustState;
    if (e.errors.length) technical.push(...e.errors.map(x => `ошибка манифеста ${e.id}: ${x}`));
    if (!Object.hasOwn(PRIVACY,e.privacyClass)) technical.push(`неизвестная приватность ${e.id}`);
    if (e.revoked || live.revoked === true) technical.push(`адаптер ${e.adapterId} отозван`);
    if (!TRUST.has(trust)) technical.push(`адаптер ${e.adapterId} не доверен`);
    if (!e.available || live.available === false) technical.push(`адаптер ${e.adapterId} недоступен`);
    if (status === 'PERMISSION_REQUIRED') permissions.push(e.adapterId);
    else if (status === 'BROWSER_DEPENDENT' && live.capabilityConfirmed !== true) technical.push(`не подтверждена возможность браузера ${e.adapterId}`);
    else if (!READY.has(status) && !(status === 'BROWSER_DEPENDENT' && live.capabilityConfirmed === true)) technical.push(`состояние ${e.adapterId}: ${status}`);
    if (ctx.language && e.languages.length && !e.languages.includes(ctx.language)) technical.push(`язык ${ctx.language} не поддержан ${e.adapterId}`);
  }
  reasons.push(...technical);
  const privacyClass = path.some(e => !Object.hasOwn(PRIVACY,e.privacyClass)) ? 'UNKNOWN' : path.reduce((w,e) => PRIVACY[e.privacyClass] > PRIVACY[w] ? e.privacyClass : w,'local');
  const latencyP50SumMs = path.every(e => isNum(e.latencyP50Ms)) ? path.reduce((n,e)=>n+e.latencyP50Ms,0) : null;
  const latencyP95SumMs = path.every(e => isNum(e.latencyP95Ms)) ? path.reduce((n,e)=>n+e.latencyP95Ms,0) : null;
  const cost = path.every(e => isNum(e.cost)) ? path.reduce((n,e)=>n+e.cost,0) : null;
  const accuracy = path.every(e => isNum(e.accuracyEstimate)) ? Math.min(...path.map(e=>e.accuracyEstimate)) : null;
  let confidenceEstimate = accuracy, confidenceModel = accuracy == null ? 'unknown' : 'uncalibrated-bottleneck-estimate';
  if (typeof calibrateRoute === 'function') {
    const c = calibrateRoute({ edgeIds:path.map(e=>e.id), accuracyEstimate:accuracy, latencyP50SumMs, latencyP95SumMs, cost, privacyClass });
    if (isObj(c) && isNum(c.value) && c.value >= 0 && c.value <= 1 && c.modelId && c.validated === true && typeof c.validationRef === 'string' && c.validationRef) {
      confidenceEstimate = c.value; confidenceModel = `externally-validated-route-calibrator:${c.modelId}`;
    } else if (c != null) reasons.push('калибратор без проверяемой валидации не принят');
  }
  let outsidePreferences = false;
  if (Array.isArray(prefs.allowedPrivacy) && !prefs.allowedPrivacy.includes(privacyClass)) { outsidePreferences = true; reasons.push(`приватность ${privacyClass} вне предпочтений`); }
  if (isNum(prefs.maxLatencyBudgetMs) && (latencyP95SumMs == null || latencyP95SumMs > prefs.maxLatencyBudgetMs)) { outsidePreferences = true; reasons.push('сумма per-edge p95 неизвестна или выше бюджета'); }
  if (isNum(prefs.minConfidence) && (confidenceEstimate == null || confidenceEstimate < prefs.minConfidence)) { outsidePreferences = true; reasons.push('достоверность неизвестна или ниже предпочтения'); }
  if (isNum(prefs.maxCost) && (cost == null || cost > prefs.maxCost)) { outsidePreferences = true; reasons.push('стоимость неизвестна или выше предпочтения'); }
  const requiredConsents = consentList(path,ctx);
  const missingConsents = requiredConsents.filter(r => !consentActive(records,r,ctx));
  if (missingConsents.length) reasons.push('требуется согласие: '+missingConsents.map(x=>`${x.party}/${x.scope}`).join(', '));
  if (permissions.length) reasons.push('требуется разрешение устройства: '+uniq(permissions).join(', '));
  const status = technical.length ? 'unavailable' : (missingConsents.length || permissions.length) ? 'needs_consent' : outsidePreferences ? 'outside_preferences' : 'within_policy';
  return { id:'route:'+path.map(e=>encodeURIComponent(e.id)+'@'+e.index).join('>'), status, reasons:uniq(reasons), outsidePreferences,
    requiresExplicitChoice:outsidePreferences, senderId:ctx.senderId, recipientId:ctx.recipientId, counterpartyId:ctx.counterpartyId, purpose:ctx.purpose,
    path:[path[0].from,...path.map(e=>e.to)], edgeIds:path.map(e=>e.id), adapterIds:uniq(path.map(e=>e.adapterId)),
    adapterRequirements:path.map(e=>({id:e.adapterId,privacyClass:e.privacyClass,...(e.manifestDigest?{manifestDigest:e.manifestDigest}:{})})), requiredPermissions:uniq(permissions), requiredConsents, missingConsents,
    metrics:{latencyP50SumMs,latencyP95SumMs,latencyAggregation:'sum-of-per-edge-quantiles-not-end-to-end-quantile',cost,confidenceEstimate,confidenceModel,privacyClass},
    fidelity:{status:'NOT_ASSESSED',knownLosses:uniq(path.flatMap(e=>e.loses)).sort(),note:'Пустой список известных потерь не доказывает сохранение намерения.'}
  };
}

export function перечислитьМаршруты(input={}) {
  const {source,target}=input;
  if (typeof source!=='string'||!source||typeof target!=='string'||!target||source===target) throw new TypeError('source/target должны быть разными непустыми модальностями');
  if (input.message && (input.message.protocol !== 'SNG-MSG/1' || typeof input.message.id !== 'string' || !input.message.id)) throw new TypeError('messageRef допускает только валидный идентификатор SNG-MSG/1');
  const prefs=input.preferences||{}, maxHops=Number.isInteger(prefs.maxHops)&&prefs.maxHops>0?prefs.maxHops:6, maxRoutes=Number.isInteger(prefs.maxRoutes)&&prefs.maxRoutes>0?prefs.maxRoutes:512;
  const diagnostics=[], edges=[];
  (Array.isArray(input.edges)?input.edges:[]).forEach((raw,i)=>{const n=edgeOf(raw,i); if(n.error) diagnostics.push({index:i,status:'unavailable',reason:n.error}); else edges.push(n.edge);});
  const counts=new Map(); for(const e of edges) counts.set(e.id,(counts.get(e.id)||0)+1); for(const e of edges) if(counts.get(e.id)>1)e.errors.push(`дублируется edge id: ${e.id}`);
  const graph=new Map(); for(const e of edges){if(!graph.has(e.from))graph.set(e.from,[]);graph.get(e.from).push(e);} for(const list of graph.values())list.sort((a,b)=>a.id.localeCompare(b.id));
  const ctx={senderId:input.senderId,recipientId:input.recipientId,counterpartyId:input.counterpartyId||input.recipientId,purpose:input.purpose,language:input.language||null,now:input.now};
  if(typeof ctx.senderId!=='string'||!ctx.senderId.trim()||typeof ctx.recipientId!=='string'||!ctx.recipientId.trim()||typeof ctx.counterpartyId!=='string'||!ctx.counterpartyId.trim()||typeof ctx.purpose!=='string'||!ctx.purpose.trim()||!iso(ctx.now))throw new TypeError('senderId, recipientId, counterpartyId, purpose и ISO-8601 now обязательны');
  if(input.language!=null&&typeof input.language!=='string')throw new TypeError('language должен быть строкой');
  if(input.preferences!=null&&!isObj(input.preferences))throw new TypeError('preferences должен быть объектом');
  if(input.edges!=null&&!Array.isArray(input.edges))throw new TypeError('edges должен быть массивом');
  if(input.consentRecords!=null&&!Array.isArray(input.consentRecords))throw new TypeError('consentRecords должен быть массивом');
  if(prefs.allowedPrivacy!=null&&(!Array.isArray(prefs.allowedPrivacy)||prefs.allowedPrivacy.some(x=>!Object.hasOwn(PRIVACY,x))))throw new TypeError('allowedPrivacy содержит неизвестный privacy class');
  if(prefs.maxHops!=null&&(!Number.isInteger(prefs.maxHops)||prefs.maxHops<1))throw new TypeError('maxHops должен быть целым числом >= 1');
  if(prefs.maxRoutes!=null&&(!Number.isInteger(prefs.maxRoutes)||prefs.maxRoutes<1))throw new TypeError('maxRoutes должен быть целым числом >= 1');
  if(prefs.maxLatencyBudgetMs!=null&&(!isNum(prefs.maxLatencyBudgetMs)||prefs.maxLatencyBudgetMs<0))throw new TypeError('maxLatencyBudgetMs должен быть >= 0');
  if(prefs.maxCost!=null&&(!isNum(prefs.maxCost)||prefs.maxCost<0))throw new TypeError('maxCost должен быть >= 0');
  if(prefs.minConfidence!=null&&(!isNum(prefs.minConfidence)||prefs.minConfidence<0||prefs.minConfidence>1))throw new TypeError('minConfidence должен быть в диапазоне 0..1');
  const paths=[]; let routeLimit=false, hopLimit=false;
  function walk(node,seen,path){if(routeLimit)return;if(node===target&&path.length){if(paths.length<maxRoutes)paths.push(path);else routeLimit=true;return;}const next=(graph.get(node)||[]).filter(e=>!seen.has(e.to));if(path.length>=maxHops){if(next.length)hopLimit=true;return;}for(const e of next){walk(e.to,new Set([...seen,e.to]),[...path,e]);if(routeLimit)return;}}
  walk(source,new Set([source]),[]);
  const routes=paths.map(p=>evaluate(p,ctx,prefs,input.runtime||{},input.consentRecords||[],input.calibrateRoute));
  const order={within_policy:0,needs_consent:1,outside_preferences:2,unavailable:3};
  routes.sort((a,b)=>order[a.status]-order[b.status]||(a.metrics.latencyP95SumMs??Infinity)-(b.metrics.latencyP95SumMs??Infinity)||(a.metrics.cost??Infinity)-(b.metrics.cost??Infinity)||a.id.localeCompare(b.id));
  if(routeLimit)diagnostics.push({status:'truncated',reason:`maxRoutes=${maxRoutes}: перечисление остановлено`});
  if(hopLimit)diagnostics.push({status:'truncated',reason:`maxHops=${maxHops}: более длинные пути не перечислялись`});
  for (const route of routes) TRUSTED_ROUTES.add(route);
  return freeze({protocol:ВЕРСИЯ_ПЛАНА,source,target,purpose:ctx.purpose,messageRef:input.message?{protocol:input.message.protocol,id:input.message.id}:null,routes,diagnostics,truncated:routeLimit||hopLimit,constraints:{maxHops,maxRoutes},fidelityPolicy:'UNKNOWN_UNTIL_VERIFIED'});
}

export async function планироватьСообщение(input={}) {
  const {проверитьСообщениеСмысла}=await import('./сообщение.mjs');
  const checked=проверитьСообщениеСмысла(input.message);
  if(!checked.ok)throw new TypeError('SNG-MSG/1 не прошёл проверку: '+(checked.errors||[]).join('; '));
  return перечислитьМаршруты({...input,language:input.language||input.message.body.language||null});
}

export async function авторизоватьМаршрут(route,ctx={}) {
  const deny=reason=>({authorized:false,reason});
  if(!isObj(route)||!TRUSTED_ROUTES.has(route)||!СТАТУСЫ_МАРШРУТА.includes(route.status)||route.status==='unavailable')return deny('маршрут не создан доверенным планировщиком или технически недоступен');
  if(route.senderId!==ctx.senderId||route.recipientId!==ctx.recipientId||route.counterpartyId!==ctx.counterpartyId||route.purpose!==ctx.purpose||!iso(ctx.now))return deny('контекст не совпадает с планом');
  if(typeof ctx.getAdapterState!=='function')return deny('нет актуальной проверки адаптеров');
  for(const a of route.adapterRequirements||[]){let s;try{s=await ctx.getAdapterState(a.id);}catch{return deny(`не удалось проверить адаптер ${a.id}`);}if(!isObj(s)||s.revoked===true||s.available===false||!TRUST.has(s.trustState))return deny(`адаптер ${a.id} отозван, недоступен или не доверен`);if(s.privacyClass!=null&&s.privacyClass!==a.privacyClass)return deny(`приватность ${a.id} изменилась после планирования`);if(a.manifestDigest&&s.manifestDigest!==a.manifestDigest)return deny(`манифест адаптера ${a.id} изменился после планирования`);if(!READY.has(s.status)&&!(s.status==='BROWSER_DEPENDENT'&&s.capabilityConfirmed===true)&&!(s.status==='PERMISSION_REQUIRED'&&(route.requiredPermissions||[]).includes(a.id)))return deny(`адаптер ${a.id} сейчас недоступен`);}
  for(const id of route.requiredPermissions||[]){let ok=false;try{ok=typeof ctx.permissionGranted==='function'&&await ctx.permissionGranted(id)===true;}catch{ok=false;}if(!ok)return deny(`разрешение устройства не выдано: ${id}`);}
  const results=new Map();
  for(const r of route.requiredConsents||[]){const subject=r.party==='self'?ctx.senderId:ctx.counterpartyId, recipient=r.party==='self'?ctx.recipientId:ctx.senderId;if(!subject)return deny('не указан собеседник для согласия');if(r.subject!==subject||r.recipient!==recipient)return deny('субъект/получатель согласия изменился после планирования');let ok=false;if(ctx.consentStore&&typeof ctx.consentStore.hasActiveConsent==='function'){try{ok=await ctx.consentStore.hasActiveConsent(subject,r.scope,ctx.purpose,recipient,ctx.now)===true;}catch{ok=false;}}results.set(`${r.party}:${r.scope}`,ok);}
  const selfMissing=(route.requiredConsents||[]).some(r=>r.party==='self'&&!results.get(`${r.party}:${r.scope}`));
  const action=ctx.humanAction;let actionOK=false;
  if((route.requiresExplicitChoice||selfMissing)&&isObj(action)&&action.routeId===route.id&&action.actorId===ctx.senderId&&action.purpose===ctx.purpose&&action.recipientId===ctx.recipientId&&typeof ctx.verifyHumanAction==='function'){try{actionOK=await ctx.verifyHumanAction(action,{routeId:route.id,actorId:ctx.senderId,purpose:ctx.purpose,recipientId:ctx.recipientId,now:ctx.now})===true;}catch{actionOK=false;}}
  if(route.requiresExplicitChoice&&!actionOK)return deny('вне предпочтений: требуется проверяемое явное действие человека');
  for(const r of route.requiredConsents||[]){if(results.get(`${r.party}:${r.scope}`))continue;const ownOverride=r.party==='self'&&actionOK&&Array.isArray(action.scopes)&&action.scopes.includes(r.scope);if(!ownOverride)return deny(`нет действующего согласия ${r.party}/${r.scope}`);}
  return {authorized:true,routeId:route.id,checkedAt:ctx.now};
}

export async function исполнитьМаршрут(route,ctx,execute) {
  const permit=await авторизоватьМаршрут(route,ctx);if(!permit.authorized)return {status:'blocked',reason:permit.reason};
  if(typeof execute!=='function')return {status:'blocked',reason:'исполнитель не подключён'};
  let result;try{result=await execute(route);}catch(e){return {status:'unknown',reason:String(e?.message||e)};}
  if(result?.status==='delivered'&&result.receipt&&typeof ctx.verifyDeliveryReceipt==='function'){let valid=false;try{valid=await ctx.verifyDeliveryReceipt(result.receipt,route)===true;}catch{valid=false;}if(valid)return {status:'delivered',receipt:result.receipt,authorization:permit};}
  if(result?.status==='executed')return {status:'executed',result,authorization:permit};
  if(['accepted','queued','sent-to-provider'].includes(result?.status))return {status:'sent-to-provider',providerResult:result,authorization:permit};
  return {status:'unknown',providerResult:result??null,authorization:permit};
}
