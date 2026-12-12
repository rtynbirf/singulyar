/* SNG-MSG/1 · живой мост ·21 ↔ ·22.
 * Передаёт канонический смысловой конверт через существующий локальный
 * BroadcastChannel. Это межвкладочный канал одного origin, не SNG-P2P/1.
 */
import {
  создатьСообщение,
  сериализоватьСообщение,
  разобратьСообщение,
  создатьДедупликатор
} from './ткань.mjs';

export const КАНАЛ_СООБЩЕНИЙ = 'singulyar-sng-msg-21-22-v1';

export function подключитьМостСообщений({ модуль, приём } = {}) {
  if (модуль !== 's21' && модуль !== 's22') throw new TypeError('модуль должен быть s21 или s22');
  if (typeof приём !== 'function') throw new TypeError('приём обязателен');
  if (typeof BroadcastChannel === 'undefined') return null;

  const канал = new BroadcastChannel(КАНАЛ_СООБЩЕНИЙ);
  const дедуп = создатьДедупликатор({ maxEntries: 2000 });

  function отправить({ текст, conversationId = null, personId = null, parentId = null } = {}) {
    const bodyText = String(текст == null ? '' : текст);
    if (!bodyText.trim()) throw new TypeError('пустое сообщение не отправляется');
    const сообщение = создатьСообщение({
      conversationId,
      parentId,
      origin: { personId, moduleId: модуль },
      body: { kind: 'text', text: bodyText }
    });
    канал.postMessage({
      protocol: 'SNG-MSG/1',
      serialized: сериализоватьСообщение(сообщение)
    });
    return сообщение.id;
  }

  канал.onmessage = событие => {
    const пакет = событие && событие.data;
    if (!пакет || пакет.protocol !== 'SNG-MSG/1' || typeof пакет.serialized !== 'string') return;
    let сообщение;
    try { сообщение = разобратьСообщение(пакет.serialized); }
    catch (ошибка) { return; }
    if (сообщение.origin.moduleId === модуль || сообщение.body.kind !== 'text') return;
    const результат = дедуп.принять(сообщение);
    if (результат.status !== 'accepted') return;
    try { приём(сообщение); } catch (ошибка) {
      console.error('SNG-MSG/1: ошибка приёма', ошибка);
    }
  };

  return {
    отправить,
    закрыть() { канал.close(); },
    состояние() { return 'локальный BroadcastChannel · SNG-MSG/1'; }
  };
}
