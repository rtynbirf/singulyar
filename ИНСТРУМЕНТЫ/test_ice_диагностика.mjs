/* ═══════════════════════════════════════════════════════════════════
   СТРАЖ ICE-ДИАГНОСТИКИ (issue #68 п.2, волна ·22 «Связь»)
   ИНСТРУМЕНТЫ/test_ice_диагностика.mjs
   Запуск: node --test ИНСТРУМЕНТЫ/test_ice_диагностика.mjs

   Охраняет честную диагностику разговора ·22:
     1) S22.разборICE — чистая функция из ОТГРУЖЕННОГО файла
        (маркеры S22:CORE-BEGIN/END, песочница vm): getStats-отчёт →
        задержка/дрожь/потери/путь; nominated-пара важнее, фолбэк для
        старых сборок, краевые (нет RTT, нет пакетов, мусор) — честно;
     2) разметка #stDiag скрыта по умолчанию и живёт рядом с #stCall;
     3) e2e: два окна Chromium, локальный фейк-NIP-01-релей, синтетический
        микрофон (--use-fake-device-for-media-stream), живой звонок по
        кнопкам зала → разговор → #stDiag показывает живой срез getStats
        («СВЯЗЬ: задержка: … мс · … · путь: …») у ОБОИХ окон.

   Playwright не обязателен для репозитория: без него e2e честно skip
   (его ставит воркфлоу «связь-e2e»), юнит всегда стоит на страже.
   ═══════════════════════════════════════════════════════════════════ */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { привинтитьФейкРелей } from './фейк-релей-nip01.mjs';

const КОРЕНЬ = join(dirname(fileURLToPath(import.meta.url)), '..');
const HTML = readFileSync(join(КОРЕНЬ, 'СИНГУЛЯР_22_СВЯЗЬ.html'), 'utf-8');

/* ── ядро S22 из отгруженного файла — как его получит человек ──────── */
function ядроS22() {
  const начало = HTML.indexOf('/* S22:CORE-BEGIN */');
  const конец = HTML.indexOf('/* S22:CORE-END */');
  assert.ok(начало >= 0 && конец > начало, 'маркеры S22:CORE парные в ·22');
  const кусок = HTML.slice(начало, конец + '/* S22:CORE-END */'.length);
  const пес = {};
  vm.createContext(пес);
  vm.runInContext(кусок + '\nthis.S22 = S22;', пес);
  return пес.S22;
}

/* ── фикстуры: отчёт в формате живого getStats Chromium ────────────── */
function отчёт(пары) {
  return { forEach: (cb) => пары.forEach(([ид, с]) => cb(с, ид)) };
}
function полныйОтчёт() {
  return отчёт([
    ['l1', { type: 'local-candidate', candidateType: 'host' }],
    ['r1', { type: 'remote-candidate', candidateType: 'srflx' }],
    ['p0', { type: 'candidate-pair', state: 'succeeded', nominated: true, priority: 50, currentRoundTripTime: 0.5, localCandidateId: 'l1', remoteCandidateId: 'r1' }],
    ['p1', { type: 'candidate-pair', state: 'succeeded', nominated: true, priority: 900, currentRoundTripTime: 0.1234, localCandidateId: 'l1', remoteCandidateId: 'r1' }],
    ['p2', { type: 'candidate-pair', state: 'failed', nominated: true, priority: 999, currentRoundTripTime: 9 }],
    ['i1', { type: 'inbound-rtp', kind: 'audio', jitter: 0.004, packetsLost: 3, packetsReceived: 997 }],
    ['i2', { type: 'inbound-rtp', kind: 'video', jitter: 0.002, packetsLost: 0, packetsReceived: 500 }]
  ]);
}

test('S22.разборICE: nominated-пара с высшим приоритетом даёт задержку 123 мс, дрожь 4 мс, потери 0.2%, путь «через NAT (STUN)»', () => {
  const S22 = ядроS22();
  const р = S22.разборICE(полныйОтчёт());
  assert.equal(р.готов, true);
  assert.equal(р.задержкаМс, 123, 'RTT 0.1234 с → 123 мс');
  assert.equal(р.дрожьМс, 4, 'jitter max(0.004, 0.002) → 4 мс');
  assert.equal(р.потериПроц, 0.2, '3/(3+1497) → 0.2 %');
  assert.equal(р.путь, 'через NAT (STUN)', 'srflx в кандидатах → NAT');
});

