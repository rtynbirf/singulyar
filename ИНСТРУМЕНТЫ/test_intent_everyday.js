/* Проверка пользовательских формулировок для единого входа СИНГУЛЯРА. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(ROOT, 'singulyar-modules.js'), 'utf8');
function ядро() {
  const sandbox = { window: {}, navigator: {}, location: { pathname: '/index.html' }, document: {
    readyState: 'complete', querySelector: () => null,
    createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, removeAttribute() {} }),
    addEventListener() {}, head: { appendChild() {} }
  }, ResizeObserver: class { observe() {} }, requestAnimationFrame() {} };
  sandbox.window.matchMedia = () => ({ matches: true });
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'singulyar-modules.js' });
  return sandbox.window.SNG;
}
test('everyday intent routes to an existing useful door', () => {
  const SNG = ядро();
  const cases = [
    ['Объясни сложную тему простыми словами', 's21'],
    ['Помоги мне разобраться', 's21'],
    ['Написать письмо работодателю', 's24'],
    ['Разобрать документ', 'docs']
  ];
  for (const [query, id] of cases) {
    const found = SNG.намерение(query);
    assert.ok(found.some(x => x.id === id), query + ' → ' + id + '; got: ' + found.map(x => x.id).join(','));
  }
});
test('text translation remains UNKNOWN without a translator door', () => {
  const SNG = ядро();
  assert.equal(SNG.намерение('Перевести текст на немецкий').length, 0);
});

test('empty or unknown intent does not invent a destination', () => {
  const SNG = ядро();
  assert.equal(SNG.намерение('').length, 0);
  assert.equal(SNG.намерение('qzxv-unknown-intent').length, 0);
});

test('home-to-brain handoff preserves the question only in the URL fragment and consumes it once', () => {
  const home = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const brain = fs.readFileSync(path.join(ROOT, 'СИНГУЛЯР_21_ОБЩЕНИЕ.html'), 'utf8');
  assert.match(home, /д\.id==='s21'\s*\?\s*'#запрос='\s*\+\s*encodeURIComponent\(ввод\.value\.trim\(\)\)/);
  assert.match(brain, /параметрыПерехода\.get\('запрос'\)/);
  assert.match(brain, /history\.replaceState\(null, '', location\.pathname \+ location\.search\)/);
  assert.match(brain, /Запрос с главной подставлен/);
  assert.doesNotMatch(brain, /if\s*\(запросСГлавной\)\s*обработать\(/);
});

test('brain keeps the original request when model is missing or response fails', () => {
  const brain = fs.readFileSync(path.join(ROOT, 'СИНГУЛЯР_21_ОБЩЕНИЕ.html'), 'utf8');
  assert.match(brain, /async function отправитьИзПоля\(\)/);
  assert.match(brain, /const результат = await обработать\(текст\)/);
  assert.match(brain, /результат === 'needs-model'[\s\S]*?Запрос оставлен в поле/);
  assert.match(brain, /результат === 'error'[\s\S]*?Исходный запрос оставлен в поле/);
  assert.match(brain, /if \(результат === 'rule' \|\| результат === 'llm'\)[\s\S]*?ввод\.value = ''/);
  assert.match(brain, /onclick: function \(\) \{ отправитьИзПоля\(\); \}/);
  assert.match(brain, /e\.preventDefault\(\); отправитьИзПоля\(\);/);
});

test('assistant responses expose a user-initiated copy action', () => {
  const brain = fs.readFileSync(path.join(ROOT, 'СИНГУЛЯР_21_ОБЩЕНИЕ.html'), 'utf8');
  assert.match(brain, /function добавитьКопирование\(пузырь, текст\)/);
  assert.match(brain, /navigator\.clipboard\.writeText/);
  assert.match(brain, /добавитьКопирование\(пузырьПравила, черезСлой\.ответ\)/);
  assert.match(brain, /добавитьКопирование\(пузырь, полный\.slice\(0, 2000\)\)/);
  assert.match(brain, /копировать ответ/);
});

test('inline JavaScript in the edited pages parses without syntax errors', () => {
  for (const relative of ['index.html', 'СИНГУЛЯР_21_ОБЩЕНИЕ.html']) {
    const html = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    assert.ok(scripts.length > 0, relative + ' must contain script tags');
    for (let i = 0; i < scripts.length; i++) {
      const attrs = scripts[i][1] || '';
      const code = scripts[i][2] || '';
      if (/\bsrc\s*=/.test(attrs) || /\btype\s*=\s*["'](?:application\/(?:ld\+)?json|importmap|speculationrules)["']/i.test(attrs)) continue;
      if (!code.trim()) continue;
      assert.doesNotThrow(() => new vm.Script(code, { filename: relative + '#inline-' + i }), relative + ' inline script ' + i);
    }
  }
});
