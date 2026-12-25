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


test('interactive controls expose names and native button semantics', () => {
  const buttons = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)];
  assert.ok(buttons.length >= 8, 'expected scene, navigation, audio and model controls');
  for (const [, attrs, body] of buttons) {
    const textSegments = body.split(/<[^>]*>/);
    const hasTextNode = textSegments.some((segment) => segment.trim().length > 0);
    const hasName = /aria-label\s*=/.test(attrs) || hasTextNode;
    assert.ok(hasName, `button must have an accessible name: ${attrs}`);
  }
  assert.match(html, /aria-live="polite"/, 'scene changes must be announced');
  assert.match(html, /role="status"/, 'audio status must be announced');
});

test('illustrations have text alternatives and motion respects user preference', () => {
  const images = [...html.matchAll(/<img\b([^>]*)>/gi)];
  assert.ok(images.length >= 8, 'expected cast and episode reference images');
  for (const [, attrs] of images) {
    assert.match(attrs, /\balt="[^"]+"/, `image needs a text alternative: ${attrs}`);
  }
  assert.match(html, /prefers-reduced-motion:reduce/, 'reduced-motion preference must disable animation');
});

test('audio is optional and has a non-speech fallback', () => {
  assert.match(html, /if\(!speech\)[\s\S]*?Озвучивание недоступно|if\(!speech\)[\s\S]*?ОЗВУЧИВАНИЕ НЕДОСТУПНО/);
  assert.match(html, /Историю можно читать вместе/);
  assert.match(html, /не актёрская озвучка/);
});
