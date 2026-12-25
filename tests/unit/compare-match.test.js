/** Page matching (src/lib/compare/page-match.js), with the findings of neoPCL's test report. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchPages, wordSignature, inkSignature, similarity } from '../../src/lib/compare/page-match.js';

const pages = (...texts) => texts.map((x) => wordSignature(x.split(' ')));
const short = (pairs) => pairs.map((p) => `${p.left}-${p.right}`).join(' ');
const A = 'alpha one two three';
const B = 'beta four five six';
const C = 'gamma seven eight nine';
const X = 'extra ten eleven twelve';

test('inserted, removed and changed pages', () => {
  assert.equal(short(matchPages(pages(A, B, C), pages(A, B, C))), '1-1 2-2 3-3');
  assert.equal(short(matchPages(pages(A, B, C), pages(A, X, B, C))), '1-1 0-2 2-3 3-4');
  assert.equal(short(matchPages(pages(A, X, B, C), pages(A, B, C))), '1-1 2-0 3-2 4-3');
  assert.equal(short(matchPages(pages(A, B, C), pages(A, X, C))), '1-1 2-2 3-3');
  assert.equal(short(matchPages(pages(A, B, C), pages(A, 'beta four five seven', C))), '1-1 2-2 3-3');
});

test('empty lists and equal pages', () => {
  assert.equal(short(matchPages([], [])), '');
  assert.equal(short(matchPages(pages(A, B), [])), '1-0 2-0');
  assert.equal(short(matchPages([], pages(A))), '0-1');
  assert.equal(short(matchPages(pages(A, A), pages(A, A, A))), '1-1 2-2 0-3');
});

test('very different lengths: bounded memory, mirrored when swapped (V2)', () => {
  const real = Int32Array;
  let most = 0;
  globalThis.Int32Array = class extends real {
    /** @param {number} n Length. */
    constructor(n) { most = Math.max(most, n); super(n); }
  };
  try {
    const long = Array.from({ length: 5000 }, (_, i) => wordSignature([`p${i}`, `q${i}`]));
    const one = [wordSignature(['p4000', 'q4000'])];
    const l = matchPages(long, one);
    const r = matchPages(one, long);
    assert.equal(l.length, 5000);
    assert.deepEqual(l[4000], { left: 4001, right: 1 });
    assert.deepEqual(r, l.map((p) => ({ left: p.right, right: p.left })));
    matchPages(long, Array.from({ length: 2500 }, (_, i) => wordSignature([`z${i}`])));
  } finally {
    globalThis.Int32Array = real;
  }
  assert.ok(most <= 4e6, `table of ${most} cells`);
});

test('pages without text are matched by their ink', () => {
  const image = (at) => {
    const pixels = new Uint8ClampedArray(40 * 40 * 4).fill(255);
    for (let y = at; y < at + 12; y++) for (let x = 0; x < 40; x++) pixels.fill(0, (y * 40 + x) * 4, (y * 40 + x) * 4 + 3);
    return inkSignature({ width: 40, height: 40, pixels });
  };
  assert.equal(similarity(image(0), image(0)), 1000);
  assert.ok(similarity(image(0), image(24)) < 400);
  assert.equal(similarity(image(0), wordSignature(['a'])), 0);
  assert.equal(short(matchPages([image(0), image(24)], [image(0), image(12), image(24)])), '1-1 0-2 2-3');
});

test('a page with the same words in another order does not take the place of the equal one (GPT report on beta.5, 06)', () => {
  assert.equal(short(matchPages(pages('ALPHA BETA', 'GAMMA'), pages('BETA ALPHA', 'ALPHA BETA', 'GAMMA'))), '0-1 1-2 2-3');
  assert.equal(short(matchPages(pages('ALPHA BETA', 'GAMMA'), pages('BETA ALPHA', 'GAMMA'))), '1-1 2-2');
});

test('swapped files of the same length give mirrored pairs (GPT report on beta.5, 07)', () => {
  const mirrored = (pairs) => pairs.map((p) => ({ left: p.right, right: p.left }));
  for (const [a, b] of [[[A, B], [B, A]], [[A, B, C], [C, A, B]], [[A, B, C, X], [X, C, B, A]], [[A, A, B], [B, A, A]]]) {
    assert.deepEqual(matchPages(pages(...b), pages(...a)), mirrored(matchPages(pages(...a), pages(...b))));
  }
});

test('lists too long for one table are divided at equal pages; what cannot be aligned is reported (reports on beta.7, GPT 02)', () => {
  const n = 31000;
  const left = Array.from({ length: n }, (_, i) => wordSignature([String(i)]));
  const right = [wordSignature(['new']), ...left.slice(0, -1), wordSignature(['last'])];
  let unaligned = 0;
  const pairs = matchPages(left, right, () => { unaligned++; });
  assert.equal(pairs.filter((p) => p.left && p.left < n && p.right === p.left + 1).length, n - 1);
  assert.deepEqual([pairs[0], unaligned], [{ left: 0, right: 1 }, 0]);
  assert.deepEqual(matchPages(right, left), pairs.map((p) => ({ left: p.right, right: p.left })));
  // The same divided and undivided: pages in both, in one only, repeated and moved.
  const word = (i) => `w${(i * 7919) % 997}`;
  const small = (k, skip) => Array.from({ length: k }, (_, i) => i).filter((i) => i % skip).map((i) => wordSignature([word(i), `x${i}`]));
  const [a, b] = [small(5000, 50), small(5000, 70)];
  const found = matchPages(a, b).filter((p) => p.left && p.right);
  assert.equal(found.filter((p) => a[p.left - 1].order === b[p.right - 1].order).length, Array.from({ length: 5000 }, (_, i) => i).filter((i) => i % 50 && i % 70).length);
  matchPages(left.slice(0, 5000), Array.from({ length: 2500 }, (_, i) => wordSignature([`z${i}`])), () => { unaligned++; });
  assert.equal(unaligned, 1, 'nothing in common');
});
