import test from 'node:test';
import assert from 'node:assert/strict';
import {создатьСообщение} from '../БИБЛИОТЕКИ/ткань/ткань.mjs';
import {createCommunicationBridge} from '../БИБЛИОТЕКИ/adapter-os/src/communication-bridge.mjs';

const now = '2026-12-12T12:00:00.000Z';
const context = {
  senderId: 'test-sender',
  recipientId: 'test-recipient',
  counterpartyId: 'test-recipient',
  purpose: 'test-local-representation',
  now
};

function harness() {
  let state = 'READY';
  let executions = 0;
  const adapter = {
    id: 'output.tts',
    status: () => ({state, privacy: 'device'}),
    speak: async () => { executions += 1; return {status: 'executed'}; }
  };
  const registry = {get: id => id === 'output.tts' ? adapter : null};
  const bridge = createCommunicationBridge({
    registry,
    // TEST FIXTURE ONLY. Not a publisher signature or production trust root.
    verifyAdapterTrust: (candidate, id) => candidate === adapter && id === 'output.tts'
  });
  return {bridge, adapter, setState: value => { state = value; }, executions: () => executions};
}

test('executes SNG-MSG/1 through live AdapterRegistry bridge and rechecks authorization', async () => {
  const h = harness();
  const message = создатьСообщение({
    id: 'ehc004-test-message',
    body: {kind: 'text', text: 'Привет', language: 'ru'}
  });
  const plan = await h.bridge.planMessage({
    ...context, message, source: 'text', target: 'speech'
  });

  assert.deepEqual(plan.messageRef, {protocol: 'SNG-MSG/1', id: message.id});
  assert.equal(plan.routes.length, 1);
  assert.equal(plan.routes[0].status, 'within_policy');

  const authorization = await h.bridge.authorize(plan.routes[0], context);
  assert.equal(authorization.authorized, true);

  const result = await h.bridge.execute(plan.routes[0], context, async () => h.adapter.speak(message.body.text));
  assert.equal(result.status, 'executed');
  assert.equal(h.executions(), 1);
  assert.notEqual(result.status, 'delivered');
  assert.equal('transport' in message, false);
  assert.equal('representation' in message, false);
});

test('blocks execution when the AdapterRegistry state changes after planning', async () => {
  const h = harness();
  const message = создатьСообщение({
    id: 'ehc004-stale-plan',
    body: {kind: 'text', text: 'Не исполнять после отзыва', language: 'ru'}
  });
  const plan = await h.bridge.planMessage({
    ...context, message, source: 'text', target: 'speech'
  });
  h.setState('UNAVAILABLE');

  const result = await h.bridge.execute(
    plan.routes[0], context,
    async () => { h.adapter.speak(message.body.text); return {status: 'executed'}; }
  );
  assert.equal(result.status, 'blocked');
  assert.equal(h.executions(), 0);
});
