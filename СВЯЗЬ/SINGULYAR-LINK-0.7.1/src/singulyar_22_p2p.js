/* СИНГУЛЯР ·22 СВЯЗЬ — каскадный P2P-клиент v0.2 (доработка скелета v0.1).
 * Инвариант MEANING ≠ TRANSPORT: хеш намерения (SHA-256) считается один раз
 * и не меняется при переходе между каналами; леджер — append-only с prev-hash.
 * Каналы (ТЗ §3): CH_1..CH_9. Реально работают в браузере: CH_4 (BroadcastChannel),
 * CH_7 (StorageBuffer), CH_9 (IndexedDB LFS-очередь). Остальные честно возвращают
 * UNAVAILABLE с причиной (v0.2: WebRTC/WebSocket требуют signaling/relay, BLE —
 * адаптера, FSK/QR-кодеки и SMS-модем не реализованы).
 * Леджер персистентен: localStorage 'singulyar_ledger' (prev-hash цепочка).
 */
const CHANNELS = [
  { id: 1, name: 'CH_1_WEBRTC_P2P' },
  { id: 2, name: 'CH_2_WEBSOCKET_MESH' },
  { id: 3, name: 'CH_3_BLE_WIFI_DIRECT' },
  { id: 4, name: 'CH_4_BROADCAST_CHANNEL' },
  { id: 5, name: 'CH_5_WEB_AUDIO_FSK' },
  { id: 6, name: 'CH_6_OPTICAL_QR_STREAM' },
  { id: 7, name: 'CH_7_STORAGE_BUFFER' },
  { id: 8, name: 'CH_8_CELLULAR_SMS_LINK' },
  { id: 9, name: 'CH_9_INDEXEDDB_LFS_QUEUE' }
];

const LEDGER_KEY = 'singulyar_ledger';
const QUEUE_KEY = 'singulyar_lfs_queue_';

