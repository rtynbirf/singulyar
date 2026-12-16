import { test } from 'node:test';
import assert from 'node:assert/strict';
import { подключитьМостСообщений, КАНАЛ_СООБЩЕНИЙ } from '../БИБЛИОТЕКИ/ткань/мост-сообщений.mjs';

class ШинаПроба {
  static комнаты = new Map();
  constructor(имя) {
    this.имя = имя;
    this.onmessage = null;
    this.закрыт = false;
    const список = ШинаПроба.комнаты.get(имя) || new Set();
    список.add(this);
    ШинаПроба.комнаты.set(имя, список);
  }
  postMessage(data) {
    for (const узел of ШинаПроба.комнаты.get(this.имя) || []) {
      if (узел !== this && !узел.закрыт && узел.onmessage) {
        queueMicrotask(() => узел.onmessage({ data: structuredClone(data) }));
      }
    }
  }
  close() {
    this.закрыт = true;
    ШинаПроба.комнаты.get(this.имя)?.delete(this);
  }
}

test('SNG-MSG/1: ·21 и ·22 обмениваются проверенными смысловыми конвертами', async () => {
  const прежний = globalThis.BroadcastChannel;
  globalThis.BroadcastChannel = ШинаПроба;
  try {
    let принято22 = null;
    let принято21 = null;
    const s21 = подключитьМостСообщений({ модуль: 's21', приём: m => { принято21 = m; } });
    const s22 = подключитьМостСообщений({ модуль: 's22', приём: m => { принято22 = m; } });

    const id21 = s21.отправить({ текст: 'из ·21', personId: 'p21', conversationId: 'hall-1' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(принято22.id, id21);
    assert.equal(принято22.body.text, 'из ·21');
    assert.equal(принято22.origin.moduleId, 's21');
    assert.equal(принято21, null);

    const id22 = s22.отправить({ текст: 'из ·22', personId: 'p22', conversationId: 'hall-1' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(принято21.id, id22);
    assert.equal(принято21.body.text, 'из ·22');
    assert.equal(принято21.origin.moduleId, 's22');

    s21.закрыть();
    s22.закрыть();
  } finally {
    if (прежний === undefined) delete globalThis.BroadcastChannel;
    else globalThis.BroadcastChannel = прежний;
    ШинаПроба.комнаты.clear();
  }
});

test('SNG-MSG/1: пустой текст и конверт с чужим протоколом отвергаются', async () => {
  const прежний = globalThis.BroadcastChannel;
  globalThis.BroadcastChannel = ШинаПроба;
  try {
    let принято = false;
    const s21 = подключитьМостСообщений({ модуль: 's21', приём() { принято = true; } });
    assert.throws(() => s21.отправить({ текст: '  ' }), /пустое сообщение/);
    const постороннийУзел = new ШинаПроба(КАНАЛ_СООБЩЕНИЙ);
    постороннийУзел.postMessage({ protocol: 'OTHER/1', serialized: '{}' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(принято, false);
    постороннийУзел.close();
    s21.закрыть();
  } finally {
    if (прежний === undefined) delete globalThis.BroadcastChannel;
    else globalThis.BroadcastChannel = прежний;
    ШинаПроба.комнаты.clear();
  }
});
