// Russian literary Braille table tests.
// Reference: ГОСТ Р 58511-2019, section 6.1.1 (Russian alphabet).
import assert from 'node:assert/strict';
import {
  ТАБЛИЦА_RUS_G1, registerBrailleTable, списокТаблиц, брайль, валидироватьТаблицу
} from '../adapters/braille.mjs';

assert.equal(валидироватьТаблицу(ТАБЛИЦА_RUS_G1).ok, true);
assert.equal(registerBrailleTable({ id: 'rus-g1', таблица: ТАБЛИЦА_RUS_G1 }), true);
assert.equal(registerBrailleTable({ id: 'rus-g1', таблица: ТАБЛИЦА_RUS_G1 }), false);

const letters = брайль({ текст: 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя' }, 'rus-g1');
assert.equal(letters.отказ, undefined);
assert.equal(letters.ячейки, '⠁⠃⠶⠖⠲⠢⠡⠖⠵⠒⠷⠔⠇⠜⠮⠬⠏⠗⠎⠞⠥⠋⠓⠉⠟⠱⠦⠷⠮⠾⠮⠳⠫');
assert.equal(letters.символов, 33);

const capitals = брайль({ текст: 'Привет, ЁЖ!' }, 'rus-g1');
assert.equal(capitals.отказ, undefined);
assert.equal(capitals.знаков_заглавных, 3);

const digits = брайль({ текст: '2026' }, 'rus-g1');
assert.equal(digits.ячейки, '⠼⠃⠚⠃⠋');
assert.equal(digits.знаков_цифр, 1);

const unsupported = брайль({ текст: '🙂' }, 'rus-g1');
assert.match(unsupported.отказ, /U\+1F642/);

assert.ok(списокТаблиц().some(x => x.id === 'rus-g1'));
console.log('PASS Russian Braille GOST table, capitals, digits, strict unknown handling');