test('S22.разборICE: нет сошедшейся пары — честное «не готово» с причиной', () => {
  const S22 = ядроS22();
  const р = S22.разборICE(отчёт([['p1', { type: 'candidate-pair', state: 'in-progress', nominated: true }]]));
  assert.equal(р.готов, false);
  assert.ok(String(р.причина).length > 3, 'причина названа словами, не пустышкой');
  const п = S22.разборICE(отчёт([]));
  assert.equal(п.готов, false, 'пустой отчёт — тоже не готово');
});

test('S22.разборICE: фолбэк — succeeded-пара без nominated (старые сборки) берётся', () => {
  const S22 = ядроS22();
  const р = S22.разборICE(отчёт([
    ['l1', { type: 'local-candidate', candidateType: 'host' }],
    ['r1', { type: 'remote-candidate', candidateType: 'host' }],
    ['p1', { type: 'candidate-pair', state: 'succeeded', currentRoundTripTime: 0.021, localCandidateId: 'l1', remoteCandidateId: 'r1' }]
  ]));
  assert.equal(р.готов, true, 'фолбэк-проход нашёл succeeded-пару');
  assert.equal(р.задержкаМс, 21);
  assert.equal(р.путь, 'прямой (host)', 'host↔host — прямой путь');
});

test('S22.разборICE: relay-кандидат честно назван «релей (TURN)»', () => {
  const S22 = ядроS22();
  const р = S22.разборICE(отчёт([
    ['l1', { type: 'local-candidate', candidateType: 'relay' }],
    ['r1', { type: 'remote-candidate', candidateType: 'host' }],
    ['p1', { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.08, localCandidateId: 'l1', remoteCandidateId: 'r1' }]
  ]));
  assert.equal(р.путь, 'релей (TURN)');
});

test('S22.разборICE: краевые — RTT/пакеты/дрожь отсутствуют → «—» без выдумки; отрицательный packetsLost не считается', () => {
  const S22 = ядроS22();
  const р = S22.разборICE(отчёт([
    ['p1', { type: 'candidate-pair', state: 'succeeded', nominated: true }],
    ['i1', { type: 'inbound-rtp', kind: 'audio', jitter: -0.5, packetsLost: -3, packetsReceived: 100 }]
  ]));
  assert.equal(р.готов, true);
  assert.equal(р.задержкаМс, null, 'нет RTT — нет числа');
  assert.equal(р.дрожьМс, null, 'отрицательный jitter — мусор, не число');
  assert.equal(р.потериПроц, 0, 'потерь нет (отрицательные не считаются, приём 100)');
});

test('S22.разборICE: словарь-отчёт (без forEach) разбирается тем же кодом', () => {
  const S22 = ядроS22();
  const р = S22.разборICE({
    p1: { type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: 0.25 },
    i1: { type: 'inbound-rtp', kind: 'audio', jitter: 0.01, packetsLost: 1, packetsReceived: 9 }
  });
  assert.equal(р.готов, true);
  assert.equal(р.задержкаМс, 250);
  assert.equal(р.дрожьМс, 10);
  assert.equal(р.потериПроц, 10, '1/(1+9) → 10 %');
});

test('·22: разметка — #stDiag существует, скрыт по умолчанию, живой (aria-live) и стоит рядом с #stCall', () => {
  assert.match(HTML, /<p class="state" id="stDiag" aria-live="polite" hidden><\/p>/, 'строка диагностики скрыта по умолчанию');
  const местоСтал = HTML.indexOf('id="stCall"');
  const местоДиаг = HTML.indexOf('id="stDiag"');
  assert.ok(местоДиаг > местоСтал && местоДиаг - местоСтал < 400, '#stDiag сразу после #stCall — человек видит их вместе');
});

test('·22: обвязка — старт при разговоре (обе точки), стоп при чистке, тик по ICE-state, период 3 с', () => {
  assert.equal((HTML.match(/диагностикуСтарт\(\);/g) || []).length, 2, 'старт ровно в двух точках перехода в «разговор»');
  assert.match(HTML, /setInterval\(диагностикуТик, 3000\)/, 'период диагностики — 3 с');
  assert.match(HTML, /function диагностикуСтоп\(\)/, 'стоп-функция объявлена');
  assert.match(HTML, /звонокРТСЗакрой\(\);\n    диагностикуСтоп\(\);/, 'чистка звонка останавливает диагностику');
  assert.match(HTML, /oniceconnectionstatechange/, 'ICE-state наблюдается — без молчаливой смерти');
  assert.match(HTML, /S22\.разборICE\(отчёт\)/, 'тик разбирает отчёт ядром S22, не своей копией');
});

