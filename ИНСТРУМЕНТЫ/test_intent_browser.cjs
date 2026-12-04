/* Браузерный E2E: главная → дверь ·21 → правило-ответ → копирование. */
'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const ORIGIN = 'http://127.0.0.1:8833';
const QUERY = 'Объясни сложную тему простыми словами';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function clickAtClearViewport(locator) {
  await locator.evaluate(el => {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (hit !== el && !el.contains(hit)) {
      throw new Error('Кнопка перекрыта в рабочей области: ' + (hit && (hit.id || hit.tagName)));
    }
  });
  await locator.click();
}

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const response = await fetch(ORIGIN + '/index.html');
      if (response.ok) return;
    } catch (_) {}
    await pause(200);
  }
  throw new Error('Локальный HTTP-сервер не поднялся за 10 секунд');
}

async function main() {
  const server = spawn('python3', ['-m', 'http.server', '8833', '--bind', '127.0.0.1', '--directory', ROOT], {
    stdio: 'ignore'
  });
  let browser;
  try {
    await waitForServer();
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ORIGIN });
    const page = await context.newPage();

    await page.goto(ORIGIN + '/index.html', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.SNG && typeof window.SNG.намерение === 'function');
    await page.locator('#намерениеВвод').fill(QUERY);
    await page.locator('#намерениеФорма button[type="submit"]').click();

    await page.waitForFunction(() => Array.from(document.querySelectorAll('#намерениеОтвет a'))
      .some(a => (a.getAttribute('href') || '').startsWith('СИНГУЛЯР_21_ОБЩЕНИЕ.html#запрос=')));
    await page.locator('#намерениеОтвет a').first().click();
    await page.waitForURL(url => decodeURIComponent(url.pathname).endsWith('СИНГУЛЯР_21_ОБЩЕНИЕ.html'));
    await page.waitForSelector('#мозг-ввод');
    await page.waitForFunction(q => document.querySelector('#мозг-ввод')?.value === q, QUERY);
    assert.equal(new URL(page.url()).hash, '', 'fragment с запросом должен очищаться после чтения');

    // Свободный запрос без модели не теряется: поле сохраняет исходную формулировку.
    await clickAtClearViewport(page.locator('#мозг-сказать'));
    await page.waitForFunction(() => document.querySelector('#мозг-статус')?.innerText.includes('Запрос оставлен в поле'), null, { timeout: 15000 });
    assert.equal(await page.locator('#мозг-ввод').inputValue(), QUERY, 'запрос без модели должен остаться в поле');

    // Команда правила работает без загрузки модели: проверяем реальный ответ и копирование.
    await page.locator('#мозг-ввод').fill('что ты умеешь');
    await page.locator('#мозг-сказать').click();
    await page.waitForFunction(() => document.querySelector('#мозг-лог')?.innerText.includes('Команды:'), null, { timeout: 15000 });

    const answer = page.locator('#мозг-лог .msg').filter({ hasText: 'Команды:' }).first();
    const answerText = await answer.innerText();
    assert.match(answerText, /Команды:/, 'правило-слой должен выдать содержательный ответ');
    await answer.getByRole('button', { name: 'копировать ответ' }).click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(copied, /Команды:/, 'в буфер должен попасть текст ответа');
    assert.match(await page.locator('#мозг-статус').innerText(), /Ответ скопирован/, 'интерфейс должен подтвердить копирование');
    assert.equal(await page.locator('#мозг-ввод').inputValue(), '', 'после успешного ответа поле очищается');

    console.log('PASS: home → s21 fragment handoff → rule-layer answer → clipboard copy');
  } finally {
    if (browser) await browser.close();
    server.kill('SIGTERM');
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
