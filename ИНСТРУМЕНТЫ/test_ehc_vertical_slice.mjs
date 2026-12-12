import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createEHCPlan,verifyEHCPlan} from '../БИБЛИОТЕКИ/ehc/providers/ehc-plan.mjs';
import {создатьСообщение} from '../БИБЛИОТЕКИ/ткань/сообщение.mjs';
import {планироватьСообщение, авторизоватьМаршрут, исполнитьМаршрут} from '../БИБЛИОТЕКИ/ткань/маршруты.mjs';
import {создатьСвидетельствоКоммуникации, добавитьСобытиеСвидетельства} from '../БИБЛИОТЕКИ/ткань/свидетельство-коммуникации.mjs';

const now = '2026-12-12T09:00:00.000Z';
const later = '2026-12-12T09:05:00.000Z';
const sha256 = value => 'sha256:' + createHash('sha256').update(value, 'utf8').digest('hex');
const canonical = value => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
};

test('EHC executable vertical slice: SNG-MSG → route plan → human action + consent → verified delivery receipt', async () => {
  // Deterministic fixtures only. These providers are explicit test doubles, not production authorities.
  const message = создатьСообщение({
    id:'ehc-e2e-message-001',
    eventId:'ehc-e2e-event-001',
    conversationId:'ehc-e2e-conversation-001',
    origin:{personId:'alice',actor:'human'},
    body:{kind:'text',text:'Проверка сквозного сценария EHC',language:'ru'}
  });

  const edges = [{
    id:'adapter.tts.local',from:'text',to:'speech',adapterId:'adapter.tts.local',
    status:'READY',trustState:'bundled',privacyClass:'local',available:true,
    latencyP50Ms:40,latencyP95Ms:500,cost:0,languages:['ru'],
    loses:['prosody_not_preserved'],
    consent:[{party:'counterparty',scope:'speech-output'}]
  }];
  const context = {
    senderId:'alice',recipientId:'bob',counterpartyId:'bob',purpose:'communication',
    now,language:'ru',source:'text',target:'speech',message,edges,
    preferences:{allowedPrivacy:['local'],maxLatencyBudgetMs:100}
  };
  const routePlan = await планироватьСообщение(context);
  assert.equal(routePlan.protocol,'SNG-COMM-PLAN/0.1');
  assert.equal(routePlan.messageRef.id,message.id);
  assert.equal(routePlan.routes.length,1);
  const route = routePlan.routes[0];
  assert.equal(route.status,'needs_consent');
  assert.equal(route.outsidePreferences,true);
  assert.equal(route.fidelity.status,'NOT_ASSESSED');

  const humanAction = {
    routeId:route.id,actorId:'alice',purpose:'communication',
    recipientId:'bob',scopes:[]
  };
  const providers = {
    senderId:'alice',recipientId:'bob',counterpartyId:'bob',purpose:'communication',now,
    getAdapterState:async id=>({status:'READY',trustState:'bundled',privacyClass:'local',available:true,manifestDigest:undefined}),
    consentStore:{hasActiveConsent:async(subject,scope,purpose,recipient)=>subject==='bob'&&scope==='speech-output'&&purpose==='communication'&&recipient==='alice'},
    humanAction,verifyHumanAction:async(action,expected)=>action.routeId===expected.routeId&&action.actorId==='alice'&&action.recipientId==='bob'
  };
  const authorization = await авторизоватьМаршрут(route,providers);
  assert.equal(authorization.authorized,true);

  const planWithoutDigest = {
    protocol:'EHC-PLAN/1.0',planId:'ehc-e2e-plan-001',createdAt:now,expiresAt:later,
    messageRef:{protocol:'SNG-MSG/1',id:message.id},
    senderId:'alice',recipientId:'bob',purpose:'communication',
    capabilitySnapshotRefs:['capability-snapshot:test-fixture'],
    adapterTrustEvidenceRefs:['adapter-trust:test-bundled-fixture'],
    routePlan,selectedRouteId:route.id,
    consentRecordRefs:['consent:test-bob-speech-output-v1'],
    humanActionProofRef:'human-action:test-alice-confirm-001',
    policyDigest:sha256('ehc-test-policy-v1'),
    digestAlgorithm:'sha-256+jcs-rfc8785'
  };
  const ehcPlan = createEHCPlan(planWithoutDigest);
  assert.match(ehcPlan.planDigest,/^sha256:[0-9a-f]{64}$/);
  assert.equal(verifyEHCPlan(ehcPlan).valid,true);
  assert.equal(verifyEHCPlan({...ehcPlan,recipientId:'mallory'}).valid,false);

  const transportResult = await исполнитьМаршрут(route,{...providers,verifyDeliveryReceipt:async receipt=>receipt.planDigest===ehcPlan.planDigest},async selectedRoute=>({
    status:'delivered',
    receipt:{id:'transport-receipt:test-001',eventId:message.eventId,messageId:message.id,planDigest:ehcPlan.planDigest,recipientId:'bob',routeId:selectedRoute.id}
  }));
  assert.equal(transportResult.status,'delivered');

  let receipt = создатьСвидетельствоКоммуникации({messageId:message.id,recipientId:'bob'});
  receipt = await добавитьСобытиеСвидетельства(receipt,{
    type:'transport_accepted',at:now,actorId:null,
    evidence:{kind:'transport-receipt',ref:'transport-receipt:test-accepted-001'}
  },{verifyEvidence:async()=>true});
  receipt = await добавитьСобытиеСвидетельства(receipt,{
    type:'delivered',at:later,actorId:'device:bob',
    evidence:{kind:'device-receipt',ref:'transport-receipt:test-delivered-001'}
  },{verifyEvidence:async()=>true});
  assert.equal(receipt.state,'delivered');
  assert.deepEqual(receipt.events.map(e=>e.type),['transport_accepted','delivered']);
  assert.equal(receipt.events.some(e=>e.type==='perceived'||e.type==='understood'),false);
});