test('·22: ICE restart — один инициатор, grace для disconnected, быстрый failed, rollback и ограниченные повторы', () => {
  assert.match(HTML, /перезапускICE: \{ таймер: 0, таймерОтвета: 0, задержка: null, выполняется: false, попытки: 0 \}/, 'состояние ICE restart изолировано на звонок');
  assert.match(HTML, /String\(МОЙ\.ид\) > String\(ЗВ\.пир\.id\)/, 'только один peer инициирует offer — glare предотвращён');
  assert.match(HTML, /restartRequest: true/, 'неинициирующий peer просит выбранного владельца перестроить ICE');
  assert.match(HTML, /if \(м\.restartRequest\) \{ звонокICEПерезапускПлан\(0\); return; \}/, 'запрос на restart доходит до инициатора по ICE signaling');
  assert.match(HTML, /if \(!ЗВ\.пир \|\| идОт !== String\(ЗВ\.пир\.id \|\| ''\)\) return;/, 'SDP/ICE принимает только от участника активного звонка');
  assert.match(HTML, /с\.задержка !== null && с\.задержка <= задержка/, 'failed ускоряет отложенный disconnected restart');
  assert.match(HTML, /звонокICEПерезапускПлан\(ст === 'failed' \? 0 : 4000\)/, 'failed немедленный, disconnected получает grace 4 с');
  assert.match(HTML, /createOffer\(\{ iceRestart: true \}\)/, 'создаётся именно ICE restart offer');
  assert.match(HTML, /function звонокICEСообщи\(текст\)[\s\S]{0,300}текущий \|\| 'СВЯЗЬ:'/, 'статус ICE restart дополняет живые метрики, не затирает их');
  assert.match(HTML, /тип: 'звонок-sdp'.{0,180}вид: 'offer'/s, 'restart SDP идёт штатным signaling транспортом');
  assert.match(HTML, /pc\.setLocalDescription\(\{ type: 'rollback' \}\)/, 'зависший offer откатывается до повторной попытки');
  assert.match(HTML, /с\.попытки >= 2/, 'число попыток ограничено');
  assert.match(HTML, /с\.таймерОтвета = setTimeout[\s\S]{0,1500}15000/, 'ответ ожидается ограниченное время');
  assert.match(HTML, /звонокICEПерезапускСброс\(true\)/, 'успешный ICE путь сбрасывает backoff и блокировку');
});

/* ═══ e2e: живой звонок двух окон через локальный фейк-релей ════════ */

const МИМЕ = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json'
};

function поднятьСтенд() {
  return new Promise((res) => {
    const сервер = http.createServer((req, res) => {
      try {
        let путь = decodeURIComponent(new URL(req.url, 'http://стенд').pathname);
        if (путь === '/') путь = '/index.html';
        const файл = join(КОРЕНЬ, путь);
        /* К33 (CodeQL #184/#185): одно чтение вместо «проверь-потом-читай» */
        if (!файл.startsWith(КОРЕНЬ)) { res.writeHead(404); res.end(); return; }
        let тело;
        try { тело = readFileSync(файл); } catch (чтение) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'Content-Type': МИМЕ[extname(файл).toLowerCase()] || 'application/octet-stream' });
        res.end(тело);
      } catch (е) { try { res.writeHead(500); res.end(); } catch (е2) {} }
    });
    const релей = привинтитьФейкРелей(сервер);
    сервер.listen(0, '127.0.0.1', () => res({ сервер, релей, порт: сервер.address().port }));
  });
}

