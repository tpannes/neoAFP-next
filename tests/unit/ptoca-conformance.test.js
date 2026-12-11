/**
 * PTOCA cases of the conformance review of 2026-12-08 (findings 3–5, 7–10):
 * - Set Text Orientation keeps the current presentation position (an Xp,Yp point) and takes Ic
 *   and Bc anew in the new axes (PTOCA Reference AFPC-0009-04, "STO", Pragmatics).
 * - The I-axis takes the measurement unit of the Xp/Yp axis parallel to it, the B-axis the unit
 *   of the other one ("Measurement Units", Pragmatics).
 * - Temporary Baseline Move: X'02' (subscript) moves away from the I-axis (Bc + INCRMENT), X'03'
 *   (superscript) towards it; without INCRMENT half the current baseline increment ("TBM").
 * - Without SBI the baseline increment does not follow the active font ("SBI", Note).
 * - Intercharacter adjustment applies inside words only, not around spaces ("SIA").
 * - Underscore bypass flags: bypassed white space ends an underscore area, other forward moves are
 *   underscored ("USC").
 * - A rule of explicit width or length zero draws nothing ("DIR", Pragmatics).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPtoca, textToSpace, spaceToText } from '../../src/lib/ptoca/ptoca.js';
import { textToPage } from '../../src/lib/render/page-renderer.js';
import { bytes, uint } from '../helpers/afp-builder.js';
import { cs, AMB, AMI, RMI, SBI, STO, BLN, SCFL } from '../helpers/fixture-text.js';

/** A font of the test: every character 10 units wide, baseline increment 20. */
const FONT = {
  split: (b) => [...b].map((code) => ({ code })),
  glyph: (code) => ({ id: code, unicode: 'A', advance: 10, variableSpace: false }),
  baselineIncrement: 20,
  underscore: { position: 2, width: 1 },
};
const A = cs(0xda, 0xc1);
const SPACE = { x: 0, y: 0, width: 1000, height: 1000 };
/** STO with any two orientations in degrees. */
const STO2 = (i, b) => cs(0xf6, uint((i / 90) * 0x2d00, 2), uint((b / 90) * 0x2d00, 2));
/** TBM: direction, optionally precision and increment. */
const TBM = (dir, inc) => (inc === undefined ? cs(0x78, dir) : cs(0x78, dir, 0, uint(inc, 2)));

/**
 * Runs text controls and returns the page position of each text segment.
 * @param {object} units Unit factors {k, ky}.
 * @param {...Uint8Array} controls Control sequences.
 * @returns {number[][]} Page x and y per segment.
 */
function positions(units, ...controls) {
  const { segments } = runPtoca([bytes(...controls)], { ...units, space: SPACE, font: () => FONT, report: () => {} });
  return segments.map((s) => textToPage(s.i, s.b, s.iDeg, s.bDeg, SPACE).map((v) => Math.round(v * 1000) / 1000));
}

test('text space coordinates and text positions map both ways in every orientation', () => {
  for (const [i, b] of [[0, 90], [90, 180], [180, 270], [270, 0], [90, 0], [0, 270]]) {
    const [x, y] = textToSpace(30, 70, i, b, 1000, 800);
    assert.deepEqual(spaceToText(x, y, i, b, 1000, 800).map(Math.round), [30, 70], `${i}/${b}`);
  }
});

test('STO keeps the current position on the page (finding 3)', () => {
  assert.deepEqual(positions({ k: 1 }, AMI(100), AMB(200), STO2(90, 0), A), [[100, 200]], '90/0, origin top left');
  assert.deepEqual(positions({ k: 1 }, AMI(100), AMB(200), STO(90), A), [[100, 200]], '90/180, origin top right');
  assert.deepEqual(positions({ k: 1 }, AMI(100), AMB(200), STO(180), A), [[100, 200]], '180/270, origin bottom right');
});

test('after STO, the text runs on in the new inline direction from that position', () => {
  const { segments } = runPtoca([bytes(AMI(100), AMB(200), STO(90), A, A)], { k: 1, space: SPACE, font: () => FONT, report: () => {} });
  const [[x1, y1], [x2, y2]] = [0, 10].map((di) => textToPage(segments[0].i + di, segments[0].b, 90, 180, SPACE));
  assert.deepEqual([x1, y1, x2, y2], [100, 200, 100, 210]);
});

test('baseline moves use the Yp unit and inline moves the Xp unit in the standard orientation (finding 4)', () => {
  // 14 400 Xp-units and 7 200 Yp-units per 10 inches: one Yp-unit is two page units.
  assert.deepEqual(positions({ k: 1, ky: 2 }, AMI(100), AMB(100), A), [[100, 200]]);
});

test('turned by 90 degrees, the I-axis takes the Yp unit and the B-axis the Xp unit', () => {
  // STO 90/180: I runs down the page (Yp), B to the left (Xp); origin top right.
  assert.deepEqual(positions({ k: 1, ky: 2 }, STO(90), AMI(100), AMB(100), A), [[900, 200]]);
});

