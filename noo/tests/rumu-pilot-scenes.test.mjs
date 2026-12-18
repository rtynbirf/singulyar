import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../../СИНГУЛЯР_64_РУМУ.html', import.meta.url), 'utf8');
const titles = [...html.matchAll(/\["([^"]+)",/g)].map((match) => match[1]);

test('pilot contains the complete 11-scene editorial sequence', () => {
  assert.deepEqual(titles, [
    'Пузырь прилетел',
    'Три догадки',
    'Тоненькая стеночка',
    'Заглянем внутрь',
    'Волны складываются',
    'Цвета путешествуют',
    'Маленькое открытие',
    'Как проверили догадку?',
    'Природа показывает',
    'Человек применяет свет',
    'Следующая загадка',
  ]);
});

test('nature and human-application visuals match their own scenes', () => {
  assert.match(html, /n===8\?'<div[\s\S]*?МАСЛЯНАЯ ПЛЁНКА/);
  assert.match(html, /n===9\?'<div[\s\S]*?ПОКРЫТИЕ ЛИНЗЫ[\s\S]*?ОПТИЧЕСКИЙ ФИЛЬТР/);
  assert.match(html, /n===10\?'<div[\s\S]*?НОВАЯ ЗАГАДКА — КАПЛЯ РОСЫ/);
});

test('thin-film controls disclose that the diagram is qualitative and not to scale', () => {
  assert.match(html, /СХЕМА ТОНКОЙ МЫЛЬНОЙ ПЛЁНКИ · НЕ В МАСШТАБЕ/);
  assert.match(html, /схема качественная, не в масштабе/);
});
