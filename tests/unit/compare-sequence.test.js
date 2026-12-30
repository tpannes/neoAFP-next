/** Bounded comparison of two lists (src/lib/compare/sequence-diff.js). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffSequences } from '../../src/lib/compare/sequence-diff.js';

/**
 * Compares two arrays and checks that the changes turn the left one into the right one.
 * @param {any[]} a Left.
 * @param {any[]} b Right.
 * @returns {object[]} Changes.
 */
function diff(a, b) {
  const changes = diffSequences(a.length, b.length, (i, j) => a[i] === b[j]);
  const out = [];
  let at = 0;
  for (const c of changes) {
    out.push(...a.slice(at, c.a0));
    assert.equal(out.length, c.b0);
    out.push(...b.slice(c.b0, c.b1));
    at = c.a1;
  }
  out.push(...a.slice(at));
  assert.deepEqual(out, b);
  return changes;
}

test('equal, empty, inserted, removed and replaced entries', () => {
  assert.deepEqual(diff([], []), []);
  assert.deepEqual(diff([1, 2], [1, 2]), []);
  assert.deepEqual(diff([], [1]), [{ a0: 0, a1: 0, b0: 0, b1: 1 }]);
  assert.deepEqual(diff([...'abcd'], [...'abxcd']), [{ a0: 2, a1: 2, b0: 2, b1: 3 }]);
  assert.deepEqual(diff([...'abcd'], [...'acd']), [{ a0: 1, a1: 2, b0: 1, b1: 1 }]);
  assert.deepEqual(diff([...'abcde'], [...'axcye']).length, 2);
});

test('5,000 entries against 1, in both directions', () => {
  const long = Array.from({ length: 5000 }, (_, i) => i);
  assert.equal(diff(long, [2500]).length, 2);
  assert.equal(diff([2500], long).length, 2);
});

test('long lists with few differences (Myers) find all of them', () => {
  const a = Array.from({ length: 20000 }, (_, i) => i);
  const b = a.filter((x) => x % 1000 !== 500).flatMap((x) => (x % 3000 === 7 ? [x, -x] : [x]));
  assert.equal(diff(a, b).length, 20 + 7);
});

test('long lists without anything in common are one replaced stretch', () => {
  const a = Array.from({ length: 5000 }, (_, i) => i);
  assert.equal(diff(a, a.map((x) => -1 - x)).length, 1);
});

test('random short and forced long lists agree with the length of the common part', () => {
  let s = 5;
  const next = (n) => (s = (s * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let round = 0; round < 200; round++) {
    const a = Array.from({ length: next(30) }, () => next(5));
    diff(a, Array.from({ length: next(30) }, () => next(5)));
  }
  const a = Array.from({ length: 3000 }, () => next(50));
  const b = a.slice();
  for (let i = 0; i < 60; i++) b.splice(next(b.length), next(2), next(50));
  const kept = b.length - diff(a, b).reduce((n, c) => n + c.b1 - c.b0, 0);
  assert.ok(kept >= b.length - 60, `kept ${kept} of ${b.length}`);
});
