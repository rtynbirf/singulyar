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
    ['Перевести текст на немецкий', 's20'],
    ['Написать письмо работодателю', 's24'],
    ['Разобрать документ', 'docs']
  ];
  for (const [query, id] of cases) {
    const found = SNG.намерение(query);
    assert.ok(found.some(x => x.id === id), query + ' → ' + id + '; got: ' + found.map(x => x.id).join(','));
  }
});
test('empty or unknown intent does not invent a destination', () => {
  const SNG = ядро();
  assert.equal(SNG.намерение('').length, 0);
  assert.equal(SNG.намерение('qzxv-unknown-intent').length, 0);
});
