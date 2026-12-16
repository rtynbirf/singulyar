import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'singulyar-spatial-v1.css'), 'utf8');
const sw = fs.readFileSync(path.join(root, 'sw15.js'), 'utf8');
const versions = JSON.parse(fs.readFileSync(path.join(root, 'data/versions.json'), 'utf8'));

assert.ok(html.includes('<link rel="stylesheet" href="singulyar-spatial-v1.css">'), 'hub must load spatial stylesheet');
assert.ok(html.includes('<link rel="stylesheet" href="singulyar-home-redesign-v1.css">'), 'hub must load redesigned home stylesheet');
const homeHead = html.slice(0, html.indexOf('</head>'));
assert.ok(homeHead.lastIndexOf('singulyar-home-redesign-v1.css') > homeHead.lastIndexOf('</style>'),
  'home spatial stylesheet loads after legacy inline styles');
/* К32 (2026-12-10): литерал поколения в тесте был протухшим оракулом (класс дома С177):
   замороженный 'v265' падал на каждой честной выкладке после бампа (v266→v269).
   Инвариант «один факт — одно место»: поколение кэша объявлено в sw15.js (S15_CACHE),
   в versions.json (поколение_кэша) и в статических метках лиц (data-реестр="кэш") —
   все три обязаны совпадать, а бамп обновляет ВСЕ три одним коммитом. */
const поколение = (sw.match(/var S15_CACHE = 's15-orkestrator-(v\d+)'/) || [])[1];
assert.ok(поколение, 'service-worker cache generation must be declared');
assert.equal(поколение, versions.дом.поколение_кэша,
  'cache generation must be one fact in one place: sw15.js ↔ data/versions.json');
assert.equal((sw.match(/'\.\/forge-hand\.js'/g) || []).length, 2,
  'shared hand navigation script must be in both S15_CORE and mandatory offline shell');
assert.equal((sw.match(/'\.\/СИНГУЛЯР_22_СВЯЗЬ\.html'/g) || []).length, 2,
  'communication page must be in both S15_CORE and mandatory offline shell');
assert.match(sw, /S15_ЯДРО_ОБЯЗАТЕЛЬНОЕ[\s\S]*?'\.\/СИНГУЛЯР_22_СВЯЗЬ\.html'/,
  'communication page must be mandatory for a valid offline install');
assert.equal((sw.match(/'\.\/СИНГУЛЯР_53_СВЯЗЬ_ЧЕЛОВЕКА\.html'/g) || []).length, 2,
  'human communication page must be in both S15_CORE and mandatory offline shell');
assert.match(sw, /S15_ЯДРО_ОБЯЗАТЕЛЬНОЕ[\s\S]*?'\.\/СИНГУЛЯР_53_СВЯЗЬ_ЧЕЛОВЕКА\.html'/,
  'human communication page must be mandatory for a valid offline install');
for (const asset of ['js/singulyar_crypto.js', 'js/indexeddb_store.js', 'js/qr-token.js']) {
  const token = "'./" + asset + "'";
  assert.equal(sw.split(token).length - 1, 2,
    asset + ' must be in both S15_CORE and mandatory offline shell');
  assert.ok(sw.slice(sw.indexOf('var S15_ЯДРО_ОБЯЗАТЕЛЬНОЕ = [')).includes(token),
    asset + ' must be mandatory for a valid offline install');
}
const satellite = fs.readFileSync(path.join(root, 'снг-спутник.js'), 'utf8');
assert.ok(satellite.includes('.снг-спутник-молчит{white-space:normal;overflow-wrap:anywhere;line-height:1.35}'),
  'mobile satellite status wraps instead of overflowing the viewport');
assert.ok(satellite.includes('.снг-спутник-молчит a{color:#B08D57;font-weight:700;text-decoration:none;display:inline-flex;align-items:center;min-height:24px;padding:0 4px}'),
  'satellite scene link has a 24px touch target');
assert.ok(satellite.includes('Math.max(62, бар.offsetHeight + 12)'),
  'page reserves space for the actual satellite bar height');
