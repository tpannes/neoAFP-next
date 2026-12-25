/** Word comparison of two pages (src/lib/compare/text-compare.js). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageWords, compareWords } from '../../src/lib/compare/text-compare.js';

const frame = { width: 10000, height: 10000 };
const run = (text, x, y, more = {}) => ({
  type: 'glyphRun', x, y, rotation: 0, font: { size: 200 }, text, chars: [...text], dx: [...text].map((_, i) => i * 100), ...more,
});
const words = (...items) => pageWords({ items });

test('words with their boxes, also across runs and in turned text', () => {
  const w = words(run('Total 12', 1000, 2000), run('3.00', 1800, 2000));
  assert.deepEqual(w.map((x) => x.text), ['Total', '123.00']);
  assert.deepEqual(w[0].box, [1000, 1800, 1500, 2060]);
  const [turned] = words(run('down', 1000, 1000, { rotation: 90 }));
  assert.deepEqual(turned.box.map(Math.round), [940, 1000, 1200, 1400]);
});

test('replaced, added and removed words; moved text is no change', () => {
  const a = words(run('Sum 100.00 EUR', 1000, 2000), run('Thank you', 1000, 3000));
  const b = words(run('Sum 180.00 EUR', 1000, 2000), run('Thank you', 1000, 5000));
  const [c, ...rest] = compareWords(a, b, { frame });
  assert.equal(rest.length, 0);
  assert.deepEqual([c.removed, c.added], ['100.00', '180.00']);
  assert.equal(c.left.length, 1);
  assert.ok(Math.abs(c.left[0].x - 0.14) < 1e-9);
  assert.equal(compareWords(a, [], { frame })[0].left.length, 2); // one box per line
  assert.deepEqual(compareWords(a, a, { frame }), []);
});

test('another reading order after a small shift is no change', () => {
  // Two texts beside each other: within one line on the left, on two lines on the right.
  const a = words(run('right', 5000, 2030), run('left', 1000, 2000));
  const b = words(run('right', 5000, 1955), run('left', 1000, 2020));
  assert.deepEqual([a[0].text, b[0].text], ['left', 'right']);
  assert.equal(compareWords(a, b, { frame, tolerance: 100 }).length, 0);
  assert.notEqual(compareWords(a, b, { frame, tolerance: 0 }).length, 0);
});

test('150,000 changed words raise no error (V6)', () => {
  const many = Array.from({ length: 150000 }, (_, i) => ({ text: `w${i}`, box: [0, i, 10, i + 1] }));
  assert.equal(compareWords(many, [], { frame }).length, 1);
});