function патчСтраницы(факУрл, turnCfg) {
  return `
    window.__wsЛог = [];
    window.__rtcOfferOptions = [];
    window.__rtcCallPeers = [];
    const rtcPrototype = window.RTCPeerConnection.prototype;
    const nativeCreateOffer = rtcPrototype.createOffer;
    const nativeCreateAnswer = rtcPrototype.createAnswer;
    const nativeSetRemoteDescription = rtcPrototype.setRemoteDescription;
    window.__rtcRemoteTypes = [];
    const isS22CallPeer = (pc) => typeof pc.oniceconnectionstatechange === 'function' &&
      String(pc.oniceconnectionstatechange).includes('звонокICEПерезапускПлан');
    const rememberS22CallPeer = (pc) => {
      if (isS22CallPeer(pc) && !window.__rtcCallPeers.includes(pc)) window.__rtcCallPeers.push(pc);
    };
    Object.defineProperty(rtcPrototype, 'createOffer', {
      configurable: true, writable: true,
      value: function (options) {
        rememberS22CallPeer(this);
        if (isS22CallPeer(this)) window.__rtcOfferOptions.push(options || {});
        return nativeCreateOffer.apply(this, arguments);
      }
    });
    Object.defineProperty(rtcPrototype, 'createAnswer', {
      configurable: true, writable: true,
      value: function () {
        rememberS22CallPeer(this);
        return nativeCreateAnswer.apply(this, arguments);
      }
    });
    Object.defineProperty(rtcPrototype, 'setRemoteDescription', {
      configurable: true, writable: true,
      value: function (description) {
        rememberS22CallPeer(this);
        if (isS22CallPeer(this)) window.__rtcRemoteTypes.push(description && description.type);
        return nativeSetRemoteDescription.apply(this, arguments);
      }
    });
    window.SG_TURN_CONFIG = ${JSON.stringify(turnCfg ? { ...turnCfg, iceTransportPolicy: 'all' } : null)};
    window.SG_CALL_TURN_CONFIG = ${JSON.stringify(turnCfg || null)};
    const МИР = {};
    window.BroadcastChannel = class {
      constructor(имя) {
        if (Object.prototype.hasOwnProperty.call(МИР, String(имя))) return МИР[String(имя)];
        МИР[String(имя)] = this; this._ом = null;
      }
      postMessage() { /* меж окнами локально тишина: звонок едет по релею */ }
      set onmessage(ф) { this._ом = ф; }
      get onmessage() { return this._ом; }
      addEventListener() {}
      close() {}
    };
    const НастоящийWS = window.WebSocket;
    window.WebSocket = class extends НастоящийWS {
      constructor(url, прот) {
        const у = String(url);
        const нов = /^(wss|ws):/.test(у)
          ? ${JSON.stringify(факУрл)} + '/?был=' + encodeURIComponent(у)
          : у;
        window.__wsЛог.push(у + ' → ' + нов);
        super(нов, прот);
      }
    };
  `;
}