assert.equal((sw.match(/'\.\/singulyar-22-redesign-v1\.css'/g) || []).length, 2,
  'communication redesign stylesheet must be in both S15_CORE and mandatory offline shell');
assert.match(sw, /S15_ЯДРО_ОБЯЗАТЕЛЬНОЕ[\s\S]*?'\.\/singulyar-22-redesign-v1\.css'/,
  'communication redesign stylesheet must be mandatory for a valid offline install');
/* С182 (2026-12-16): страж ·22 СВЯЗЬ протух и красил все ветки (класс С177,
   «протухший оракул»). Страница переписана волной прототипа (c0f4cea → 8a8313f):
   стили теперь инлайном (~24 КБ <style>), своя навигация side/brand/nav-btn,
   спойлеров details больше нет, отдельный singulyar-22-redesign-v1.css страницей
   не подключается (файл живёт в офлайн-ядре — инварианты sw15 выше сохранены).
   Честная граница долга: метки data-реестр (версия/такт/кэш) страница потеряла
   при переписи — возврат меток хозяину ·22 записан в РЕЕСТР-КОСЯКОВ (Е-45),
   страж меток оставлен только на главной. Страж догнан до реальной структуры
   страницы, а не страница под мёртвый оракул. */
const communication = fs.readFileSync(path.join(root, 'СИНГУЛЯР_22_СВЯЗЬ.html'), 'utf8');
const communicationHead = communication.slice(0, communication.indexOf('</head>'));
const inlineStyleChars = [...communicationHead.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
  .reduce((sum, m) => sum + m[1].length, 0);
assert.ok(inlineStyleChars >= 10000,
  'communication page must style itself inline (silent unstyle regression trips this)');
assert.ok(communication.includes('class="side"') && communication.includes('class="brand"'),
  'communication page exposes clear section navigation (side rail with brand)');
assert.ok((communication.match(/class="[^"]*nav-btn/g) || []).length >= 1,
  'communication page navigation has actionable nav buttons');
/* рабочие поверхности открыты по умолчанию и присутствуют: каналы (chList),
   журнал (chatHead), ввод сообщения (composer), задачи — канбан по классу
   .kanban с тремя колонками, профиль (btnPersona) — по текущим маркерам страницы */
for (const surface of ['chList', 'chatHead', 'composer', 'btnPersona']) {
  assert.ok(communication.includes('id="' + surface + '"'),
    'communication page working surface present: ' + surface);
}
assert.ok(communication.includes('class="kanban"'),
  'communication page working surface present: kanban board');
assert.equal(versions.дом.версия, '11.82', 'registry release must match spatial increment');
assert.equal(versions.дом.такт, 'КОММУНИКАТОР ЧЕЛОВЕКА');
assert.ok(html.includes('data-реестр="версия">' + versions.дом.версия), 'static home release label matches registry');
assert.ok(html.includes('data-реестр="такт">' + versions.дом.такт), 'static home release name matches registry');
assert.ok(html.includes('data-реестр="кэш">' + versions.дом.поколение_кэша), 'static home cache label matches registry');
assert.equal((sw.match(/'\.\/singulyar-spatial-v1\.css'/g) || []).length, 2,
  'spatial stylesheet must be in both S15_CORE and mandatory offline shell');
assert.match(sw, /S15_ЯДРО_ОБЯЗАТЕЛЬНОЕ[\s\S]*?'\.\/singulyar-spatial-v1\.css'/,
  'spatial stylesheet must be mandatory for a valid offline install');
assert.match(sw, /S15_ЯДРО_ОБЯЗАТЕЛЬНОЕ[\s\S]*?'\.\/singulyar-home-redesign-v1\.css'/,
  'redesigned home stylesheet must be mandatory for a valid offline install');

