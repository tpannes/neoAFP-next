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

/** Pages that are all different, from a prefix. */
const run = (name, n) => Array.from({ length: n }, (_, i) => wordSignature([`${name}${i}`]));

test('pages that shifted far are found, or it is said that they may not be (second reports on beta.7, GPT 01)', () => {
  for (const [shared, k] of [[200, 63], [200, 64], [200, 65], [200, 128], [2000, 400]]) {
    const mid = run('mid', shared);
    let warned = false;
    const pairs = matchPages([...mid, ...run('end', k)], [...run('new', k), ...mid], () => { warned = true; });
    assert.equal(pairs.filter((p) => p.left && p.right === p.left + k).length, shared, `shift ${k}`);
    assert.equal(warned, false);
  }
  // Not unique and too long to look at every shift: not found, but said.
  const twice = run('page', 300).flatMap((p) => [p, p]);
  let warned = false;
  matchPages([...twice, ...run('end', 200)], [...run('new', 200), ...twice], () => { warned = true; });
  assert.equal(warned, true);
});

test('equal pages at the ends of a part between anchors need no table (second reports on beta.7, Gemini N-02)', () => {
  const same = Array.from({ length: 32000 }, () => wordSignature(['form']));
  const changed = (last) => wordSignature(['a', 'b', 'c', 'd', 'e', last]);
  const [first, second] = run('anchor', 2);
  let warned = false;
  const pairs = matchPages([...run('x', 1), first, ...same, changed('f'), second, ...run('y', 1)], [...run('z', 1), first, ...same, ...run('extra', 1), changed('g'), second, ...run('w', 1)], () => { warned = true; });
  assert.equal(warned, false);
  assert.equal(short(pairs.slice(32001, 32005)), '32002-32002 0-32003 32003-32004 32004-32005');
});

test('the page size decides between pages with the same text (second reports on beta.7, GPT 03)', () => {
  const sized = (size, ...texts) => pages(...texts).map((p) => ({ ...p, size }));
  const [a4, small] = [[11906, 16838], [9000, 16838]];
  assert.equal(short(matchPages(sized(a4, A, B), [...sized(small, A), ...sized(a4, A, B)])), '0-1 1-2 2-3');
  assert.equal(short(matchPages(sized(a4, A, B), [...sized(a4, A, B), ...sized(small, B)])), '1-1 2-2 0-3');
  assert.equal(short(matchPages(sized(a4, A, B), sized(small, A, B))), '1-1 2-2');
  // Everything on other paper, too long for one table: still aligned by the text.
  const long = run('p', 32000);
  let warned = false;
  const pairs = matchPages(long.map((p) => ({ ...p, size: a4 })), [...run('new', 1), ...long].map((p) => ({ ...p, size: small })), () => { warned = true; });
  assert.deepEqual([pairs[0], pairs[31999], warned], [{ left: 0, right: 1 }, { left: 31999, right: 32000 }, false]);
});

test('pages of a form letter go with their own ones when some were added and others removed (check of beta.8)', () => {
  const letter = (id, tag, words) => wordSignature([...Array.from({ length: words }, (_, i) => `fixed${i}`), `Nr${id}`, `Total${id}`, tag]);
  for (const [n, k] of [[20, 2], [100, 20], [400, 80]]) {
    for (const words of [5, 30, 200]) {
      for (const [old, now] of [['x', 'x'], ['old', 'new']]) {
        const left = [...Array.from({ length: n }, (_, i) => letter(`K${i}`, old, words)), ...Array.from({ length: k }, (_, i) => letter(`Z${i}`, old, words))];
        const right = [...Array.from({ length: k }, (_, i) => letter(`A${i}`, now, words)), ...Array.from({ length: n }, (_, i) => letter(`K${i}`, now, words))];
        const pairs = matchPages(left, right);
        assert.equal(pairs.filter((p) => p.left && p.left <= n && p.right === p.left + k).length, n, `${n} pages moved by ${k}, ${words} words, ${old === now ? 'equal' : 'changed'}`);
        assert.deepEqual(matchPages(right, left).map((p) => ({ left: p.right, right: p.left })), pairs);
      }
    }
  }
});

test('page sizes that differ by a rounding error only are the same page (Gemini report on beta.8, M-01)', () => {
  const sized = (list, w) => list.map((s) => ({ ...s, size: [w, 1000] }));
  const list = Array.from({ length: 300 }, (_, i) => wordSignature([`Nr${i}`, 'same']));
  const extra = Array.from({ length: 100 }, (_, i) => wordSignature([`X${i}`, 'other']));
  const pairs = matchPages(sized(list, 595.4999), sized([...extra, ...list], 595.5001));
  assert.equal(pairs.filter((p) => p.left && p.right === p.left + 100).length, 300);
});
