import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  создатьСообщение, проверитьСообщениеСмысла, сериализоватьСообщение,
  разобратьСообщение, упаковатьДляТкани, распаковатьИзТкани, создатьДедупликатор
} from '../БИБЛИОТЕКИ/ткань/ткань.mjs';

test('SNG-MSG/1: создаёт смысловое сообщение без представления и транспорта', () => {
  const m = создатьСообщение({ id: 'm-1', conversationId: 'hall-1', body: { kind: 'text', text: 'Привет', language: 'ru' } });
  assert.equal(проверитьСообщениеСмысла(m).ok, true);
  assert.equal(m.protocol, 'SNG-MSG/1');
  assert.equal(m.body.text, 'Привет');
  assert.equal('representation' in m, false);
  assert.equal('transport' in m, false);
  assert.ok(Object.isFrozen(m));
});

test('SNG-MSG/1: каноническая сериализация стабильна, разбор проверяет схему', () => {
  const m = создатьСообщение({ id: 'm-2', body: { kind: 'structured', mediaType: 'application/json', data: { z: 1, a: 2 } } });
  const restored = разобратьСообщение(сериализоватьСообщение(m));
  assert.deepEqual(JSON.parse(сериализоватьСообщение(m)), JSON.parse(сериализоватьСообщение(restored)));
});

test('SNG-MSG/1: неизвестная версия и неверная ссылка на объект отвергаются', () => {
  const m = создатьСообщение({ id: 'm-3' });
  assert.equal(проверитьСообщениеСмысла({ ...m, protocol: 'SNG-MSG/0' }).ok, false);
  assert.throws(() => создатьСообщение({ id: 'm-4', body: { kind: 'object-ref', objectId: 'bad' } }));
});

test('SNG-MSG/1: транспорт, представление и криптография остаются вне конверта', () => {
  const m = создатьСообщение({ id: 'm-7' });
  assert.equal(проверитьСообщениеСмысла({ ...m, representation: { kind: 'braille' } }).ok, false);
  assert.equal(проверитьСообщениеСмысла({ ...m, transport: 'webrtc' }).ok, false);
  assert.equal(проверитьСообщениеСмысла({ ...m, security: { algorithm: 'AES-GCM' } }).ok, false);
});

test('SNG-MSG/1: опасные JSON-ключи отвергаются', () => {
  const body = JSON.parse('{"kind":"structured","mediaType":"application/json","data":{"__proto__":{"polluted":true}}}');
  assert.throws(() => создатьСообщение({ id: 'm-5', body: body }));
});

test('SNG-MSG/1 → SNG-P2P/1: упаковка и проверка целостности проходят', async () => {
  const m = создатьСообщение({ id: 'm-6', body: { kind: 'text', text: 'тест ткани' } });
  const packet = await упаковатьДляТкани(m);
  const restored = await распаковатьИзТкани(packet.bytes, packet.manifest);
  assert.equal(restored.id, m.id);
  assert.equal(restored.body.text, 'тест ткани');
  const altered = packet.bytes.slice();
  altered[altered.length - 2] ^= 1;
  await assert.rejects(() => распаковатьИзТкани(altered, packet.manifest), /SHA-256/);
});

test('SNG-MSG/1: дедупликатор принимает один раз, распознаёт повтор и истечение', () => {
  let now = Date.parse('2026-01-01T00:00:00.000Z');
  const dedup = создатьДедупликатор({ maxEntries: 2, now: () => now });
  const a = создатьСообщение({ id: 'a', createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 1000).toISOString() });
  assert.equal(dedup.принять(a).status, 'accepted');
  assert.equal(dedup.принять(a).status, 'duplicate');
  const b = создатьСообщение({ id: 'b', createdAt: new Date(now).toISOString() });
  const c = создатьСообщение({ id: 'c', createdAt: new Date(now).toISOString() });
  dedup.принять(b);
  dedup.принять(c);
  assert.equal(dedup.размер(), 2);
  now += 2000;
  assert.equal(dedup.принять(a).status, 'expired');
});
