/*
 * СИНГУЛЯР · ТКАНЬ · СООБЩЕНИЕ
 * SNG-MSG/1 — прикладной конверт человеческого сообщения.
 *
 * SNG-MSG/1 описывает сообщение, но не представление и не транспорт.
 * Передача байтов остаётся в SNG-P2P/1; выбор представления — в ·21;
 * транспорт и криптографическая защита канала — в ·22.
 * Никаких зависимостей, аккаунтов, сетевых вызовов или скрытого хранения.
 */
import { создатьМанифест, проверитьМанифест } from './манифест.mjs';
import { верь } from './целостность.mjs';

export const ВЕРСИЯ_СООБЩЕНИЯ = 'SNG-MSG/1';
export const МАКС_БАЙТ = 1048576;
export const МАКС_ТЕКСТ = 262144;
const АКТОРЫ = new Set(['human', 'system', 'automation', 'derived']);
const ВИДЫ = new Set(['text', 'structured', 'object-ref']);
const ЗАПРЕЩЁННЫЕ_КЛЮЧИ = new Set(['__proto__', 'prototype', 'constructor']);

function ошибка(код, причина) {
  const e = new Error(причина || код);
  e.код = код;
  return e;
}

function uuid() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  if (!c || typeof c.getRandomValues !== 'function') throw ошибка('message:crypto', 'для UUID нужен crypto.getRandomValues');
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}

function plainObject(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}

function cloneJson(v, depth = 0) {
  if (depth > 32) throw ошибка('message:depth', 'JSON глубже 32 уровней');
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw ошибка('message:number', 'NaN и Infinity запрещены');
    return v;
  }
  if (Array.isArray(v)) {
    if (v.length > 10000) throw ошибка('message:array', 'массив больше 10000 элементов');
    return v.map(x => cloneJson(x, depth + 1));
  }
  if (!plainObject(v)) throw ошибка('message:json', 'допускаются только обычные JSON-объекты');
  if (Object.getOwnPropertySymbols(v).length) throw ошибка('message:symbol', 'символьные ключи запрещены');
  const out = Object.create(null);
  for (const key of Object.keys(v)) {
    if (ЗАПРЕЩЁННЫЕ_КЛЮЧИ.has(key)) throw ошибка('message:key', 'запрещённый ключ: ' + key);
    if (v[key] === undefined) throw ошибка('message:undefined', 'undefined в поле ' + key);
    out[key] = cloneJson(v[key], depth + 1);
  }
  return out;
}

function freezeDeep(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    Object.keys(v).forEach(k => freezeDeep(v[k]));
  }
  return v;
}

function isoDate(v, optional = false) {
  if (optional && v == null) return true;
  if (typeof v !== 'string') return false;
  const d = new Date(v);
  return Number.isFinite(d.getTime()) && d.toISOString() === v;
}

function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}

export function создатьСообщение(заявка = {}) {
  const now = new Date().toISOString();
  const body = cloneJson(заявка.body || { kind: 'text', text: '' });
  const msg = {
    protocol: ВЕРСИЯ_СООБЩЕНИЯ,
    id: заявка.id || uuid(),
    conversationId: заявка.conversationId == null ? null : String(заявка.conversationId),
    eventId: заявка.eventId == null ? null : String(заявка.eventId),
    parentId: заявка.parentId == null ? null : String(заявка.parentId),
    createdAt: заявка.createdAt || now,
    expiresAt: заявка.expiresAt == null ? null : заявка.expiresAt,
    origin: {
      personId: заявка.origin && заявка.origin.personId != null ? String(заявка.origin.personId) : null,
      moduleId: заявка.origin && заявка.origin.moduleId ? String(заявка.origin.moduleId) : 's21',
      deviceId: заявка.origin && заявка.origin.deviceId != null ? String(заявка.origin.deviceId) : null
    },
    body: body,
    provenance: {
      actor: заявка.provenance && заявка.provenance.actor || 'human',
      derivedFrom: cloneJson(заявка.provenance && заявка.provenance.derivedFrom || [])
    }
  };
  const result = проверитьСообщениеСмысла(msg);
  if (!result.ok) throw ошибка('message:invalid', result.errors.join('; '));
  return freezeDeep(msg);
}

