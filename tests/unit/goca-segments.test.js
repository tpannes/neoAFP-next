/**
 * GOCA segments and partial arcs (GOCA for AFP Reference AFPC-0008-03): a new segment starts with
 * the drawing defaults at the origin ("Begin Segment Command", "Current Position"), an appended one
 * goes on with the segment before; the parameters of a partial arc and the current position after
 * it ("Partial Arc (GPARC, GCPARC) Orders").
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runGoca, splitOrders } from '../../src/lib/goca/goca.js';
import { bytes, uint } from '../helpers/afp-builder.js';

const xy = (...values) => bytes(...values.map((v) => uint(v & 0xffff, 2)));
const order = (code, ...data) => {
  const d = bytes(...data);
  return bytes(code, d.length, d);
};
const begin = (flag2 = 0) => order(0x70, uint(0, 4), 0, flag2, uint(0, 2), uint(0, 4));
const APPEND = 0x06;
const GLINE = (...v) => order(0xc1, xy(...v));
const GCLINE = (...v) => order(0x81, xy(...v));
const GBAR = bytes(0x68, 0x00);
const GEAR = order(0x60);
const attr = (code, value) => bytes(code, value);
/** Multiplier with integer and fraction, start and sweep angle in degrees. */
const arc = (mh, mfr, start, sweep) => bytes(mh, mfr, uint(start * 65536, 4), uint(sweep * 65536, 4));

/**
 * Runs graphics data with an identity mapping.
 * @param {Uint8Array[]} parts Graphics data.
 * @param {object} [options] More of the context.
 * @returns {object[]} Items.
 */
const run = (parts, options = {}) => runGoca(splitOrders(bytes(...parts)), { k: 1, toPage: (x, y) => [x, y], report: () => {}, sourceField: 0, fileId: 'f', ...options });
const rounded = (commands) => commands.map((c) => c.map((v) => (typeof v === 'number' ? Math.round(v * 100) / 100 + 0 : v)));

test('a new segment starts with the drawing defaults at the origin, an appended one goes on', () => {
  const set = [attr(0x0a, 0x02), attr(0x19, 0x03), attr(0x18, 0x02), GLINE(10, 10, 50, 50)];
  const [, fresh] = run([begin(), ...set, begin(), GCLINE(7, 7)]);
  const [plain] = run([begin(), GCLINE(7, 7)]);
  assert.deepEqual(fresh, plain, 'as in an object of its own');
  assert.deepEqual(fresh.commands, [['M', 0, 0], ['L', 7, 7]]);
  const [first, more] = run([begin(), ...set, begin(APPEND), GCLINE(7, 7)]);
  assert.deepEqual(more.commands, [['M', 50, 50], ['L', 7, 7]]);
  assert.deepEqual([more.stroke, more.lineWidth, more.dash], [first.stroke, first.lineWidth, first.dash]);
  // The reserved values of APP do not append; the other flags have no say in it.
  for (const flag2 of [0x02, 0x04, 0x10]) assert.deepEqual(run([begin(), ...set, begin(flag2), GCLINE(7, 7)])[1], plain, `FLAG2 ${flag2}`);
  assert.deepEqual(run([begin(), ...set, begin(0x17), GCLINE(7, 7)])[1], more);
});

test('the drawing defaults of a new segment are those of the GDD and the including field', () => {
  const [, item] = run([begin(), attr(0x0a, 0x02), attr(0x19, 0x05), GLINE(0, 0, 9, 9), begin(), GCLINE(7, 7)], {
    defaults: [{ code: 0x19, data: Uint8Array.of(3) }], defaultColor: { color: '#123456', spec: null },
  });
  assert.deepEqual([item.stroke, item.lineWidth], ['#123456', 3 * 14.4]);
});

test('patterns, open areas and open images end with their segment, not before an appended one', () => {
  const pattern = [order(0xde, 0, 0, 0x80, 3, 4, xy(0, 20, 0, 10)), GLINE(0, 0, 20, 10)];
  const box = [attr(0x08, 3), attr(0x28, 4), GBAR, GLINE(0, 0, 9, 0, 9, 9), GEAR];
  assert.ok(run([begin(), ...pattern, order(0x5e), begin(APPEND), ...box])[0].tile, 'defined before the appended data');
  assert.ok(run([begin(), ...pattern, begin(APPEND), order(0x5e), ...box])[0].tile, 'definition completed in the appended data');
  const reports = [];
  const [solid] = run([begin(), ...pattern, order(0x5e), begin(), ...box], { report: (r) => reports.push(r) });
  assert.deepEqual([solid.tile, reports.length], [undefined, 1], 'not known in another segment');
  // A definition without its end does not swallow the next segment.
  assert.deepEqual(run([begin(), ...pattern, begin(), GCLINE(7, 7)]).map((i) => i.commands), [[['M', 0, 0], ['L', 7, 7]]]);
  const open = [GBAR, GLINE(0, 0, 9, 0, 9, 9)];
  assert.equal(run([begin(), ...open, begin(APPEND), GEAR])[0].fill !== null, true, 'area completed in the appended data');
  assert.deepEqual(run([begin(), ...open, begin(), GCLINE(7, 7)]).map((i) => [i.fill, i.commands.length]), [[null, 2]]);
  const image = order(0xd1, xy(5, 5), 1, 0, uint(8, 2), uint(1, 2));
  const rows = [order(0x92, 0xff), order(0x93)];
  assert.equal(run([begin(), image, begin(APPEND), ...rows]).length, 1);
  assert.equal(run([begin(), image, begin(), ...rows]).length, 0);
});

