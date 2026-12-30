/**
 * Test print detection (feature request 2026-11-08): the word "TEST" drawn from strokes (rules or
 * graphics lines, outlined or solid) is found on a page whatever its position and size, in the
 * reading direction of the page, and only when the complete word is there. The reference shape is an
 * outlined "TEST" of 40 PTOCA rules (coordinates relative to the word's top-left corner).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findTestPrint } from '../../src/lib/render/test-print.js';

/** The 40 rules of the reference "TEST" (x1, y1, x2, y2), thickness 22. */
const REFERENCE = [
  [0, 11, 832, 11], [821, 0, 821, 184], [486, 173, 832, 173], [497, 162, 497, 1156], [324, 1145, 508, 1145],
  [335, 162, 335, 1156], [0, 173, 346, 173], [11, 0, 11, 184],
  [972, 11, 1642, 11], [1631, 0, 1631, 184], [1134, 173, 1642, 173], [1145, 162, 1145, 508], [1134, 497, 1480, 497],
  [1469, 486, 1469, 670], [1134, 659, 1480, 659], [1145, 648, 1145, 994], [1134, 983, 1642, 983], [1631, 972, 1631, 1156],
  [972, 1145, 1642, 1145], [983, 0, 983, 1156],
  [1782, 11, 2452, 11], [2441, 0, 2441, 184], [1944, 173, 2452, 173], [1955, 162, 1955, 508], [1944, 497, 2452, 497],
  [2441, 486, 2441, 1156], [1782, 1145, 2452, 1145], [1793, 972, 1793, 1156], [1782, 983, 2290, 983], [2279, 648, 2279, 994],
  [1782, 659, 2290, 659], [1793, 0, 1793, 670],
  [2592, 11, 3424, 11], [3413, 0, 3413, 184], [3078, 173, 3424, 173], [3089, 162, 3089, 1156], [2916, 1145, 3100, 1145],
  [2927, 162, 2927, 1156], [2592, 173, 2938, 173], [2603, 0, 2603, 184],
];

/**
 * Builds rule items.
 * @param {number[][]} lines Lines.
 * @param {{dx?: number, dy?: number, scale?: number, thickness?: number, rotate?: number}} [o] Transform.
 * @returns {object[]} Rule items.
 */
function rules(lines, o = {}) {
  const { dx = 0, dy = 0, scale = 1, thickness = 22, rotate = 0 } = o;
  const tf = (x, y) => (rotate === 90 ? [-y, x] : rotate === 180 ? [-x, -y] : rotate === 270 ? [y, -x] : [x, y]);
  return lines.map(([x1, y1, x2, y2]) => {
    const [a, b] = tf(x1 * scale, y1 * scale);
    const [c, d] = tf(x2 * scale, y2 * scale);
    return { type: 'rule', x1: a + dx, y1: b + dy, x2: c + dx, y2: d + dy, thickness: thickness * scale, color: '#000000', sourceField: 7 };
  });
}

/** Unrelated page content: text, a table grid and a box. */
function pageContent() {
  const grid = [];
  for (let i = 0; i <= 6; i++) grid.push([1000, 6000 + i * 400, 10000, 6000 + i * 400], [1000 + i * 1500, 6000, 1000 + i * 1500, 8400]);
  return [
    { type: 'glyphRun', x: 1000, y: 3000, text: 'Hello', font: { size: 240 }, dx: [0, 100, 200, 300, 400] },
    ...rules(grid, { thickness: 10 }),
    ...rules([[1000, 10000, 4000, 10000], [4000, 10000, 4000, 11000], [4000, 11000, 1000, 11000], [1000, 11000, 1000, 10000]], { thickness: 30 }),
  ];
}

/**
 * Indexes of the test print items in a list.
 * @param {object[]} items Items.
 * @returns {number[]} Sorted indexes.
 */
const found = (items) => [...findTestPrint(items)].sort((a, b) => a - b);
const range = (from, n) => Array.from({ length: n }, (_, i) => from + i);

test('the reference outline "TEST" among other content', () => {
  const content = pageContent();
  const items = [...content, ...rules(REFERENCE, { dx: 4802, dy: 1199 })];
  assert.deepEqual(found(items), range(content.length, 40));
});

test('other positions and sizes', () => {
  for (const [scale, dx, dy] of [[0.4, 300, 15000], [2.5, 1000, 12000], [0.15, 9000, 200]]) {
    const items = [...rules(REFERENCE, { dx, dy, scale }), ...pageContent()];
    assert.deepEqual(found(items), range(0, 40), `scale ${scale}`);
  }
});