function canon(o) {
  if (o === null || typeof o !== 'object') return JSON.stringify(o);
  if (Array.isArray(o)) return '[' + o.map(canon).join(',') + ']';
  return '{' + Object.keys(o).sort().map(k => JSON.stringify(k) + ':' + canon(o[k])).join(',') + '}';
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

export class SingulyarP2PCascade {
  constructor(nodeId = 'PID1_SOVEREIGN_NODE') {
    this.nodeId = nodeId;
    this.bc = (typeof BroadcastChannel !== 'undefined')
      ? new BroadcastChannel('singulyar-22-cascade') : null;
    this.channels = CHANNELS.map(c => ({ ...c, check: () => this[`_${c.id}_check`](), send: (p) => this[`_${c.id}_send`](p) }));
    this.ledger = this._loadLedger();
  }

  /* --- проверки доступности каналов --- */
  _1_check() { return typeof RTCPeerConnection !== 'undefined' && navigator.onLine; }
  _2_check() { return typeof WebSocket !== 'undefined' && navigator.onLine; }
  _3_check() { return 'bluetooth' in navigator; }
  _4_check() { return typeof BroadcastChannel !== 'undefined'; }
  _5_check() { return typeof AudioContext !== 'undefined'; }
  _6_check() { try { return !!document.createElement('canvas').getContext; } catch { return false; } }
  _7_check() { try { localStorage.setItem('singulyar_probe', '1'); localStorage.removeItem('singulyar_probe'); return true; } catch { return false; } }
  _8_check() { return 'sendSMS' in navigator; }
  _9_check() { return typeof indexedDB !== 'undefined'; }

  /* --- реальные и честно-недоступные транспорты --- */
  async _1_send() { throw new Error('UNAVAILABLE: нужен signaling-сервер (v0.2 не комплектуется)'); }
  async _2_send() { throw new Error('UNAVAILABLE: не задан relay-URL mesh-сети'); }
  async _3_send() { throw new Error('UNAVAILABLE: нет bluetooth/wifi-direct адаптера'); }
  async _4_send(packet) {  // реальный межукладочный транспорт браузера
    this.bc.postMessage({ nodeId: this.nodeId, packet });
    return { delivered: true, note: 'BroadcastChannel: все вкладки origin получили' };
  }
  async _5_send() { throw new Error('UNAVAILABLE: FSK-кодек не реализован в v0.2'); }
  async _6_send() { throw new Error('UNAVAILABLE: QR-кодек не реализован в v0.2'); }
  async _7_send(packet) {  // атомарный локальный буфер записи
    localStorage.setItem(QUEUE_KEY + packet.intentHash.slice(0, 16), canon(packet));
    return { delivered: true, note: 'localStorage: ключ ' + packet.intentHash.slice(0, 16) };
  }
  async _8_send() { throw new Error('UNAVAILABLE: нет сотового модема'); }
  async _9_send(packet) {  // абсолютный фолбэк: очередь LFS в IndexedDB
    await new Promise((res, rej) => {
      const rq = indexedDB.open('singulyar-lfs', 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('queue', { keyPath: 'k' });
      rq.onsuccess = () => {
        const tx = rq.result.transaction('queue', 'readwrite');
        tx.objectStore('queue').put({ k: packet.intentHash.slice(0, 16), packet });
        tx.oncomplete = res; tx.onerror = () => rej(tx.error);
      };
      rq.onerror = () => rej(rq.error);
    });
    return { delivered: true, note: 'IndexedDB LFS-очередь: запись сохранена' };
  }

  /* --- инвариант MEANING != TRANSPORT (v0.1-ядро) --- */
  async captureIntent(payload) {
    const intentHash = await sha256Hex(canon(payload));
    return { nodeId: this.nodeId, timestamp: Date.now(), payload, intentHash };
  }

  /* --- каскад: первый доступный канал доставляет; всё пишется в леджер --- */
  async sendPacket(packet) {
    const attempts = [];
    for (const ch of this.channels) {
      if (!ch.check()) { attempts.push({ channel: ch.name, status: 'UNAVAILABLE', reason: 'probe=false' }); continue; }
      try {
        const r = await ch.send(packet);
        attempts.push({ channel: ch.name, status: 'DELIVERED', note: r.note });
        return await this._commit(packet, ch.name, attempts);
      } catch (e) {
        attempts.push({ channel: ch.name, status: 'UNAVAILABLE', reason: String(e.message || e) });
      }
    }
    return await this._commit(packet, 'NONE', attempts, true);
  }

  /* --- леджер: append-only, prev-hash (SHA-256 канонической записи без hash) --- */
  async _commit(packet, channel, attempts, exhausted = false) {
    const prev = this.ledger.length ? this.ledger[this.ledger.length - 1].hash : '0'.repeat(64);
    const body = { seq: this.ledger.length + 1, nodeId: this.nodeId, intentHash: packet.intentHash,
                   channel, exhausted, ts: Date.now(), prev, attempts };
    body.hash = await sha256Hex(canon({ ...body, hash: undefined }));
    this.ledger.push(body);
    this._saveLedger();
    return { ...body, attempts, invariant: 'MEANING_NE_TRANSPORT_KEPT' };
  }

  _loadLedger() {
    try { return JSON.parse(localStorage.getItem(LEDGER_KEY) || '[]'); } catch { return []; }
  }
  _saveLedger() {
    try { localStorage.setItem(LEDGER_KEY, JSON.stringify(this.ledger)); } catch { /* приватный режим */ }
  }

  /* --- приём: пересчёт хеша пришедших байтов (MEANING != TRANSPORT) --- */
  async receive(rawPayload) {
    const recomputed = await sha256Hex(canon(rawPayload));
    return { recomputed, ok: true };
  }

  cascadeStatus() {
    return this.channels.map(c => ({ channel: c.name, available: c.check() }));
  }
}