test('e2e ICE-диагностика: звонок двух окон → разговор → #stDiag показывает живой срез getStats у обоих', { timeout: 240000 }, async (t) => {
  const pw = await import('playwright').catch(() => null);
  assert.ok(pw && pw.chromium, 'Playwright обязателен для CI ICE e2e');

  const стенд = await поднятьСтенд();
  const ссылка = 'http://127.0.0.1:' + стенд.порт + '/СИНГУЛЯР_22_СВЯЗЬ.html?зал=ТЕСТ1';
  let браузер = null, последняя = null;
  for (const канал of [null, 'chrome', 'msedge']) {
    try {
      браузер = await pw.chromium.launch({
        headless: true,
        args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
        ...(канал ? { channel: канал } : {})
      });
      break;
    } catch (е) { последняя = е; }
  }
  assert.ok(браузер, 'нужен Chromium/Chrome/MS Edge для ICE e2e: ' + String(последняя).slice(0, 140));
  const журналы = [];
  try {
    const окна = [];
    for (let i = 0; i < 2; i++) {
      const контекст = await браузер.newContext();
      const стр = await контекст.newPage();
      стр.on('pageerror', (е) => журналы.push('окно' + i + ' pageerror: ' + String(е).slice(0, 160)));
      await стр.addInitScript(патчСтраницы('ws://127.0.0.1:' + стенд.порт));
      await стр.goto(ссылка, { waitUntil: 'domcontentloaded', timeout: 45000 });
      окна.push(стр);
    }

    /* зал один: оба окна в TEST1 и видят друг друга по релею */
    await Promise.all(окна.map((стр) => стр.waitForFunction(() => {
      const сетка = document.getElementById('callList');
      return сетка && сетка.querySelectorAll('button').length >= 2;
    }, { timeout: 120000 })));

    /* панель звонка — details-спойлер дома: раскрываем, как это делает
       человек («открыть панель»), иначе кнопки зала невидимы для клика */
    await окна[0].evaluate(() => document.querySelectorAll('details').forEach((д) => { д.open = true; }));
    await окна[1].evaluate(() => document.querySelectorAll('details').forEach((д) => { д.open = true; }));

    /* окно A звонит: первая кнопка аудиозвонка («звук · имя чужого»);
       сетка перерисовывается по статусам — кликаем свежую кнопку */
    const кнопкаЗвонка = окна[0].locator('#callList button', { hasText: 'звук · ' }).first();
    await кнопкаЗвонка.click({ timeout: 30000 });

    /* окно B видит входящий и принимает */
    await окна[1].waitForFunction(() => {
      const с = document.getElementById('stCall');
      return с && /ВХОДЯЩИЙ ЗВОНОК/.test(с.textContent);
    }, { timeout: 45000 });
    await окна[1].evaluate(() => { document.querySelectorAll('details').forEach((д) => { д.open = true; }); });
    await окна[1].locator('#btnAccept').click({ timeout: 30000 });

    /* разговор у обоих */
    await Promise.all(окна.map((стр) => стр.waitForFunction(() => {
      const с = document.getElementById('stCall');
      return с && /ЗВОНОК: разговор/.test(с.textContent);
    }, { timeout: 60000 })));

    /* Диагностика обязана быть видимой у обоих. На CI без доступного
       STUN-маршрута допустимо честное «ещё не сошёлся»; запрещено
       выдумывать задержку или путь до появления nominated-пары. */
    await Promise.all(окна.map((стр, i) => стр.waitForFunction(() => {
      const д = document.getElementById('stDiag');
      return д && !д.hidden && /СВЯЗЬ:/.test(д.textContent) &&
        (/путь:/.test(д.textContent) || /ICE ещё не сошёлся/.test(д.textContent));
    }, { timeout: 90000 }).catch(async () => {
      const т = await окна[i].locator('#stDiag').textContent().catch(() => '(нет)');
      throw new Error('окно ' + i + ': диагностика не показана; stDiag=«' + т + '»');
    })));

    /* Если ICE сошёлся — проверяем полный срез. Иначе проверяем
       явное состояние ожидания без ложных метрик. */
    for (let i = 0; i < 2; i++) {
      const т = await окна[i].locator('#stDiag').textContent();
      if (/путь:/.test(т)) {
        assert.match(т, /задержка:/, 'окно ' + i + ': задержка названа');
      } else {
        assert.match(т, /ICE ещё не сошёлся/, 'окно ' + i + ': ожидание названо честно');
        assert.doesNotMatch(т, /задержка:\\s*\\d+|путь:/, 'окно ' + i + ': неподтверждённые метрики не выдуманы');
      }
    }
    /* завершение скрывает строку: конец разговора — конец диагностики */
    await окна[0].evaluate(() => { document.querySelectorAll('details').forEach((д) => { д.open = true; }); });
    await окна[0].locator('#btnEnd').click({ timeout: 30000 });
    await окна[0].waitForFunction(() => {
      const д = document.getElementById('stDiag');
      return д && д.hidden && !д.textContent;
    }, { timeout: 30000 });
  } catch (е) {
    if (журналы.length) console.log('  pageerror:\n  ' + журналы.slice(0, 12).join('\n  '));
    throw е;
  } finally {
    await браузер.close().catch(() => {});
    стенд.сервер.close();
  }
});

