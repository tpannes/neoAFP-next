/**
 * GOCA Set Current Defaults in the GDD (T394): the defaults become the initial attributes and the
 * drawing default that orders with a default value return to; the normal line width scales the
 * line width multiplier.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runGoca, readGdd, currentDefaults, splitOrders } from '../../src/lib/goca/goca.js';

const ctx = (defaults) => ({ k: 1, toPage: (x, y) => [x, -y], report: () => {}, sourceField: 0, fileId: 'f', defaults });
// Line from (0, 0) to (100, 0): GLINE at given position X'C1'.
const line = [0xc1, 0x08, 0, 0, 0, 0, 0, 100, 0, 0];

test('SCD items become orders; FLAGS bit 0 B\'0\' sets standard defaults', () => {
  // SET X'00' drawing, mask bit 0 (color X'0002' red); SET X'01' line, mask bits 1 (width 3);
  // SET X'11' normal line width 30.
  const gdd = Uint8Array.of(0x21, 0x06, 0x00, 0x80, 0x00, 0x80, 0x00, 0x02, 0x21, 0x05, 0x01, 0x40, 0x00, 0x80, 0x03,
    0x21, 0x06, 0x11, 0x80, 0x00, 0x80, 0x00, 30);
  const { defaults } = readGdd(gdd);
  assert.deepEqual(defaults.map((o) => o.code), [0x26, 0x19, 'normalLineWidth']);
  assert.deepEqual(currentDefaults(Uint8Array.of(0x00, 0x80, 0x00, 0x00, 0x00, 0x02)), []);
});

test('defaults are the initial attributes and the drawing default', () => {
  const { defaults } = readGdd(Uint8Array.of(0x21, 0x06, 0x00, 0x80, 0x00, 0x80, 0x00, 0x02, 0x21, 0x05, 0x01, 0x40, 0x00, 0x80, 0x03,
    0x21, 0x06, 0x11, 0x80, 0x00, 0x80, 0x00, 30));
  const [first] = runGoca(splitOrders(Uint8Array.from(line)), ctx(defaults));
  assert.equal(first.stroke, '#ff0000');
  assert.equal(first.lineWidth, 90);
  // GSCOL blue, then GSCOL X'00' (drawing default) returns to red.
  const items = runGoca(splitOrders(Uint8Array.from([0x0a, 0x01, ...line, 0x0a, 0x00, ...line])), ctx(defaults));
  assert.deepEqual(items.map((i) => i.stroke), ['#0000ff', '#ff0000']);
  // Without SCD: black, about 0.01 inch.
  const [plain] = runGoca(splitOrders(Uint8Array.from(line)), ctx([]));
  assert.deepEqual([plain.stroke, plain.lineWidth], ['#000000', 14.4]);
});

test('GSFLW X\'0000\' returns to the drawing default line width (conformance review finding 11)', () => {
  const widths = (defaults, ...orders) => runGoca(splitOrders(Uint8Array.from(orders.flat())), ctx(defaults)).map((i) => i.lineWidth);
  // Without SCD: GSFLW 2.5, then GSFLW 0 back to the normal width.
  assert.deepEqual(widths([], line, [0x11, 0x02, 0x02, 0x80], line, [0x11, 0x02, 0x00, 0x00], line), [14.4, 36, 14.4]);
  // SCD line width 3 × normal width 30: GSFLW 0 returns to 90, not to the standard default.
  const { defaults } = readGdd(Uint8Array.of(0x21, 0x05, 0x01, 0x40, 0x00, 0x80, 0x03, 0x21, 0x06, 0x11, 0x80, 0x00, 0x80, 0x00, 30));
  assert.deepEqual(widths(defaults, [0x11, 0x02, 0x01, 0x00], line, [0x11, 0x02, 0x00, 0x00], line), [30, 90]);
});
