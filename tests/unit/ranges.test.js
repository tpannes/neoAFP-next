/**
 * Number ranges as users type them in the editor of documents and pages (feature 002, 3.0).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRanges, rangeText } from '../../src/viewer/ranges.js';

test('ranges: numbers, runs, open ends, repeats; wrong input is refused', () => {
  assert.deepEqual(parseRanges('1-3, 7', 10), [1, 2, 3, 7]);
  assert.deepEqual(parseRanges('8-; -2', 10), [1, 2, 8, 9, 10]);
  assert.deepEqual(parseRanges('5 3 5 4–4', 10), [3, 4, 5]);
  for (const bad of ['', 'abc', '0', '11', '4-2', '-', '1-3x']) assert.equal(parseRanges(bad, 10), null, bad);
  assert.equal(rangeText([1, 2, 3, 7, 9, 10]), '1–3, 7, 9–10');
  assert.equal(rangeText([]), '');
});