export function проверитьСообщениеСмысла(msg) {
  const errors = [];
  if (!plainObject(msg)) return { ok: false, errors: ['сообщение должно быть обычным объектом'] };
  try { cloneJson(msg); } catch (e) { return { ok: false, errors: [e.message || 'содержимое не является безопасным JSON'] }; }
  if ('representation' in msg) errors.push('representation не входит в SNG-MSG/1 — это ответственность ·21');
  if ('transport' in msg) errors.push('transport не входит в SNG-MSG/1 — это ответственность ·22');
  if ('security' in msg || 'encryption' in msg) errors.push('криптографические параметры не входят в SNG-MSG/1 — это ответственность ·22');
  if (msg.protocol !== ВЕРСИЯ_СООБЩЕНИЯ) errors.push('protocol должен быть ' + ВЕРСИЯ_СООБЩЕНИЯ);
  if (typeof msg.id !== 'string' || !msg.id.trim() || msg.id.length > 128) errors.push('id обязателен (1–128 символов)');
  for (const f of ['conversationId', 'eventId', 'parentId']) {
    if (msg[f] !== null && msg[f] !== undefined && (typeof msg[f] !== 'string' || msg[f].length > 256)) errors.push(f + ' должен быть строкой до 256 символов или null');
  }
  if (!isoDate(msg.createdAt)) errors.push('createdAt должен быть ISO-8601 UTC');
  if (!isoDate(msg.expiresAt, true)) errors.push('expiresAt должен быть ISO-8601 UTC или null');
  if (isoDate(msg.expiresAt) && isoDate(msg.createdAt) && Date.parse(msg.expiresAt) <= Date.parse(msg.createdAt)) errors.push('expiresAt должен быть позже createdAt');
  if (!plainObject(msg.origin)) errors.push('origin обязателен');
  else {
    if (msg.origin.personId != null && typeof msg.origin.personId !== 'string') errors.push('origin.personId должен быть строкой или null');
    if (typeof msg.origin.moduleId !== 'string' || !msg.origin.moduleId) errors.push('origin.moduleId обязателен');
    if (msg.origin.deviceId != null && typeof msg.origin.deviceId !== 'string') errors.push('origin.deviceId должен быть строкой или null');
  }
  if (!plainObject(msg.body) || !ВИДЫ.has(msg.body.kind)) errors.push('body.kind должен быть text, structured или object-ref');
  else if (msg.body.kind === 'text') {
    if (typeof msg.body.text !== 'string') errors.push('body.text обязателен');
    else if (msg.body.text.length > МАКС_ТЕКСТ) errors.push('body.text превышает ' + МАКС_ТЕКСТ + ' символов');
    if (msg.body.language != null && (typeof msg.body.language !== 'string' || msg.body.language.length > 35)) errors.push('body.language некорректен');
  } else if (msg.body.kind === 'structured') {
    if (typeof msg.body.mediaType !== 'string' || !msg.body.mediaType.includes('/')) errors.push('body.mediaType обязателен');
    if (!Object.prototype.hasOwnProperty.call(msg.body, 'data')) errors.push('body.data обязателен');
  } else if (msg.body.kind === 'object-ref') {
    if (typeof msg.body.objectId !== 'string' || !/^sgo:sha256:[0-9a-f]{64}$/.test(msg.body.objectId)) errors.push('body.objectId должен быть sgo:sha256:<64hex>');
  }
  if (!plainObject(msg.provenance)) errors.push('provenance обязателен');
  else {
    if (!АКТОРЫ.has(msg.provenance.actor)) errors.push('provenance.actor неизвестен');
    if (!Array.isArray(msg.provenance.derivedFrom) || msg.provenance.derivedFrom.some(x => typeof x !== 'string')) errors.push('provenance.derivedFrom должен быть массивом строк');
  }
  if (!errors.length && new TextEncoder().encode(canonical(msg)).byteLength > МАКС_БАЙТ) errors.push('сообщение превышает ' + МАКС_БАЙТ + ' байт');
  return { ok: errors.length === 0, errors: errors };
}