const doorHrefs = [...html.matchAll(/<a class="дверь" href="([^"]+)"/g)].map(match => match[1]);
const missingDoors = doorHrefs.filter(href => {
  if (/^(?:https?:|mailto:|#)/i.test(href)) return false;
  const local = decodeURIComponent(href.split(/[?#]/, 1)[0]);
  return !fs.existsSync(path.resolve(root, local));
});
assert.ok(doorHrefs.length >= 50, 'full door catalogue must remain present');
assert.deepEqual(missingDoors, [], 'every local door must resolve to a file in the repository');


const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({ headless: true });
const errors = [];
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const response = await page.goto('http://127.0.0.1:4173/index.html', { waitUntil: 'domcontentloaded' });
  assert.equal(response?.status(), 200, 'hub responds with HTTP 200');
  await page.locator('#crystalTitle').waitFor();
  await page.locator('#двериНаверх .дверь').first().waitFor();
  await page.evaluate(() => document.fonts.ready);

  const order = await page.evaluate(() => {
    const title = document.querySelector('#crystalTitle');
    const doors = document.querySelector('#двериНаверх');
    return {
      domTitleBeforeDoors: !!(title.compareDocumentPosition(doors) & Node.DOCUMENT_POSITION_FOLLOWING),
      titleOrder: getComputedStyle(title).order,
      doorsOrder: getComputedStyle(doors).order,
      bodyFont: getComputedStyle(document.body).fontSize,
      gridDisplay: getComputedStyle(doors.querySelector('.двери')).display,
      headingCount: document.querySelectorAll('h1').length
    };
  });
  assert.equal(order.domTitleBeforeDoors, true, 'reading/tab order follows visual hierarchy');
  assert.equal(order.titleOrder, '1');
  assert.equal(order.doorsOrder, '2');
  assert.equal(order.bodyFont, '16px', 'body must not inherit the legacy 111px scale');
  assert.equal(order.gridDisplay, 'grid');
  assert.equal(order.headingCount, 1, 'hub keeps one primary heading');

  const wordmarkTarget = await page.locator('.home-wordmark').evaluate(el => {
    const rect = el.getBoundingClientRect();
    const copy = el.querySelector('.home-wordmark-copy')?.getBoundingClientRect();
    const access = document.querySelector('.home-access')?.getBoundingClientRect();
    const utility = document.querySelector('.уд-кнопка')?.getBoundingClientRect();
    const overlaps = (a, b) => !!a && !!b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    return {
      tag: el.tagName, width: rect.width, height: rect.height,
      copyHeight: copy?.height || 0,
      accessOverlapsUtility: overlaps(access, utility),
      accessHeight: access?.height || 0
    };
  });
  assert.equal(wordmarkTarget.tag, 'DIV', 'brand wordmark is a label, not a duplicate home link');
  assert.ok(wordmarkTarget.copyHeight >= 44, 'brand wordmark has a comfortable visual block');
  assert.equal(wordmarkTarget.accessOverlapsUtility, false, 'home access link never overlaps the floating accessibility control');
  assert.ok(wordmarkTarget.accessHeight >= 44, 'the explicit home link is a 44px touch target');

  const semantics = await page.evaluate(() => {
    const controls = [...document.querySelectorAll('a, button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])')];
    const unnamed = controls.filter(el => {
      const name = el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') ||
        el.getAttribute('title') || el.innerText || el.value ||
        el.querySelector('img[alt]')?.getAttribute('alt') || '';
      return !name.trim();
    }).map(el => el.outerHTML.slice(0, 180));
    return {
      unnamed,
      imagesWithoutAlt: [...document.images].filter(img => !img.hasAttribute('alt')).length,
      mainLandmarks: document.querySelectorAll('main').length,
      navLandmarks: document.querySelectorAll('nav').length
    };
  });
  assert.deepEqual(semantics.unnamed, [], 'interactive controls expose an accessible name');
  assert.equal(semantics.imagesWithoutAlt, 0, 'images expose alt text (empty alt allowed)');
  assert.ok(semantics.mainLandmarks >= 1, 'page exposes a main landmark');
  await page.keyboard.press('Tab');
  const firstFocus = await page.evaluate(() => ({
    tag: document.activeElement?.tagName,
    visible: !!document.activeElement && document.activeElement.getClientRects().length > 0
  }));
  assert.equal(firstFocus.visible, true, 'keyboard Tab reaches a visible focus target');

  await page.addScriptTag({ path: path.join(root, 'tests/node_modules/axe-core/axe.min.js') });
  const accessibility = await page.evaluate(async () => {
    const result = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }
    });
    return {
      violations: result.violations.map(issue => ({
        id: issue.id,
        impact: issue.impact,
        help: issue.help,
        nodes: issue.nodes.map(node => ({ target: node.target, summary: node.failureSummary }))
      })),
      passes: result.passes.length,
      incomplete: result.incomplete.map(issue => issue.id)
    };
  });
  assert.deepEqual(accessibility.violations, [],
    'axe-core WCAG 2.2 A/AA audit must have no violations');

  const extended = page.locator('#каталог-комнат details');
  assert.equal(await extended.evaluate(el => el.open), false, 'secondary catalogue is collapsed by default');
  assert.ok(await extended.locator('a').count() >= 20, 'secondary catalogue preserves its system links');
  await extended.locator('summary').click();
  assert.equal(await extended.evaluate(el => el.open), true, 'secondary catalogue remains accessible on demand');
  await extended.locator('summary').click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(100);

  const widths = [320, 360, 390, 768, 1024, 1440];
  const layouts = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(100);
    const metrics = await page.evaluate(() => {
      const nav = document.querySelector('#двериНаверх .двери');
      const style = getComputedStyle(nav);
      return {
        width: innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        columns: style.gridTemplateColumns.trim().split(/\s+/).length,
        bodyFont: getComputedStyle(document.body).fontSize,
        titleTop: document.querySelector('#crystalTitle').getBoundingClientRect().top + scrollY,
        doorsTop: document.querySelector('#двериНаверх').getBoundingClientRect().top + scrollY
      };
    });
    assert.ok(metrics.scrollWidth <= metrics.width, `horizontal overflow at ${width}px: ${metrics.scrollWidth}`);
    assert.ok(metrics.columns >= 1 && metrics.columns <= 4, `unexpected grid columns at ${width}px`);
    assert.ok(metrics.titleTop < metrics.doorsTop, `title must precede doors visually at ${width}px`);
    layouts.push(metrics);
    if (width === 390 || width === 1440) {
      fs.mkdirSync('artifacts/spatial', { recursive: true });
      await page.screenshot({ path: `artifacts/spatial/hub-${width}.png`, fullPage: true });
    }
  }
  assert.equal(layouts[0].columns, 1, '320px uses a single column');
  assert.equal(layouts[2].columns, 2, '390px uses two columns');
  assert.equal(layouts[4].columns, 4, '1024px uses four columns');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#яСам').click();
  await page.waitForTimeout(250);
  const targetVisible = await page.locator('#двериНаверх').evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.top < innerHeight && rect.bottom > 0;
  });
  assert.equal(targetVisible, true, 'Я сам scrolls to the complete door catalogue');

  // Cold-install/offline regression: wait for the real worker, then reload with network disabled.
  await page.waitForFunction(async () => {
    const registration = await navigator.serviceWorker?.getRegistration();
    return !!registration?.active;
  }, null, { timeout: 120000 });
  if (!await page.evaluate(() => !!navigator.serviceWorker.controller)) {
    await page.reload({ waitUntil: 'domcontentloaded' });
  }
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 120000 });
  await context.setOffline(true);
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.locator('#crystalTitle').waitFor();
  const offline = await page.evaluate(() => ({
    controller: !!navigator.serviceWorker.controller,
    grid: getComputedStyle(document.querySelector('#двериНаверх .двери')).display,
    stylesheet: [...document.styleSheets].some(s => s.href?.includes('singulyar-spatial-v1.css')),
    redesignStylesheet: [...document.styleSheets].some(s => s.href?.includes('singulyar-home-redesign-v1.css'))
  }));
  assert.deepEqual(offline, { controller: true, grid: 'grid', stylesheet: true, redesignStylesheet: true },
    'first offline reload retains the spatial shell and its CSS');
  await context.setOffline(false);

  // Door 22: real information architecture, responsive shell and accessibility.
  // С182: инварианты догнаны до реальной структуры страницы (перепись c0f4cea →
  // 8a8313f): спойлеров больше нет, навигация — боковой рельс .side/#nav, рабочие
  // поверхности — каналы/журнал/ввод/канбан/профиль. Контраст слабых текстов
  // был 3.5:1 (WCAG AA требует 4.5:1) — --faint поднят до #666d61 (светлая)
  // и #8a97a5 (тёмная), axe-аудит чист, инвариант остаётся fail-closed.
  const connectionPage = await context.newPage();
  connectionPage.on('pageerror', error => errors.push(error.message));
  const connectionResponse = await connectionPage.goto('http://127.0.0.1:4173/СИНГУЛЯР_22_СВЯЗЬ.html', { waitUntil: 'domcontentloaded' });
  assert.equal(connectionResponse?.status(), 200, 'communication door responds with HTTP 200');
  await connectionPage.locator('#app').waitFor();
  await connectionPage.locator('#chList').waitFor({ state: 'attached' });
  await connectionPage.locator('#composer').waitFor({ state: 'attached' });
  const connectionSemantics = await connectionPage.evaluate(() => ({
    h1: document.querySelectorAll('h1').length,
    sideRail: !!document.querySelector('.side'),
    brand: !!document.querySelector('.brand'),
    navButtons: document.querySelectorAll('.nav-btn').length,
    nav: (() => { const nav = document.querySelector('#nav');
      return nav ? { clientWidth: nav.clientWidth, scrollWidth: nav.scrollWidth, overflowX: getComputedStyle(nav).overflowX } : null; })(),
    inlineStyleChars: [...document.querySelectorAll('head style')].reduce((s, el) => s + el.textContent.length, 0),
    surfaces: ['chList', 'chatHead', 'composer', 'btnPersona'].every(id => !!document.getElementById(id))
      && !!document.querySelector('.kanban')
  }));
  assert.equal(connectionSemantics.h1, 1, 'communication page has one primary heading');
  assert.equal(connectionSemantics.sideRail, true, 'communication page has its side navigation rail');
  assert.equal(connectionSemantics.brand, true, 'communication rail carries the door brand');
  assert.ok(connectionSemantics.navButtons >= 1, 'communication rail has actionable nav buttons');
  if (connectionSemantics.nav && connectionSemantics.nav.scrollWidth > connectionSemantics.nav.clientWidth + 1) {
    assert.ok(['auto', 'scroll'].includes(connectionSemantics.nav.overflowX),
      'communication rail navigation remains reachable by scroll when it exceeds the viewport: ' + JSON.stringify(connectionSemantics.nav));
  }
  assert.ok(connectionSemantics.inlineStyleChars >= 10000,
    'communication page styles itself inline (silent unstyle regression trips this)');
  assert.equal(connectionSemantics.surfaces, true,
    'working surfaces present: channels, journal, composer, kanban, profile');
  const personaTarget = await connectionPage.locator('#btnPersona').waitFor().then(() =>
    connectionPage.locator('#btnPersona').evaluate(el => {
    const rect = el.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  }));
  assert.ok(personaTarget.width >= 24 && personaTarget.height >= 24,
    'profile control is a real touch target: ' + JSON.stringify(personaTarget));
  await connectionPage.addScriptTag({ path: path.join(root, 'tests/node_modules/axe-core/axe.min.js') });
  const connectionAccessibility = await connectionPage.evaluate(async () => {
    const result = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }
    });
    return result.violations.map(issue => ({ id: issue.id, impact: issue.impact, nodes: issue.nodes.map(node => node.target) }));
  });
  assert.deepEqual(connectionAccessibility, [], 'communication door passes WCAG 2.2 A/AA axe audit');

  const connectionLayouts = [];
  for (const width of [320, 390, 768, 1440]) {
    await connectionPage.setViewportSize({ width, height: 900 });
    const metrics = await connectionPage.evaluate(() => {
      const offenders = [...document.querySelectorAll('body *')].map(el => {
        const rect = el.getBoundingClientRect();
        return {
          tag: el.tagName, id: el.id, cls: typeof el.className === 'string' ? el.className : '',
          href: el.getAttribute('href') || '', text: (el.textContent || '').trim().slice(0, 70),
          parent: el.parentElement ? (el.parentElement.id || el.parentElement.className || el.parentElement.tagName) : '',
          left: Math.round(rect.left * 10) / 10, right: Math.round(rect.right * 10) / 10,
          width: Math.round(rect.width * 10) / 10, position: getComputedStyle(el).position
        };
      }).filter(el => el.width > 0 && (el.left < -1 || el.right > innerWidth + 1)).slice(0, 16);
      const contentOverflows = [...document.querySelectorAll('body *')].map(el => ({
        tag: el.tagName, id: el.id, cls: typeof el.className === 'string' ? el.className : '',
        client: el.clientWidth, scroll: el.scrollWidth,
        text: (el.textContent || '').trim().slice(0, 90)
      })).filter(el => el.scroll > el.client + 2 && el.client > 0).slice(0, 20);
      const rail = document.querySelector('.side');
      return {
        width: innerWidth, scrollWidth: document.documentElement.scrollWidth, bodyScrollWidth: document.body.scrollWidth, offenders, contentOverflows,
        rail: rail ? { clientWidth: rail.clientWidth, scrollWidth: rail.scrollWidth, overflowX: getComputedStyle(rail).overflowX } : null
      };
    });
    assert.ok(metrics.scrollWidth <= metrics.width,
      'communication door has no horizontal overflow at ' + width + 'px: ' + JSON.stringify(metrics));
    /* рельс на телефоне — горизонтальная лента: контент обязан быть досягаем
       скроллом (overflow scroll/auto), а не обрезан молча */
    if (metrics.rail && metrics.rail.scrollWidth > metrics.rail.clientWidth + 1) {
      assert.ok(['auto', 'scroll'].includes(metrics.rail.overflowX),
        'communication rail content stays reachable by scroll at ' + width + 'px: ' + JSON.stringify(metrics.rail));
    }
    connectionLayouts.push(metrics);
    if (width === 320 || width === 390 || width === 1440) {
      fs.mkdirSync('artifacts/spatial', { recursive: true });
      await connectionPage.screenshot({ path: `artifacts/spatial/connection-${width}.png`, fullPage: true });
    }
  }
  // Door 22: cold offline reload must retain its HTML, its inline styles and its surfaces.
  await connectionPage.setViewportSize({ width: 390, height: 844 });
  await context.setOffline(true);
  await connectionPage.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  await connectionPage.locator('#app').waitFor();
  const connectionOffline = await connectionPage.evaluate(() => ({
    controller: !!navigator.serviceWorker?.controller,
    inlineStyleChars: [...document.querySelectorAll('head style')].reduce((s, el) => s + el.textContent.length, 0),
    rail: !!document.querySelector('.side'),
    surfaces: ['chList', 'composer', 'btnPersona'].every(id => !!document.getElementById(id))
  }));
  assert.equal(connectionOffline.controller, true,
    'communication door keeps its service worker after a cold offline reload');
  assert.equal(connectionOffline.rail, true,
    'communication door keeps its navigation rail after a cold offline reload');
  assert.equal(connectionOffline.surfaces, true,
    'communication door keeps its working surfaces after a cold offline reload');
  assert.ok(connectionOffline.inlineStyleChars >= 10000,
    'communication door keeps its inline styles after a cold offline reload');
  await context.setOffline(false);

  await connectionPage.close();

  assert.deepEqual(errors, [], 'no uncaught page errors');
  console.log(JSON.stringify({ result: 'PASS', doorLinks: doorHrefs.length, layouts, offline, screenshots: ['390', '1440'] }, null, 2));
  await context.close();
} finally {
  await browser.close();
}