test('only in the reading direction of the page', () => {
  for (const rotate of [90, 180, 270]) {
    const items = [...pageContent(), ...rules(REFERENCE, { dx: 12000, dy: 12000, rotate })];
    assert.deepEqual(found(items), [], `rotate ${rotate}`);
  }
});

test('solid letters from thick strokes and from graphics paths', () => {
  // Block letters drawn as thick strokes (bar width ~ 0.15 of the height).
  const h = 1000;
  const w = 15 * h / 100;
  const bars = (x) => ({
    T: [[x, w / 2, x + 700, w / 2], [x + 350, 0, x + 350, h]],
    E: [[x + w / 2, 0, x + w / 2, h], [x, w / 2, x + 600, w / 2], [x, h / 2, x + 450, h / 2], [x, h - w / 2, x + 600, h - w / 2]],
    S: [[x, w / 2, x + 600, w / 2], [x + w / 2, 0, x + w / 2, h / 2], [x, h / 2, x + 600, h / 2], [x + 600 - w / 2, h / 2, x + 600 - w / 2, h], [x, h - w / 2, x + 600, h - w / 2]],
  });
  const word = [...bars(0).T, ...bars(850).E, ...bars(1600).S, ...bars(2350).T];
  const solid = rules(word, { dx: 2000, dy: 2000, thickness: w });
  assert.equal(found([...pageContent(), ...solid]).length, word.length);
  // The same as stroked graphics paths.
  const paths = word.map(([x1, y1, x2, y2]) => ({ type: 'path', commands: [['M', x1 + 2000, y1 + 2000], ['L', x2 + 2000, y2 + 2000]], stroke: '#000000', fill: null, lineWidth: w, sourceField: 9 }));
  assert.equal(found(paths).length, paths.length);
});

test('only the complete word: partial words, other words and plain content are kept', () => {
  const letters = [REFERENCE.slice(0, 8), REFERENCE.slice(8, 20), REFERENCE.slice(20, 32), REFERENCE.slice(32)];
  assert.deepEqual(found(rules([...letters[0], ...letters[1], ...letters[2]], { dx: 500, dy: 500 })), [], 'TES');
  assert.deepEqual(found(rules([...letters[1], ...letters[2], ...letters[3]], { dx: 500, dy: 500 })), [], 'EST');
  // "TETS": letters present but not in the right order.
  const tets = [...letters[0], ...letters[1], ...letters[3].map(([a, b, c, d]) => [a - 810, b, c - 810, d]), ...letters[2].map(([a, b, c, d]) => [a + 810, b, c + 810, d])];
  assert.deepEqual(found(rules(tets, { dx: 500, dy: 500 })), [], 'TETS');
  assert.deepEqual(found(pageContent()), []);
  assert.deepEqual(found([]), []);
});

test('a line of the page that crosses the word does not hide it, and stays (check of beta.8)', () => {
  const word = rules(REFERENCE, { dx: 5000, dy: 700 });
  const crossing = { ...rules([[1000, 1200, 10000, 1200]], { thickness: 8 })[0] };
  assert.deepEqual(found([crossing, ...word]), range(1, 40));
  assert.deepEqual(found([...word, { ...crossing, thickness: 22, color: '#FF0000' }]), range(0, 40), 'same width, another color');
  assert.deepEqual(found([...word, { ...crossing, thickness: 22, via: [{ fileId: 'f', row: 3 }] }]), range(0, 40), 'from an overlay');
});

test('a word drawn with lines of different widths is found', () => {
  const mixed = rules(REFERENCE, { dx: 5000, dy: 700 }).map((r, i) => (i % 2 ? { ...r, thickness: 26 } : r));
  assert.deepEqual(found(mixed), range(0, 40));
});

test('longer words that hold TEST are left alone (check of beta.8)', () => {
  const E = REFERENCE.slice(8, 20);
  const at = (lines, dx) => lines.map(([a, b, c, d]) => [a + dx, b, c + dx, d]);
  assert.deepEqual(found(rules([...REFERENCE, ...at(E, 2592)])), [], 'TESTE');
  assert.deepEqual(found(rules([...REFERENCE, ...at(E, -1782)])), [], 'ETEST');
  assert.deepEqual(found(rules([...REFERENCE, ...at(REFERENCE, 6000)])), range(0, 80), 'twice, apart');
});