test('e2e TURN relay-only: два независимых Chromium peer соединяются через coturn и выбирают relay candidates', { timeout: 240000 }, async (t) => {
  if (process.env.S22_REQUIRE_TURN !== '1') { t.skip('TURN integration запускается только в CI с S22_REQUIRE_TURN=1'); return; }
  const pw = await import('playwright').catch(() => null);
  assert.ok(pw && pw.chromium, 'Playwright Chromium обязателен для TURN integration');
  const turnHost = Object.values(networkInterfaces()).flat().filter(x => x && x.family === 'IPv4' && !x.internal).map(x => x.address)[0] || '127.0.0.1';
  const turn = spawn('turnserver', ['-n', '--userdb=/tmp/s22-turn-ci.db', '--listening-ip=0.0.0.0', '--relay-ip=' + turnHost, '--listening-port=3478', '--min-port=49160', '--max-port=49200', '--lt-cred-mech', '--realm=singulyar.test', '--user=ci:ci-secret', '--fingerprint', '--verbose', '--no-cli', '--no-tls', '--no-dtls', '--log-file=stdout'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let turnLog = '';
  turn.stdout.on('data', b => { turnLog += String(b).slice(-2000); });
  turn.stderr.on('data', b => { turnLog += String(b).slice(-2000); });
  let браузер = null, стенд = null;
  try {
    await new Promise(resolve => setTimeout(resolve, 1500));
    assert.equal(turn.exitCode, null, 'coturn должен стартовать: ' + turnLog.slice(-1000));
    console.log('  coturn host=' + turnHost + ' log=' + turnLog.slice(-1200));
    стенд = await поднятьСтенд();
    for (const канал of [null, 'chrome', 'msedge']) {
      try { браузер = await pw.chromium.launch({ headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'], ...(канал ? { channel: канал } : {}) }); break; } catch (е) {}
    }
    assert.ok(браузер, 'нужен Chromium/Chrome/MS Edge для TURN e2e');
    const runtimeCfg = { expiresAt: Date.now() + 5 * 60 * 1000, iceTransportPolicy: 'relay', iceServers: [{ urls: ['turn:' + turnHost + ':3478?transport=udp', 'turn:' + turnHost + ':3478?transport=tcp'], username: 'ci', credential: 'ci-secret' }] };
    const cfg = ядроS22().rtcConfig(runtimeCfg, Date.now());
    const ссылка = 'http://127.0.0.1:' + стенд.порт + '/СИНГУЛЯР_22_СВЯЗЬ.html';
    const окна = [];
    for (let i = 0; i < 2; i++) {
      const контекст = await браузер.newContext();
      const стр = await контекст.newPage();
      стр.on('pageerror', е => console.log('  TURN pageerror окно' + i + ': ' + String(е)));
      await стр.goto(ссылка, { waitUntil: 'domcontentloaded', timeout: 45000 });
      окна.push(стр);
    }
    const offer = await окна[0].evaluate(async cfg => {
      const pc = window.__turnPc = new RTCPeerConnection(cfg);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      window.__turnStream = stream;
      pc.addTrack(stream.getAudioTracks()[0], stream);
      const dc = window.__turnDc = pc.createDataChannel('turn-probe');
      await pc.setLocalDescription(await pc.createOffer());
      if (pc.iceGatheringState !== 'complete') await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('ICE gathering timeout: ' + pc.iceGatheringState)), 30000); const check = () => { if (pc.iceGatheringState === 'complete') { clearTimeout(timer); pc.removeEventListener('icegatheringstatechange', check); resolve(); } }; pc.addEventListener('icegatheringstatechange', check); check(); });
      return { type: pc.localDescription.type, sdp: pc.localDescription.sdp };
    }, cfg);
    const answer = await окна[1].evaluate(async ({ cfg, offer }) => {
      const pc = window.__turnPc = new RTCPeerConnection(cfg);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      window.__turnStream = stream;
      pc.addTrack(stream.getAudioTracks()[0], stream);
      pc.ondatachannel = e => { window.__turnDc = e.channel; };
      await pc.setRemoteDescription(offer);
      await pc.setLocalDescription(await pc.createAnswer());
      if (pc.iceGatheringState !== 'complete') await new Promise(resolve => pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') resolve(); }));
      return { type: pc.localDescription.type, sdp: pc.localDescription.sdp };
    }, { cfg, offer });
    await окна[0].evaluate(async answer => { await window.__turnPc.setRemoteDescription(answer); }, answer);
    await Promise.all(окна.map((стр, i) => стр.waitForFunction(() => window.__turnPc && window.__turnPc.connectionState === 'connected', null, { timeout: 90000 }).catch(async () => {
      const state = await стр.evaluate(() => ({ connection: window.__turnPc?.connectionState, ice: window.__turnPc?.iceConnectionState, gathering: window.__turnPc?.iceGatheringState }));
      throw new Error('TURN peer ' + i + ' не соединился: ' + JSON.stringify(state) + '; coturn=' + turnLog.slice(-800));
    })));
    const stats = await Promise.all(окна.map(стр => стр.evaluate(async () => {
      const report = await window.__turnPc.getStats();
      let pair = null;
      for (const row of report.values()) if (row.type === 'transport' && row.selectedCandidatePairId) pair = report.get(row.selectedCandidatePairId);
      if (!pair) pair = [...report.values()].find(row => row.type === 'candidate-pair' && row.state === 'succeeded' && (row.nominated || row.selected));
      const local = pair && report.get(pair.localCandidateId);
      const remote = pair && report.get(pair.remoteCandidateId);
      return { state: window.__turnPc.connectionState, ice: window.__turnPc.iceConnectionState, local: local && local.candidateType, remote: remote && remote.candidateType, pairState: pair && pair.state };
    })));
    for (let i = 0; i < stats.length; i++) assert.equal(stats[i].local, 'relay', 'peer ' + i + ' обязан выбрать local relay candidate: ' + JSON.stringify(stats[i]) + '; coturn=' + turnLog.slice(-1200));
    for (let i = 0; i < stats.length; i++) assert.equal(stats[i].state, 'connected', 'peer ' + i + ' должен иметь connected transport');
    /* Закрываем сырой TURN probe до запуска приложения: иначе четыре
       одновременных fake-media peer конкурируют за ресурсы Chromium. */
    await Promise.all(окна.map(стр => стр.context().close()));
    /* Теперь проверяем именно приложение ·22 поверх TURN, а не только голый RTCPeerConnection.
       Два окна проходят штатный звонок, затем один peer теряет ICE и инициируется restart. */
    const окнаПриложения = [];
    const ссылкаПриложения = 'http://127.0.0.1:' + стенд.порт + '/СИНГУЛЯР_22_СВЯЗЬ.html?зал=TURN1';
    for (let i = 0; i < 2; i++) {
      const контекст = await браузер.newContext();
      const стр = await контекст.newPage();
      стр.on('pageerror', е => console.log('  TURN app pageerror окно' + i + ': ' + String(е)));
      await стр.addInitScript(патчСтраницы('ws://127.0.0.1:' + стенд.порт, runtimeCfg));
      await стр.goto(ссылкаПриложения, { waitUntil: 'domcontentloaded', timeout: 45000 });
      окнаПриложения.push(стр);
    }
    /* ?зал= только подставляет код. Вход в зал — отдельное явное действие
       приложения; нажимаем штатную кнопку в обоих независимых окнах. */
    await Promise.all(окнаПриложения.map(async (стр, i) => {
      await стр.waitForFunction(() => {
        const поле = document.getElementById('inCode');
        const кнопка = document.getElementById('btnOpen');
        return поле && поле.value === 'TURN1' && кнопка && !кнопка.disabled;
      }, { timeout: 30000 }).catch(async () => {
        const состояние = await стр.evaluate(() => ({
          code: document.getElementById('inCode')?.value,
          button: document.getElementById('btnOpen')?.outerHTML,
          relay: document.getElementById('stRelay')?.textContent
        }));
        throw new Error('TURN app окно ' + i + ': код приглашения не подготовлен: ' + JSON.stringify(состояние));
      });
      await стр.locator('#btnOpen').click();
    }));
    await Promise.all(окнаПриложения.map((стр, i) => стр.waitForFunction(() => {
      const сетка = document.getElementById('callList');
      return сетка && сетка.querySelectorAll('button').length >= 2;
    }, { timeout: 120000 }).catch(async () => {
      const состояние = await стр.evaluate(() => ({
        title: document.title,
        room: document.getElementById('roomName')?.textContent,
        call: document.getElementById('stCall')?.textContent,
        buttons: document.getElementById('callList')?.querySelectorAll('button').length ?? -1,
        body: document.body.innerText.slice(0, 900)
      }));
      throw new Error('TURN app окно ' + i + ': peers не появились в зале: ' + JSON.stringify(состояние));
    })));
    await Promise.all(окнаПриложения.map(стр => стр.evaluate(() =>
      document.querySelectorAll('details').forEach(д => { д.open = true; })
    )));
    await окнаПриложения[0].locator('#callList button', { hasText: 'звук · ' }).first().click({ timeout: 30000 });
    await окнаПриложения[1].waitForFunction(() => /ВХОДЯЩИЙ ЗВОНОК/.test(document.getElementById('stCall')?.textContent || ''), { timeout: 45000 });
    await окнаПриложения[1].locator('#btnAccept').click({ timeout: 30000 });
    await Promise.all(окнаПриложения.map(стр => стр.waitForFunction(() =>
      /ЗВОНОК: разговор/.test(document.getElementById('stCall')?.textContent || ''), { timeout: 60000 }
    )));
    await Promise.all(окнаПриложения.map((стр, i) => стр.waitForFunction(() => {
      const d = document.getElementById('stDiag');
      return d && !d.hidden && /задержка:/.test(d.textContent) && /путь:/.test(d.textContent);
    }, { timeout: 90000 }).catch(async () => {
      const state = await стр.evaluate(async () => {
        const pc = window.__rtcCallPeers[0];
        const cfg = pc?.getConfiguration?.();
        const report = pc ? await pc.getStats().catch(() => null) : null;
        const candidates = report ? [...report.values()].filter(x => x.type === 'local-candidate' || x.type === 'remote-candidate').map(x => ({type:x.candidateType,protocol:x.protocol,address:x.address,port:x.port})) : [];
        return {
          diag: document.getElementById('stDiag')?.textContent,
          call: document.getElementById('stCall')?.textContent,
          relay: document.getElementById('stRelay')?.textContent,
          ice: pc?.iceConnectionState, connection: pc?.connectionState, gathering: pc?.iceGatheringState,
          policy: cfg?.iceTransportPolicy, servers: cfg?.iceServers?.map(x => ({urls:x.urls,username:!!x.username,credential:!!x.credential})),
          localSdpCandidates: (pc?.localDescription?.sdp?.match(/a=candidate:/g)||[]).length,
          remoteSdpCandidates: (pc?.remoteDescription?.sdp?.match(/a=candidate:/g)||[]).length,
          candidates
        };
      });
      throw new Error('TURN app окно ' + i + ': ICE не сошёлся до restart: ' + JSON.stringify(state));
    })));

    await Promise.all(окнаПриложения.map(стр => стр.evaluate(() => {
      const pc = window.__rtcCallPeers[0];
      if (!pc || typeof pc.oniceconnectionstatechange !== 'function') throw new Error('TURN app: RTCPeerConnection звонка не перехвачен');
      Object.defineProperty(pc, 'iceConnectionState', { configurable: true, get: () => 'failed' });
      try { pc.oniceconnectionstatechange(); } finally { delete pc.iceConnectionState; }
    })));
    await Promise.race(окнаПриложения.map(стр => стр.waitForFunction(() =>
      window.__rtcOfferOptions.some(опции => опции.iceRestart === true), { timeout: 30000 }
    )));
    const offersRestart = await Promise.all(окнаПриложения.map(стр => стр.evaluate(() =>
      window.__rtcOfferOptions.filter(опции => опции.iceRestart === true).length
    )));
    assert.equal(offersRestart.reduce((n, x) => n + x, 0), 1, 'TURN app: ровно один restart offer — glare отсутствует');
    await Promise.all(окнаПриложения.map((стр, i) => стр.waitForFunction(() => {
      const pc = window.__rtcCallPeers[0];
      return pc && pc.signalingState === 'stable' && window.__rtcRemoteTypes.length >= 2;
    }, { timeout: 30000 }).catch(async () => {
      const state = await стр.evaluate(() => ({ signalingState: window.__rtcCallPeers[0]?.signalingState, remoteTypes: window.__rtcRemoteTypes }));
      throw new Error('TURN app окно ' + i + ': restart offer/answer не завершился — ' + JSON.stringify(state));
    })));
    const remoteTypesApp = await Promise.all(окнаПриложения.map(стр => стр.evaluate(() => window.__rtcRemoteTypes)));
    assert.equal(remoteTypesApp.reduce((n, xs) => n + xs.filter(t => t === 'offer').length, 0), 2, 'TURN app: оба peer получили initial и restart offer');
    assert.equal(remoteTypesApp.reduce((n, xs) => n + xs.filter(t => t === 'answer').length, 0), 2, 'TURN app: оба peer завершили initial и restart answer');
    await Promise.all(окнаПриложения.map((стр, i) => стр.waitForFunction(() => {
      const pc = window.__rtcCallPeers[0];
      return pc && (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed');
    }, { timeout: 60000 }).catch(async () => {
      const state = await стр.evaluate(() => ({ connection: window.__rtcCallPeers[0]?.connectionState, ice: window.__rtcCallPeers[0]?.iceConnectionState }));
      throw new Error('TURN app окно ' + i + ': ICE не восстановился после restart — ' + JSON.stringify(state));
    })));
    const appStats = await Promise.all(окнаПриложения.map(стр => стр.evaluate(async () => {
      const pc = window.__rtcCallPeers[0], report = await pc.getStats();
      let pair = null;
      for (const row of report.values()) if (row.type === 'transport' && row.selectedCandidatePairId) pair = report.get(row.selectedCandidatePairId);
      if (!pair) pair = [...report.values()].find(row => row.type === 'candidate-pair' && row.state === 'succeeded' && (row.nominated || row.selected));
      const local = pair && report.get(pair.localCandidateId);
      return { connection: pc.connectionState, ice: pc.iceConnectionState, local: local && local.candidateType };
    })));
    for (let i = 0; i < appStats.length; i++) {
      assert.equal(appStats[i].local, 'relay', 'TURN app peer ' + i + ' должен остаться на relay после restart: ' + JSON.stringify(appStats[i]));
      assert.equal(appStats[i].connection, 'connected', 'TURN app peer ' + i + ' должен восстановить connected');
    }
    await окнаПриложения[0].evaluate(() => document.querySelectorAll('details').forEach(д => { д.open = true; }));
    await окнаПриложения[0].locator('#btnEnd').click({ timeout: 30000 });
  } finally {
    if (браузер) await браузер.close().catch(() => {});
    if (стенд) стенд.сервер.close();
    turn.kill('SIGTERM');
  }
});