test('TBM X\'02\' is a subscript, X\'03\' a superscript, X\'01\' returns (finding 5)', () => {
  const baselines = (...controls) => runPtoca([bytes(AMB(100), ...controls)], { k: 1, font: () => FONT, report: () => {} }).segments.map((s) => s.b);
  assert.deepEqual(baselines(TBM(2, 10), A), [110], 'subscript');
  assert.deepEqual(baselines(TBM(3, 10), A), [90], 'superscript');
  assert.deepEqual(baselines(TBM(2, 10), A, TBM(2, 10), A, TBM(1), A), [110, 120, 100], 'multi-offset and return');
  assert.deepEqual(baselines(TBM(2, 10), A, TBM(3, 10), A), [110, 100], 'opposite direction cancels');
});

test('TBM without increment or with the default indicator moves half the baseline increment', () => {
  const baselines = (...controls) => runPtoca([bytes(AMB(100), ...controls)], { k: 1, font: () => FONT, report: () => {} }).segments.map((s) => s.b);
  assert.deepEqual(baselines(SBI(20), TBM(2), A), [110], 'short form after SBI 20');
  assert.deepEqual(baselines(TBM(3, 0xffff), A), [90], 'default indicator, font increment 20');
});

/** Fonts of the tests below: local id 0 has baseline increment 20, local id 1 has 40. */
const FONTS = (lid) => ({ ...FONT, baselineIncrement: lid === 0 ? 20 : 40, glyph: (code) => ({ id: code, unicode: code === 0x40 ? ' ' : 'A', advance: 10, variableSpace: code === 0x40 }) });
const run = (...controls) => runPtoca([bytes(...controls)], { k: 1, font: FONTS, report: () => {} });
const TEXT = (s) => cs(0xda, ...[...s].map((c) => (c === ' ' ? 0x40 : 0xc1)));
const SIA = (v) => cs(0xc2, uint(Math.abs(v), 2), v < 0 ? 1 : 0);
const USC = (flags) => cs(0x76, flags);
const rules = (...controls) => run(...controls).rules.map((r) => [r.i, r.length]);

test('without SBI, a font change keeps the baseline increment (finding 7)', () => {
  assert.deepEqual(run(BLN(), A, SCFL(1), BLN(), A).segments.map((s) => s.b), [20, 40]);
  assert.deepEqual(run(SBI(30), BLN(), A, SCFL(1), BLN(), A).segments.map((s) => s.b), [30, 60], 'with SBI');
});

test('intercharacter adjustment applies inside words, not around spaces (finding 8)', () => {
  const glyphs = (...controls) => run(...controls).segments.flatMap((s) => s.glyphs.map((g) => s.i + g.di));
  assert.deepEqual(glyphs(SIA(2), TEXT('A A')), [0, 10, 20]);
  assert.deepEqual(glyphs(SIA(2), TEXT('AAA')), [0, 12, 24], 'inside a word');
  assert.deepEqual(glyphs(SIA(2), TEXT('AA'), RMI(5), TEXT('A')), [0, 12, 27], 'no adjustment after RMI');
  assert.deepEqual(glyphs(SIA(-2), TEXT('AA A')), [0, 8, 18, 28], 'decrement');
});

test('underscore bypasses what its flags say and underscores the rest (finding 9)', () => {
  assert.deepEqual(rules(USC(0x02), TEXT('A A')), [[0, 10], [20, 10]], 'spaces bypassed');
  assert.deepEqual(rules(USC(0x01), TEXT('A A')), [[0, 30]], 'no bypass');
  assert.deepEqual(rules(USC(0x01), TEXT('A'), RMI(20), TEXT('A'), USC(0x00)), [[0, 40]], 'relative move underscored');
  assert.deepEqual(rules(USC(0x08), TEXT('A'), RMI(20), TEXT('A')), [[0, 10], [30, 10]], 'relative move bypassed');
  assert.deepEqual(rules(USC(0x04), TEXT('A'), AMI(50), TEXT('A'), RMI(10), TEXT('A')), [[0, 10], [50, 30]], 'absolute move bypassed');
  assert.deepEqual(rules(USC(0x01), TEXT('A'), USC(0x00), TEXT('A')), [[0, 10]], 'ending USC');
  assert.deepEqual(rules(USC(0x01), TEXT('A'), BLN(), TEXT('A')), [[0, 10], [0, 10]], 'a new line ends the area');
});

test('a rule of explicit width or length zero draws nothing; without width the font default (finding 10)', () => {
  const DIR = (...p) => cs(0xe4, ...p);
  assert.deepEqual(run(DIR(uint(100, 2), 0, 0, 0)).rules, [], 'width 0');
  assert.deepEqual(run(DIR(uint(0, 2), 0, 5, 0)).rules, [], 'length 0');
  assert.deepEqual(run(DIR(uint(100, 2))).rules.map((r) => [r.length, r.width]), [[100, 1]], 'width omitted: underscore width');
  assert.deepEqual(run(DIR(uint(100, 2), 0, 3, 0x80)).rules.map((r) => [r.length, r.width]), [[100, 3.5]], 'width 3.5');
});
