import assert from 'node:assert/strict';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true });
const errors = [];
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));

  const response = await page.goto('http://127.0.0.1:4173/СИНГУЛЯР_32_СЦЕНА.html', {
    waitUntil: 'domcontentloaded'
  });
  assert.equal(response?.status(), 200, 'S32 scene responds with HTTP 200');
  await page.waitForFunction(() => !!window.S32_PRODUCTION_ENGINE && !!document.getElementById('canvas'));

  const initial = await page.evaluate(() => {
    const engine = window.S32_PRODUCTION_ENGINE;
    const profile = engine.profiles['VfnGUIhaK2Y'];
    const identity = engine.validateWorldIdentity(profile);
    const frame = engine.update({ songId: 'VfnGUIhaK2Y', time: 0, energy: 0.5 });
    return {
      version: engine.version,
      identity,
      provenance: profile.provenance.status,
      frame,
      houseCount: document.querySelectorAll('#canvas > #s32House').length,
      decorCount: document.querySelectorAll('#s32House > #s32Decor > *').length,
      skin: document.getElementById('canvas').dataset.s32Skin,
      selectorCount: document.querySelectorAll('#panelCtl #s32SkinSelect').length
    };
  });
  assert.equal(initial.version, '1.8.0');
  assert.equal(initial.identity.status, 'PASS');
  assert.equal(initial.provenance, 'PARTIAL', 'unknown original authorship remains explicit');
  assert.equal(initial.frame.worldIdentity.status, 'PROVISIONAL');
  assert.equal(initial.frame.provenanceStatus, 'PARTIAL');
  assert.equal(initial.houseCount, 1, 'engine mounts exactly one host into the existing canvas');
  assert.ok(initial.decorCount > 0, 'authored scenic layer mounts');
  assert.equal(initial.skin, 'threshold-of-possibility');
  assert.equal(initial.selectorCount, 1, 'existing control panel owns the skin selector');

  const later = await page.evaluate(() => {
    const frame = window.S32_PRODUCTION_ENGINE.update({
      songId: 'VfnGUIhaK2Y', time: 75, energy: 0.25
    });
    return {
      frame,
      skin: document.getElementById('canvas')?.dataset.s32Skin
    };
  });
  assert.equal(later.frame.scriptBeat, 'flight', 'scene follows the song timeline');
  assert.equal(later.frame.visualSkin, 'threshold-of-possibility');
  assert.equal(later.skin, later.frame.visualSkin, 'rendered host publishes the selected skin in the same update');

  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 30000 });
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => !!window.S32_PRODUCTION_ENGINE, null, { timeout: 30000 });
  const offline = await page.evaluate(() => window.S32_PRODUCTION_ENGINE.update({
    songId: 'VfnGUIhaK2Y', time: 75, energy: 0.25
  }));
  assert.equal(offline.visualSkin, 'threshold-of-possibility', 'engine and profile load from the offline cache');
  assert.equal(offline.scriptBeat, 'flight');
  assert.deepEqual(errors, [], 'no uncaught page errors');
  await context.setOffline(false);
  await context.close();
  console.log('S32 production browser regression: OK');
} finally {
  await browser.close();
}