/** Solid block letters: x, y, length, whether upright; each a rule from its middle line. */
const LETTERS = {
  T: [[0, 0, 700], [275, 0, 1000, true]],
  E: [[0, 0, 600], [0, 425, 450], [0, 850, 600], [0, 0, 1000, true]],
  S: [[0, 0, 600], [0, 425, 600], [0, 850, 600], [0, 0, 575, true], [450, 425, 575, true]],
};

/**
 * Draws letters from solid rules.
 * @param {string} word Letters T, E, S.
 * @param {{dx?: number, dy?: number, flat?: number, upright?: number}} [o] Place, and the widths of
 *   the flat and the upright rules.
 * @returns {object[]} Rule items.
 */
function solid(word, { dx = 0, dy = 0, flat = 150, upright = 150 } = {}) {
  return [...word].flatMap((letter, i) => LETTERS[letter].map(([x, y, long, up]) => {
    const w = up ? upright : flat;
    // The bar at the foot, the right upright and the end of the upper left one of the S fit the width.
    const [left, top] = [dx + i * 800 + (x === 450 ? 600 - w : x), dy + (y === 850 ? 1000 - w : y)];
    const length = up && long === 575 && x === 0 ? 425 + flat : long;
    const line = up ? { x1: left + w / 2, x2: left + w / 2, y1: top, y2: top + length } : { x1: left, x2: left + length, y1: top + w / 2, y2: top + w / 2 };
    return { type: 'rule', ...line, thickness: w, color: '#000000', sourceField: 7 };
  }));
}

test('a longer word is left alone also when a letter has another width (test report, finding 07)', () => {
  const place = { dx: 2000, dy: 2000 };
  assert.deepEqual(found(solid('TEST', place)), range(0, 13));
  for (const flat of [145, 100, 60]) {
    const e = solid('E', { dx: 2000 + 4 * 800, dy: 2000, flat, upright: flat });
    assert.deepEqual(found([...solid('TEST', place), ...e]), [], `TEST + E, ${flat} wide`);
    assert.deepEqual(found([...e, ...solid('TEST', place)]), [], `E written first, ${flat} wide`);
    const front = solid('E', { dx: 2000 - 800, dy: 2000, flat, upright: flat });
    assert.deepEqual(found([...solid('TEST', place), ...front]), [], `E + TEST, ${flat} wide`);
  }
});

test('lines of another width beside the word are no letters', () => {
  const word = solid('TEST', { dx: 2000, dy: 2000 });
  const cell = (dx) => rules([[dx, 2000, dx + 800, 2000], [dx + 800, 2000, dx + 800, 3000], [dx + 800, 3000, dx, 3000], [dx, 3000, dx, 2000]], { thickness: 10 });
  assert.deepEqual(found([...word, ...cell(2000 + 4 * 800)]), range(0, 13), 'a box');
  assert.deepEqual(found([...word, ...rules([[5300, 1500, 5300, 3500]], { thickness: 10 })]), range(0, 13), 'a line');
  assert.deepEqual(found([...word, ...rules([[5250, 2010, 5950, 2010], [5260, 2000, 5260, 3000], [5250, 2600, 5950, 2600]], { thickness: 20 })]), range(0, 13), 'the corner of a table with thin lines');
  assert.deepEqual(found([...word, ...solid('E', { dx: 2000 + 6 * 800, dy: 2000, flat: 145, upright: 145 })]), range(0, 13), 'a letter far away');
  assert.deepEqual(found([...word, ...solid('E', { dx: 2000 + 4 * 800, dy: 3500, flat: 145, upright: 145 })]), range(0, 13), 'a letter in another line');
});

test('a second word with several widths is found beside a first one with one width (test report, finding F-07)', () => {
  const one = solid('TEST', { dx: 1000, dy: 1000, flat: 160, upright: 160 });
  const mixed = solid('TEST', { dx: 5000, dy: 8000, flat: 120, upright: 200 });
  assert.deepEqual(found(mixed), range(0, 13));
  assert.deepEqual(found([...one, ...mixed]), range(0, 26));
  assert.deepEqual(found([...mixed, ...one]), range(0, 26));
  assert.deepEqual(found([...mixed, ...one, ...solid('TEST', { dx: 1000, dy: 12000, flat: 100, upright: 140 })]), range(0, 39));
});
