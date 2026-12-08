/**
 * Automatic column widths of the TLE browser (src/viewer/column-widths.js): values of a fixed
 * format are never cut off, free text gets room for most values, the title always fits.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoColumnWidth, isFixedFormat, shapeOf, FIXED_MAX, FREE_MAX, MIN_WIDTH } from '../../src/viewer/column-widths.js';

// Stand-in for text measuring: 7 px per character.
const measure = (texts) => texts.map((s) => s.length * 7);
const PAD = 20;

test('shape: digits become 9, letters A, other characters stay', () => {
  assert.equal(shapeOf('KD-567388'), 'AA-999999');
  assert.equal(shapeOf('2026-10-16T20:18:00'), '9999-99-99A99:99:99');
  assert.equal(shapeOf('Müller'), 'AAAAAA');
});

test('fixed format: most values share one shape (UUIDs), not free text', () => {
  const uuids = ['02ee2027-c1a4-4b6e-9f3a-1d2c3b4a5e6f', '023a7aad-af10-4c2d-8e9b-0a1b2c3d4e5f', '3b1c3f51-5a2b-4c3d-9e8f-7a6b5c4d3e2f'];
  assert.equal(isFixedFormat(uuids.map((u) => u.replace(/[a-f]/g, '1'))), true);
  assert.equal(isFixedFormat(['KD-567388', 'KD-579980', 'KD-244034', 'KD-313670']), true);
  assert.equal(isFixedFormat(['Marie Becker', 'Dr. Lukas Neumann', 'Tobias Becker', 'Jana Schmitt']), false);
  assert.equal(isFixedFormat(['A1', 'B2']), false, 'too few values to tell');
  assert.equal(isFixedFormat(Array.from({ length: 5 }, (_, i) => `${'Straße '.repeat(8)}${i}`)), false, 'long uniform text with spaces is free text');
  assert.equal(isFixedFormat(Array.from({ length: 5 }, (_, i) => `DOC_${'0'.repeat(60)}${i}_20261016.pdf`)), true, 'long file names of one pattern are a fixed format');
});

test('fixed format: the longest value fits, so nothing is cut off', () => {
  const ids = ['KD-567388', 'KD-579980', 'KD-244034', 'KD-313670', 'KD-1234567'];
  assert.equal(autoColumnWidth(ids, 50, measure, PAD), 10 * 7 + PAD);
  // Long enough to reach the limit at 7 px per character but still a fixed format (48 characters).
  const wide = (texts) => texts.map((s) => s.length * 14);
  const long = Array.from({ length: 5 }, (_, i) => `${'X'.repeat(47)}${i}`);
  assert.equal(autoColumnWidth(long, 50, wide, PAD), FIXED_MAX);
});

test('free text: room for 90 % of the values, a few long ones do not widen it beyond the limit', () => {
  const names = [...Array.from({ length: 18 }, (_, i) => 'N'.repeat(20 + (i % 3))), 'L'.repeat(60), 'L'.repeat(80)];
  const w = autoColumnWidth(names, 50, measure, PAD);
  assert.ok(w >= 22 * 7 + PAD && w < 60 * 7 + PAD, String(w));
  const addresses = Array.from({ length: 10 }, (_, i) => `${'Straße '.repeat(10)}${i}`);
  assert.equal(autoColumnWidth(addresses, 50, measure, PAD), FREE_MAX);
});

test('the title always fits; empty columns get the title width; a lower limit', () => {
  assert.equal(autoColumnWidth(['A', 'B', 'C'], 180, measure, PAD), 180);
  assert.equal(autoColumnWidth([null, '', undefined], 140, measure, PAD), 140);
  assert.equal(autoColumnWidth(['1', '2', '3'], 10, measure, PAD), MIN_WIDTH);
});
