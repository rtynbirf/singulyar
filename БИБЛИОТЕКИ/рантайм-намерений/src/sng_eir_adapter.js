/* Bridge contract for the real SNG intent router from PR #110 into Agent-Message/0.1.
 * This adapter discovers and proposes routes; it never executes the destination door.
 */
'use strict';
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SNG_EIR_ADAPTER = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  const CAPABILITY = Object.freeze({
    capability_id: 'singulyar.intent.route.v1',
    operation: 'route_intent',
    adapter_id: 'singulyar.sng-router',
    risk_ceiling: 'low',
    offline: true,
    idempotent: true,
    local_only: true
  });
  const VERSION = 'agent-message/0.1';
  function discoverDoorAdapters() {
    const registry = root && root.SNG_DOOR_ADAPTERS ? root.SNG_DOOR_ADAPTERS : {};
    return Object.keys(registry).sort().map(function (doorId) {
      const adapter = registry[doorId];
      let description = {}, readiness = {status:'UNKNOWN'};
      try { description = adapter && typeof adapter.describe === 'function' ? adapter.describe() : {}; } catch (_) {}
      try { readiness = adapter && typeof adapter.probe === 'function' ? adapter.probe() : readiness; } catch (_) {}
      return {
        door_id: doorId,
        adapter_id: description.adapter || description.id || 'UNKNOWN',
        version: description.version || null,
        capability: description.capability || null,
        status: readiness.status || 'UNKNOWN',
        missing: readiness.missing || []
      };
    });
  }
  function describe(SNG) {
    return {
      id: CAPABILITY.adapter_id, version: '1.0.0',
      trust_boundary: 'same-page; route proposal only; no destination execution',
      capabilities: [{...CAPABILITY, operation: CAPABILITY.operation}],
      door_adapters: discoverDoorAdapters()
    };
  }
  function health(SNG) {
    const ok = !!SNG && typeof SNG.намерение === 'function' &&
      Array.isArray(SNG.модуль) && typeof SNG.поId === 'function';
    return {status: ok ? 'READY' : 'UNAVAILABLE', checks: [
      {name:'intent_router',passed:!!SNG && typeof SNG.намерение === 'function'},
      {name:'module_catalog',passed:!!SNG && Array.isArray(SNG.модуль)},
      {name:'module_lookup',passed:!!SNG && typeof SNG.поId === 'function'}
    ]};
  }
  function probe(SNG) {
    const h=health(SNG);
    if (h.status!=='READY') return {status:'UNAVAILABLE',checks:h.checks,evidence_ref:''};
    const phrase='Поговорить';
    const routes=SNG.намерение(phrase);
    const target=routes.find(x=>x.id==='s21');
    const door=SNG.поId('s21');
    const passed=!!target && !!door && target.файл===door.файл;
    return {status:passed?'READY':'UNKNOWN',evidence_ref:passed?'sng-probe://intent-route/s21/v1':'',
      door_adapters:discoverDoorAdapters(),
      checks:[...h.checks,{name:'real_phrase_routes_to_existing_s21_door',passed}]};
  }
  function resolve(SNG, humanText) {
    if (typeof humanText!=='string' || !humanText.trim()) return {status:'UNKNOWN',reason:'empty intent'};
    const h=health(SNG); if(h.status!=='READY') return {status:'UNAVAILABLE',reason:'SNG API unavailable'};
    const candidates=SNG.намерение(humanText);
    if (!Array.isArray(candidates) || candidates.length===0) return {status:'UNKNOWN',reason:'no route candidate'};
    const top=candidates[0], tied=candidates.filter(x=>x.счёт===top.счёт);
    if (tied.length!==1) return {status:'AMBIGUOUS',candidates:tied.map(x=>x.id)};
    const module=top.id==='docs'?{id:'docs',файл:'ДОКУМЕНТАЦИЯ.html'}:SNG.поId(top.id);
    if(!module || (top.id!=='docs' && !module.файл)) return {status:'CONTRADICTED',reason:'candidate is not in live module catalog'};
    return {status:'RESOLVED',route:{module_id:top.id,file:module.файл,name:top.имя||module.имя,
      score:top.счёт,reason:'SNG intent router candidate; human confirmation required'}};
  }
  function toAgentMessage(resolution, {taskId, agentId='singulyar.intent-router', traceId=taskId,
      timestamp=new Date().toISOString(), permissions=['route_intent']}={}) {
    if (!resolution || resolution.status!=='RESOLVED' || !resolution.route) throw new TypeError('a resolved route is required');
    if (!taskId || !agentId || !traceId) throw new TypeError('taskId, agentId and traceId are required');
    return {
      schema_version:VERSION,task_id:taskId,parent_task_id:null,
      intent:'Route the human request to the selected existing SINGULAR door',
      context_refs:['SNG.intent-router/v1'],
      constraints:{payload:{module_id:resolution.route.module_id,file:resolution.route.file},
        expected:{module_id:resolution.route.module_id},offline:true,local_only:true},
      requested_output:'route proposal',capability_id:CAPABILITY.capability_id,agent_id:agentId,
      permissions,risk_class:'low',consent_ref:null,status:'ASSIGNED',draft_artifacts:[],
      critique_refs:[],verdict:{status:'PENDING'},evidence_refs:[],unknowns:[],
      limitations:['Routing proposal only; destination task is not executed',
        'Human must choose to enter the destination door'],
      created_at:timestamp,updated_at:timestamp,trace_id:traceId
    };
  }
  async function dispatchLocal(SNG, humanText, options={}) {
    const resolution=resolve(SNG,humanText);
    if(resolution.status!=='RESOLVED') return {status:resolution.status,reason:resolution.reason||'route not resolved'};
    const fetcher=options.fetchImpl||(typeof fetch==='function'?fetch:null);
    if(typeof fetcher!=='function') return {status:'UNAVAILABLE',reason:'fetch is not available'};
    const taskId=options.taskId;
    if(!taskId) return {status:'REJECTED',reason:'taskId is required for idempotent dispatch'};
    const message=toAgentMessage(resolution,{taskId,agentId:options.agentId||'singulyar.intent-router'});
    const endpoint=options.endpoint||'http://127.0.0.1:8765/v1/agent-messages';
    try {
      const response=await fetcher(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(message),credentials:'omit',cache:'no-store'});
      let body={}; try { body=await response.json(); } catch (_) {}
      if(!response.ok) return {status:body.status||'TRANSPORT_REJECTED',http_status:response.status,
        reason:body.reason||body.errors||'local EIR refused the message'};
      return body;
    } catch (error) {
      return {status:'TRANSPORT_UNKNOWN',reason:error&&error.name?error.name:'network error',
        limitation:'No automatic retry: the local endpoint may have received the message before the connection failed'};
    }
  }
  return Object.freeze({CAPABILITY,VERSION,describe,health,probe,discoverDoorAdapters,resolve,toAgentMessage,dispatchLocal});
});
