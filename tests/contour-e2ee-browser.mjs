import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');

const browser = await chromium.launch({ headless: true });
const errors = [];
const secretText = 'СИНГУЛЯР E2EE browser round-trip · не открытый текст';
const url = 'http://127.0.0.1:4173/СИНГУЛЯР_53_СВЯЗЬ_ЧЕЛОВЕКА.html';

try {
  const context = await browser.newContext();
  await context.addInitScript(() => {
    const proto = window.RTCDataChannel && window.RTCDataChannel.prototype;
    if (!proto || proto.__sngWireWrapped) return;
    const originalSend = proto.send;
    Object.defineProperty(proto, '__sngWireWrapped', { value: true });
    proto.send = function (data) {
      window.__sngWire = window.__sngWire || [];
      window.__sngWire.push(typeof data === 'string' ? data : '[binary]');
      return originalSend.call(this, data);
    };
  });

  const a = await context.newPage();
  const b = await context.newPage();
  for (const page of [a, b]) page.on('pageerror', e => errors.push(e.message));

  const [ra, rb] = await Promise.all([
    a.goto(url, { waitUntil: 'domcontentloaded' }),
    b.goto(url, { waitUntil: 'domcontentloaded' })
  ]);
  assert.equal(ra?.status(), 200, 'initiator page loads');
  assert.equal(rb?.status(), 200, 'receiver page loads');
  await Promise.all([
    a.locator('#k13-init').waitFor(),
    b.locator('#k13-accept').waitFor()
  ]);

  // Manual SDP exchange first. A new SDP peer always invalidates prior SAS approval.
  await a.locator('#k13-init').click();
  await a.waitForFunction(() => {
    try { return JSON.parse(document.querySelector('#k13-токен').value).type === 'offer'; }
    catch (_) { return false; }
  }, null, { timeout: 25000 });
  const offer = await a.locator('#k13-токен').inputValue();
  await b.locator('#k13-токен').fill(offer);
  await b.locator('#k13-accept').click();
  await b.waitForFunction(() => {
    try { return JSON.parse(document.querySelector('#k13-токен').value).type === 'answer'; }
    catch (_) { return false; }
  }, null, { timeout: 25000 });
  const answer = await b.locator('#k13-токен').inputValue();
  await a.locator('#k13-токен').fill(answer);
  await a.locator('#k13-handshake').click();
  await Promise.all([
    a.waitForFunction(() => document.querySelector('#k13-статус').textContent.includes('Канал v1.3 ОТКРЫТ'), null, { timeout: 30000 }),
    b.waitForFunction(() => document.querySelector('#k13-статус').textContent.includes('Канал v1.3 ОТКРЫТ'), null, { timeout: 30000 })
  ]);

  // Create ephemeral ECDH identities and exchange only public keys.
  await Promise.all([a.locator('#k13-ключи').click(), b.locator('#k13-ключи').click()]);
  await Promise.all([
    a.waitForFunction(() => document.querySelector('#k13-мойПуб').value.length > 40),
    b.waitForFunction(() => document.querySelector('#k13-мойПуб').value.length > 40)
  ]);
  const [aPub, bPub] = await Promise.all([
    a.locator('#k13-мойПуб').inputValue(),
    b.locator('#k13-мойПуб').inputValue()
  ]);
  await Promise.all([
    a.locator('#k13-чужПуб').fill(bPub),
    b.locator('#k13-чужПуб').fill(aPub)
  ]);
  await Promise.all([
    a.locator('#k13-сессияКнопка').click(),
    b.locator('#k13-сессияКнопка').click()
  ]);
  await Promise.all([
    a.waitForFunction(() => /[A-F0-9]{32}/.test(document.querySelector('#k13-сессияСтатус').textContent)),
    b.waitForFunction(() => /[A-F0-9]{32}/.test(document.querySelector('#k13-сессияСтатус').textContent))
  ]);
  const [aStatus, bStatus] = await Promise.all([
    a.locator('#k13-сессияСтатус').innerText(),
    b.locator('#k13-сессияСтатус').innerText()
  ]);
  const fingerprint = text => text.match(/[A-F0-9]{32}/)?.[0];
  assert.ok(fingerprint(aStatus), 'initiator exposes full SAS fingerprint');
  const firstFingerprint = fingerprint(aStatus);
  assert.equal(firstFingerprint, fingerprint(bStatus), 'both peers derive the same SAS fingerprint');
  assert.equal(await a.locator('#k13-отправить').isDisabled(), true, 'sending stays blocked before human SAS confirmation');
  assert.equal(await b.locator('#k13-отправить').isDisabled(), true, 'receiver sending stays blocked before human SAS confirmation');

  // Only one side confirms the fingerprint: the receiver must hold the encrypted packet.
  await a.locator('#k13-сверено').check();
  await a.waitForFunction(() => !document.querySelector('#k13-отправить').disabled);
  await a.evaluate(async text => {
    const store = new window.SingulyarStore();
    await store.init();
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    const sha256 = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
    await store.saveObject({
      schema: 'singulyar.v1.0/object.json',
      id: 'browser-e2e-' + crypto.randomUUID(),
      kind: 'human_message',
      createdAt: new Date().toISOString(),
      recipient: 'получатель E2E',
      payload: { text },
      manifest: { sha256, байты: new TextEncoder().encode(text).length },
      delivery: { state: 'locally_saved', observed_at: new Date().toISOString() }
    });
  }, secretText);
  await a.locator('#k13-отправить').click();
  await b.waitForFunction(() => document.querySelector('#k13-лог').textContent.includes('Зашифрованный конверт удержан'), null, { timeout: 15000 });
  assert.equal((await b.locator('#k13-лог').textContent()).includes(secretText), false,
    'unverified receiver does not display or acknowledge the message');

  // After the receiver personally confirms the same SAS, encrypted delivery and encrypted ACK complete.
  await b.locator('#k13-сверено').check();
  await b.waitForFunction(() => !document.querySelector('#k13-отправить').disabled);
  await a.locator('#k13-отправить').click();
  await b.waitForFunction(() => document.querySelector('#k13-лог').textContent.includes('Объект принят шифром'), null, { timeout: 15000 });
  assert.ok((await b.locator('#k13-лог').textContent()).includes(secretText), 'receiver renders decrypted message text after SAS verification');
  await a.waitForFunction(() => document.querySelector('#k13-лог').textContent.includes('ACK (шифр) получен'), null, { timeout: 15000 });
  const wire = await a.evaluate(() => window.__sngWire || []);
  assert.ok(wire.length > 0, 'DataChannel carried at least one packet');
  assert.ok(wire.every(packet => {
    try { return JSON.parse(packet).тип === 'шифр'; } catch (_) { return false; }
  }), 'all DataChannel payloads are encrypted envelopes');
  assert.ok(!JSON.stringify(wire).includes(secretText), 'plaintext never appears on the DataChannel');

  // Closing one side invalidates the remote side's approval too.
  await a.locator('#k13-close').click();
  await b.waitForFunction(() =>
    document.querySelector('#k13-сверено').disabled &&
    document.querySelector('#k13-отправить').disabled,
    null, { timeout: 10000 }
  );

  // Re-establish a fresh transport after a deliberate close; trust and keys must be renewed.
  await a.locator('#k13-init').click();
  await a.waitForFunction(() => {
    try { return JSON.parse(document.querySelector('#k13-токен').value).type === 'offer'; }
    catch (_) { return false; }
  }, null, { timeout: 25000 });
  const offer2 = await a.locator('#k13-токен').inputValue();
  await b.locator('#k13-токен').fill(offer2);
  await b.locator('#k13-accept').click();
  await b.waitForFunction(() => {
    try { return JSON.parse(document.querySelector('#k13-токен').value).type === 'answer'; }
    catch (_) { return false; }
  }, null, { timeout: 25000 });
  const answer2 = await b.locator('#k13-токен').inputValue();
  await a.locator('#k13-токен').fill(answer2);
  await a.locator('#k13-handshake').click();
  await Promise.all([
    a.waitForFunction(() => document.querySelector('#k13-статус').textContent.includes('Канал v1.3 ОТКРЫТ'), null, { timeout: 30000 }),
    b.waitForFunction(() => document.querySelector('#k13-статус').textContent.includes('Канал v1.3 ОТКРЫТ'), null, { timeout: 30000 })
  ]);
  assert.equal(await a.locator('#k13-отправить').isDisabled(), true, 'reconnected initiator must re-confirm SAS');
  assert.equal(await b.locator('#k13-отправить').isDisabled(), true, 'reconnected receiver must re-confirm SAS');

  await Promise.all([a.locator('#k13-ключи').click(), b.locator('#k13-ключи').click()]);
  await Promise.all([
    a.waitForFunction(() => document.querySelector('#k13-мойПуб').value.length > 40),
    b.waitForFunction(() => document.querySelector('#k13-мойПуб').value.length > 40)
  ]);
  const [aPub2, bPub2] = await Promise.all([
    a.locator('#k13-мойПуб').inputValue(),
    b.locator('#k13-мойПуб').inputValue()
  ]);
  await Promise.all([
    a.locator('#k13-чужПуб').fill(bPub2),
    b.locator('#k13-чужПуб').fill(aPub2)
  ]);
  await Promise.all([
    a.locator('#k13-сессияКнопка').click(),
    b.locator('#k13-сессияКнопка').click()
  ]);
  await Promise.all([
    a.waitForFunction(() => /[A-F0-9]{32}/.test(document.querySelector('#k13-сессияСтатус').textContent)),
    b.waitForFunction(() => /[A-F0-9]{32}/.test(document.querySelector('#k13-сессияСтатус').textContent))
  ]);
  const [aStatus2, bStatus2] = await Promise.all([
    a.locator('#k13-сессияСтатус').innerText(),
    b.locator('#k13-сессияСтатус').innerText()
  ]);
  const recoveredFingerprint = fingerprint(aStatus2);
  assert.ok(recoveredFingerprint);
  assert.equal(recoveredFingerprint, fingerprint(bStatus2), 'reconnected peers derive matching SAS');
  assert.notEqual(recoveredFingerprint, firstFingerprint, 'reconnection uses fresh ECDH keys and a new SAS');
  assert.equal(await a.locator('#k13-отправить').isDisabled(), true, 'fresh session remains gated before human approval');
  await Promise.all([
    a.locator('#k13-сверено').check(),
    b.locator('#k13-сверено').check()
  ]);
  await a.waitForFunction(() => !document.querySelector('#k13-отправить').disabled);
  const recoveryText = 'СИНГУЛЯР reconnect round-trip · новый сеанс после обрыва';
  const recoveryId = await a.evaluate(async text => {
    const store = new window.SingulyarStore();
    await store.init();
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    const sha256 = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
    const id = 'browser-recovery-' + crypto.randomUUID();
    await store.saveObject({
      schema: 'singulyar.v1.0/object.json',
      id,
      kind: 'human_message',
      createdAt: new Date().toISOString(),
      recipient: 'получатель после восстановления',
      payload: { text },
      manifest: { sha256, байты: new TextEncoder().encode(text).length },
      delivery: { state: 'locally_saved', observed_at: new Date().toISOString() }
    });
    return id;
  }, recoveryText);
  await a.locator('#k13-отправить').click();
  await b.waitForFunction(text => document.querySelector('#k13-лог').textContent.includes(text), recoveryText, { timeout: 15000 });
  assert.ok((await b.locator('#k13-лог').textContent()).includes(recoveryText), 'message is delivered after a fresh reconnect and SAS approval');
  await a.waitForFunction(id => document.querySelector('#k13-лог').textContent.includes(id.slice(0, 8)), recoveryId, { timeout: 15000 });
  assert.ok((await a.locator('#k13-лог').textContent()).includes('ACK (шифр) получен'), 'the recovered message receives its own encrypted ACK');

  // Editing the peer key invalidates the previous human approval.
  await a.locator('#k13-чужПуб').fill(aPub);
  assert.equal(await a.locator('#k13-сверено').isChecked(), false, 'peer-key edit clears SAS approval');
  assert.equal(await a.locator('#k13-отправить').isDisabled(), true, 'peer-key edit closes sending gate');

  assert.deepEqual(errors, [], 'both browser pages stay free of uncaught JavaScript errors');
  console.log('PASS: two-page WebRTC + ECDH/HKDF + SAS gate + AES-GCM payload + encrypted ACK + no plaintext on wire');
} finally {
  await browser.close();
}