export function сериализоватьСообщение(msg) {
  const check = проверитьСообщениеСмысла(msg);
  if (!check.ok) throw ошибка('message:invalid', check.errors.join('; '));
  return canonical(msg);
}

export function разобратьСообщение(input) {
  const text = typeof input === 'string' ? input : new TextDecoder().decode(input);
  if (new TextEncoder().encode(text).byteLength > МАКС_БАЙТ) throw ошибка('message:size', 'сообщение превышает ' + МАКС_БАЙТ + ' байт');
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw ошибка('message:json', 'некорректный JSON сообщения'); }
  const clean = cloneJson(parsed);
  const check = проверитьСообщениеСмысла(clean);
  if (!check.ok) throw ошибка('message:invalid', check.errors.join('; '));
  return freezeDeep(clean);
}

/* Упаковка в уже существующий ObjectLayer. Шифрование остаётся в ·22. */
export async function упаковатьДляТкани(msg, options = {}) {
  const bytes = new TextEncoder().encode(сериализоватьСообщение(msg));
  const manifest = await создатьМанифест({
    имя: options.name || ('Сообщение ' + msg.id),
    вид: 'текст',
    медиаТип: 'application/vnd.singulyar.message+json',
    содержимое: bytes,
    от: msg.origin.personId,
    кому: options.to || null,
    политика: options.policy || { переправка: false, кэш: false, память: 'спросить' }
  });
  return { bytes: bytes, manifest: manifest };
}

/* Получение: схема манифеста + SHA-256 + схема сообщения. Это целостность,
   не доказательство личности отправителя и не замена шифрованию. */
export async function распаковатьИзТкани(bytes, manifest) {
  const verdict = проверитьМанифест(manifest);
  if (!verdict.ok) throw ошибка('message:manifest', verdict.причины.join('; '));
  if (!manifest.представление || manifest.представление.медиаТип !== 'application/vnd.singulyar.message+json') throw ошибка('message:media-type', 'объект не является SNG-MSG/1');
  const integrity = await верь(bytes, manifest.целостность.дайджест);
  if (!integrity.ок) throw ошибка('message:integrity', 'SHA-256 не совпал — сообщение отвергнуто');
  if (bytes.byteLength !== manifest.размер) throw ошибка('message:size-mismatch', 'размер байтов не совпал с манифестом');
  return разобратьСообщение(bytes);
}

/* Дедупликация в памяти процесса. Не заявляет exactly-once между перезапусками. */
export function создатьДедупликатор(options = {}) {
  const max = Number.isInteger(options.maxEntries) && options.maxEntries > 0 ? options.maxEntries : 5000;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const seen = new Map();
  return {
    принять(msg) {
      const check = проверитьСообщениеСмысла(msg);
      if (!check.ok) return { status: 'invalid', errors: check.errors };
      const t = now();
      for (const [id, expiry] of seen) if (expiry <= t) seen.delete(id);
      if (msg.expiresAt && Date.parse(msg.expiresAt) <= t) return { status: 'expired', id: msg.id };
      if (seen.has(msg.id)) return { status: 'duplicate', id: msg.id };
      seen.set(msg.id, msg.expiresAt ? Date.parse(msg.expiresAt) : Number.POSITIVE_INFINITY);
      while (seen.size > max) seen.delete(seen.keys().next().value);
      return { status: 'accepted', id: msg.id, message: msg };
    },
    размер() { return seen.size; },
    очистить() { seen.clear(); }
  };
}