test('partial arc: multiplier of two bytes, angles of four; the line to its start comes first', () => {
  const radius = order(0x22, xy(10, 10, 0, 0));
  const given = run([radius, order(0xe3, xy(100, 100), xy(200, 100), arc(2, 0x80, 0, 90))])[0];
  const points = rounded(given.commands);
  assert.deepEqual([points[0], points[1], points.at(-1)], [['M', 100, 100], ['L', 225, 100], ['L', 200, 125]]);
  assert.ok(points.slice(1).every(([, x, y]) => Math.abs(Math.hypot(x - 200, y - 100) - 25) < 0.02), 'on the circle');
  const [, current] = run([radius, GLINE(0, 0, 100, 100), order(0xa3, xy(200, 100), arc(2, 0x80, 0, 90))]);
  assert.deepEqual(current.commands, given.commands);
  // Angles count modulo 360; fractions of a degree are kept.
  const turned = run([radius, order(0xe3, xy(100, 100), xy(200, 100), arc(2, 0x80, 360, 450))])[0];
  assert.deepEqual(rounded(turned.commands), points);
  const half = rounded(run([radius, order(0xe3, xy(0, 0), xy(0, 0), arc(100, 0, 0.5, 45.25))])[0].commands);
  assert.deepEqual(half.at(-1), ['L', Math.round(1e5 * Math.cos((45.75 * Math.PI) / 180)) / 100, Math.round(1e5 * Math.sin((45.75 * Math.PI) / 180)) / 100]);
});

test('after a partial arc the current position is its end', () => {
  const radius = order(0x22, xy(10, 10, 0, 0));
  for (const start of [order(0xe3, xy(100, 100), xy(200, 100), arc(3, 0, 0, 90)), bytes(order(0x21, xy(100, 100)), order(0xa3, xy(200, 100), arc(3, 0, 0, 90)))]) {
    const [, next] = run([radius, start, GCLINE(0, 0)]);
    assert.deepEqual(rounded(next.commands), [['M', 200, 130], ['L', 0, 0]]);
  }
  // On an ellipse, turned the other way round, it is where the drawn arc ends as well.
  const [ellipse, next] = run([order(0x22, xy(20, -10, 5, 3)), order(0xe3, xy(0, 0), xy(50, 60), arc(1, 0x40, 30, 200)), GCLINE(0, 0)]);
  assert.deepEqual(next.commands[0].slice(1), ellipse.commands.at(-1).slice(1));
  // In an area the next line goes on with the same figure (a pie slice).
  const slice = run([radius, GBAR, order(0xe3, xy(200, 100), xy(200, 100), arc(3, 0, 0, 90)), GCLINE(200, 100), GEAR])[0];
  assert.equal(slice.commands.filter(([c]) => c === 'M').length, 1);
});

test('unchained segments are ignored: they draw nothing and change nothing', () => {
  const UNCHAINED = 0x80;
  const red = attr(0x0a, 0x02);
  const drawn = [begin(), attr(0x19, 0x03), GLINE(10, 10, 50, 50)];
  const alone = run(drawn);
  assert.equal(alone.length, 1);
  // Also an appended one, and a pattern defined in it.
  for (const flag2 of [UNCHAINED, UNCHAINED | APPEND]) {
    const ignored = [begin(flag2), red, GLINE(0, 0, 99, 99), GBAR, GLINE(0, 0, 9, 0, 9, 9), GEAR];
    assert.deepEqual(run([...ignored, ...drawn]), alone);
    assert.deepEqual(run([...drawn, ...ignored]), alone);
    // What is appended after it goes on with the last segment that was drawn.
    assert.deepEqual(run([...drawn, ...ignored, begin(APPEND), GCLINE(7, 7)]), run([...drawn, begin(APPEND), GCLINE(7, 7)]));
  }
});
