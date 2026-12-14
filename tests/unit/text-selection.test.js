/**
 * Text selection on a page (FR-102, src/lib/render/text-selection.js): reading order of the
 * characters, the position at a point, word and line selection, the copied text and the marked
 * areas, also for turned text, several pages on a sheet side and text printed twice.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textLayout, positionAt, wordAt, lineRange, textBetween, selectionAreas } from '../../src/lib/render/text-selection.js';

/**
 * A glyph run with 100 units per character and a font size of 200.
 * @param {string} text Text.
 * @param {number} x Start.
 * @param {number} y Baseline.
 * @param {object} [more] Other properties.
 * @returns {object} Run.
 */
const run = (text, x, y, more = {}) => ({
  type: 'glyphRun', x, y, rotation: 0, font: { size: 200 }, text, chars: [...text], dx: [...text].map((_, i) => i * 100), ...more,
});
const all = (l) => textBetween(l, 0, l.cells.length);

test('runs form lines top to bottom, left to right, with spaces at gaps', () => {
  const l = textLayout({ items: [run('second', 0, 500), run('world', 600, 210), run('Hel', 0, 200), run('lo', 300, 200), { type: 'rule' }] });
  assert.equal(all(l), 'Hello world\nsecond');
  assert.equal(l.lines.length, 2);
});

test('a drag covers the characters between two points, across lines', () => {
  const l = textLayout({ items: [run('abcdef', 0, 200), run('ghijkl', 0, 500)] });
  const a = positionAt(l, 210, 150);
  const b = positionAt(l, 290, 450);
  assert.deepEqual([a.position, b.position], [2, 9]);
  assert.ok(a.inside);
  assert.equal(textBetween(l, a.position, b.position), 'cdef\nghi');
  // Beside a short line the pointer's height decides, not the nearest end of another line.
  const s = textLayout({ items: [run('a long first line', 0, 200), run('ab', 0, 500)] });
  const p = positionAt(s, 1500, 470, { rotation: 0 });
  assert.equal(p.position, s.cells.length);
  assert.ok(!p.inside);
});

test('double click: words, also across touching runs; amounts and dates stay whole', () => {
  const l = textLayout({ items: [run('Sum', 0, 200), run('me: 1.234,50 EUR.', 300, 200)] });
  const word = (i) => textBetween(l, ...wordAt(l, i));
  assert.equal(word(1), 'Summe');
  assert.equal(word(9), '1.234,50');
  assert.equal(word(8), '1.234,50'); // the point itself
  assert.equal(word(5), ':');
  assert.equal(word(l.cells.length - 1), '.');
  assert.deepEqual(lineRange(l, 4), [0, l.cells.length]);
  // A gap between runs ends the word.
  const g = textLayout({ items: [run('ab', 0, 200), run('cd', 400, 200)] });
  assert.deepEqual(wordAt(g, 0), [0, 2]);
});

test('turned text is selected along its own direction', () => {
  const l = textLayout({ items: [run('down', 1000, 1000, { rotation: 90 }), run('flat', 0, 200)] });
  assert.equal(all(l), 'flat\ndown');
  // Turned by 90° the text runs downwards, its height points to the right of the baseline.
  const p = positionAt(l, 1050, 1210);
  assert.ok(p.inside);
  assert.equal(p.rotation, 90);
  assert.equal(p.cell, 6);
  const [area] = selectionAreas(l, 4, 8);
  assert.equal(area.rotation, 90);
  const a = Math.PI / 2;
  const corner = (u, v) => [Math.round(u * Math.cos(a) - v * Math.sin(a)), Math.round(u * Math.sin(a) + v * Math.cos(a))];
  assert.deepEqual(corner(area.x, area.y), [1200, 1000]);
  assert.deepEqual(corner(area.x + area.width, area.y + area.height), [940, 1400]);
});

test('text printed twice, hidden test print and cut off text', () => {
  const twice = textLayout({ items: [run('bold', 0, 200), run('bold', 10, 200)] });
  assert.equal(all(twice), 'bold');
  const items = [run('TEST', 0, 200, { testPrint: true }), run('x', 0, 500)];
  assert.equal(all(textLayout({ items })), 'TEST\nx');
  assert.equal(all(textLayout({ items }, { hideTestPrint: true })), 'x');
  const clip = { x: 0, y: 0, width: 300, height: 300 };
  assert.equal(all(textLayout({ items: [run('in', 0, 200, { clip }), run('out', 2000, 200, { clip })] })), 'in');
});

test('several pages on a sheet side: only the text of one page', () => {
  const pageAreas = [{ pageNumber: 1, x: 0, y: 0, width: 1000, height: 1000 }, { pageNumber: 2, x: 1000, y: 0, width: 1000, height: 1000 }];
  const model = {
    pageAreas, firstItem: { 1: 1, 2: 2 },
    items: [run('form', 1200, 900, { mediumOverlay: 'O1' }), run('left', 0, 200), run('right', 1200, 200)],
  };
  assert.equal(all(textLayout(model, { area: pageAreas[0] })), 'left');
  assert.equal(all(textLayout(model, { area: pageAreas[1] })), 'right\nform');
  // Overlapping pages: the order of the items tells the pages apart, not their place.
  const over = { ...model, items: [model.items[0], run('left', 1100, 200), model.items[2]] };
  assert.equal(all(textLayout(over, { area: pageAreas[0] })), 'left');
});

test('glyph runs: characters glyph by glyph, or the whole text when the numbers differ', () => {
  const ligature = { ...run('xyz', 0, 200), text: 'office', chars: ['o', 'ﬃ', 'ce'] };
  const l = textLayout({ items: [ligature] });
  assert.equal(l.cells.length, 1);
  assert.equal(all(l), 'office');
  // Code points beyond the BMP and glyphs without a known character.
  const wide = { ...run('ab', 0, 200), text: '\u{1F600}a', chars: ['\u{1F600}', 'a'] };
  assert.equal(textLayout({ items: [wide] }).cells.length, 2);
  assert.equal(all(textLayout({ items: [{ ...run('ab', 0, 200), text: 'a', chars: ['a', undefined] }] })), 'a');
});

test('a page without text has no positions', () => {
  const l = textLayout({ items: [{ type: 'rule' }, run('', 0, 0)] });
  assert.equal(positionAt(l, 10, 10), null);
  assert.equal(all(l), '');
  assert.deepEqual(selectionAreas(l, 0, 0), []);
});
