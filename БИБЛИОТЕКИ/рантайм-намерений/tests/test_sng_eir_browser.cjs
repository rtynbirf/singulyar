'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '../../..');
const EIR_ORIGIN = 'http://127.0.0.1:8765';
const PAGE_ORIGIN = 'http://127.0.0.1:8834';
const PHRASE = 'Объясни сложную тему простыми словами';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(url, label) {
  for (let i = 0; i < 60; i++) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch (_) {}
    await pause(200);
  }
  throw new Error(label + ' did not become ready');
}

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sng-eir-e2e-'));
  const db = path.join(temp, 'eir.sqlite3');
  const src = path.join(ROOT, 'БИБЛИОТЕКИ/рантайм-намерений/src');
  const env = { ...process.env, PYTHONPATH: src + (process.env.PYTHONPATH ? path.delimiter + process.env.PYTHONPATH : '') };
  const eir = spawn('python3', ['-m', 'local_eir_http', '--db', db, '--host', '127.0.0.1', '--port', '8765',
    '--allow-origin', PAGE_ORIGIN], { cwd: ROOT, env, stdio: 'ignore' });
  const site = spawn('python3', ['-m', 'http.server', '8834', '--bind', '127.0.0.1', '--directory', ROOT],
    { cwd: ROOT, stdio: 'ignore' });
  let browser;
  try {
    await Promise.all([
      waitFor(EIR_ORIGIN + '/health', 'local EIR'),
      waitFor(PAGE_ORIGIN + '/index.html', 'SINGULAR page')
    ]);
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    let postedBody = null;
    page.on('request', request => {
      if (request.url() === EIR_ORIGIN + '/v1/agent-messages') postedBody = request.postData();
    });

    await page.goto(PAGE_ORIGIN + '/index.html', { waitUntil: 'networkidle' });
    await page.locator('#намерениеВвод').fill(PHRASE);
    await page.locator('#намерениеФорма button[type="submit"]').click();
    const route = page.locator('#намерениеОтвет a').first();
    await route.waitFor({ state: 'visible', timeout: 10000 });
    assert.match(await route.getAttribute('href'), /СИНГУЛЯР_21_ОБЩЕНИЕ\.html/,
      'the live SNG router should select the existing s21 door');

    const handoff = page.locator('#намерениеОтвет button').filter({ hasText: 'Передать предложение в локальный EIR' });
    await handoff.waitFor({ state: 'visible', timeout: 5000 });
    const responsePromise = page.waitForResponse(response =>
      response.url() === EIR_ORIGIN + '/v1/agent-messages' && response.request().method() === 'POST',
      { timeout: 10000 });
    await handoff.click();
    const response = await responsePromise;
    const receipt = await response.json();

    assert.equal(response.status(), 202);
    assert.equal(receipt.transport_state, 'accepted_by_eir');
    assert.equal(receipt.status, 'PARTIAL');
    assert.equal(receipt.runtime_state, 'CONFIRMED');
    assert.equal(receipt.capability_id, 'singulyar.intent.route.v1');
    assert.ok(postedBody, 'browser must POST an Agent-Message to the Python endpoint');
    const envelope = JSON.parse(postedBody);
    assert.equal(envelope.schema_version, 'agent-message/0.1');
    assert.equal(envelope.constraints.payload.module_id, 's21');
    assert.equal(envelope.constraints.expected.module_id, 's21');
    assert.ok(!postedBody.includes(PHRASE), 'raw human text must stay in the browser');
    await page.waitForFunction(() =>
      document.querySelector('#намерениеОтвет [role="status"]')?.textContent.includes('Локальный EIR принял маршрут'),
      null, { timeout: 5000 });

    console.log('PASS: browser SNG → Agent-Message/0.1 → loopback Python EIR → SQLite readback CONFIRMED');
  } finally {
    if (browser) await browser.close();
    eir.kill('SIGTERM');
    site.kill('SIGTERM');
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
