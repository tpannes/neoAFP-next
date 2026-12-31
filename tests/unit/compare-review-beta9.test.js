/**
 * AFP compare: findings of the GPT and Gemini reports on 4.0.0-beta.9 (FR-010, FR-040–FR-047).
 * The detection of the word itself is covered in test-print.test.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { graphicsWithoutTestPrint } from '../../src/lib/compare/test-print-structure.js';
import { bytes, field, ID, group, documentOf, environmentGroup, uint, triplet, ebcdic, resource, resourceGroup } from '../helpers/afp-builder.js';
import { AMI, AMB, SCFL, SIM, SBI, BLN, STC, STO, TRN, cs, mapCodedFont } from '../helpers/fixture-text.js';

/** Bars of the solid letters T, E, S, T, 1000 high: x, y, length, whether upright. */
const WORD = [
  [0, 0, 700], [275, 0, 1000, true],
  [850, 0, 600], [850, 425, 450], [850, 850, 600], [850, 0, 1000, true],
  [1600, 0, 600], [1600, 425, 600], [1600, 850, 600], [1600, 0, 575, true], [2050, 425, 575, true],
  [2350, 0, 700], [2625, 0, 1000, true],
];
const rule = (x, y, length, upright, width) => bytes(AMI(x), AMB(y), cs(upright ? 0xe6 : 0xe4, uint(length, 2), uint(width, 2), 0));
const marks = WORD.map(([x, y, length, upright]) => rule(6000 + x, 500 + y, length, upright, 150));
const note = (content) => cs(0xf8, ...new TextEncoder().encode(content));
const nop = (content) => field(ID.NOP, new TextEncoder().encode(content));
const text = (...parts) => bytes(field(ID.BPT), field(ID.PTX, bytes(...parts)), field(ID.EPT));
const line = (content, n) => bytes(AMI(1000), AMB(3000 + n * 400), TRN(content));
const hello = text(SCFL(1), line('HELLO', 0));
const page = (...fields) => group(ID.BPG, 'P1', environmentGroup(11906, 16838, mapCodedFont()), ...fields);
const include = (name) => field('D3AF5F', bytes(ebcdic(name, 8), uint(0, 3), uint(0, 3)));
const segment = (name, ...content) => resource(name, 0xfb, group('D3A85F', name, ...content));
const overlay = (name, ...content) => resource(name, 0xfc, group(ID.BMO, name, environmentGroup(11906, 16838, mapCodedFont()), ...content));

/**
 * Compares the resources and the only page of two files.
 * @param {Uint8Array[]} a Left file: resources, if any, and the page.
 * @param {Uint8Array[]} b Right file.
 * @returns {Promise<{resources: string[], page: string[], drawn: number[]}>} Differences as text, and
 *   the number of test print items on both pages.
 */
async function compare(a, b) {
  const ws = createWorkspace({});
  const ids = [];
  for (const [n, parts] of [a, b].entries()) {
    const data = bytes(...(parts.length > 1 ? [resourceGroup(...parts.slice(0, -1))] : []), documentOf('TESTDOC', parts.at(-1)));
    ids.push((await ws.addFiles([createBufferSource(data, `${n}.afp`)], 'file'))[0].id);
  }
  const shown = (list) => list.map((d) => `${d.change} ${d.shortName}${d.label ? ` ${d.label}` : ''}: ${d.parts.map((p) => `${p.name ?? p.key} ${p.left} → ${p.right}`).join('; ')}`);
  const resources = await ws.compareStructure(...ids, { resources: true });
  const pages = await ws.compareStructure(...ids, { from: { left: 0, right: 0 }, to: { left: 1, right: 1 } });
  const drawn = [];
  for (const id of ids) drawn.push((await ws.getRenderModel(id, 1)).items.filter((i) => i.testPrint).length);
  return { resources: shown(resources.differences), page: shown(pages.page.differences), drawn };
}

/** Graphics orders: points from the lower left, y up. */
const point = (x, y) => bytes(uint(x & 0xffff, 2), uint(y & 0xffff, 2));
const order = (code, ...data) => {
  const body = bytes(...data);
  return bytes(code, body.length, body);
};
const GLINE = (...points) => order(0xc1, ...points);
const GCLINE = (...points) => order(0x81, ...points);
const GSCP = (x, y) => order(0x21, point(x, y));
const GSCOL = (color) => bytes(0x0a, color);
const box = (x, y, w, h) => order(0xc0, 0x40, 0, point(x, 5000 - y), point(x + w, 5000 - y - h));
const beginSegment = (append = false) => bytes(0x70, 12, uint(0, 4), 0, append ? 6 : 0, uint(0, 2), uint(0, 4));
const boxes = WORD.map(([x, y, length, upright]) => (upright ? box(5000 + x, 500 + y, 150, length) : box(5000 + x, 500 + y, length, 150)));

/**
 * A graphics object of 10000 × 5000 units.
 * @param {Uint8Array[]} orders Graphics data.
 * @param {...Uint8Array} more Fields after the data.
 * @returns {Uint8Array} Object.
 */
function graphics(orders, ...more) {
  const units = bytes(0, 0, uint(14400, 2), uint(14400, 2));
  return group('D3A8BB', 'GRAPH001',
    group('D3A8C7', 'OEG00001', field('D3A66B', bytes(triplet(0x43, 1), triplet(0x4b, units.subarray(0, 2), units.subarray(2)), triplet(0x4c, 2, uint(10000, 3), uint(5000, 3)))),
      field('D3AC6B', bytes(1, 23, uint(0, 3), uint(0, 3), uint(0, 2), uint(0x2d00, 2), 0, uint(0, 3), uint(0, 3), uint(0, 2), uint(0x2d00, 2), 1)),
      field('D3A6BB', bytes(0xf7, 7, 0xb0, 0, 0, 0, 2, 0, 1, 0xf6, 18, 0, 0, 0, uint(14400, 2), uint(14400, 2), uint(0, 2), uint(0, 2), uint(10000, 2), uint(0, 2), uint(5000, 2)))),
    field('D3EEBB', bytes(...orders)), ...more);
}

/**
 * The orders left without the ones marked.
 * @param {(Uint8Array|{mark: Uint8Array})[]} orders Orders, the marked ones wrapped.
 * @returns {string[]} Orders as hex.
 */
function left(orders) {
  const marked = [];
  let at = 0;
  const data = bytes(...orders.map((o) => {
    if (o.mark) marked.push([at, at]);
    at += (o.mark ?? o).length;
    return o.mark ?? o;
  }));
  return graphicsWithoutTestPrint(data, marked).map((o) => Buffer.from(o.data).toString('hex'));
}

test('F-01: after a line of the test print the position is its last point', () => {
  const end = GCLINE(point(500, 500));
  assert.deepEqual(left([{ mark: GLINE(point(470, 220), point(470, 100)) }, end]), left([GSCP(470, 100), end]));
  assert.deepEqual(left([{ mark: GLINE(point(1, 2), point(3, 4)) }, { mark: GCLINE(point(5, 6), point(7, 8)) }, end]), left([GSCP(7, 8), end]), 'several');
  assert.deepEqual(left([{ mark: order(0xe1, point(100, 100), 10, 0, 0, 0xf6) }, end]), left([GSCP(110, 90), end]), 'relative line');
  assert.deepEqual(left([{ mark: box(100, 100, 50, 60) }, end]), left([GSCP(100, 4900), end]), 'box');
  const area = [bytes(0x68, 0), GLINE(point(1, 1), point(9, 1), point(9, 9)), order(0x60)].map((mark) => ({ mark }));
  assert.deepEqual(left([...area, end]), left([GSCP(9, 9), end]), 'area');
  const arc = order(0xe3, point(10, 10), point(20, 20), 1, 0, 0, 0, 0, 0, 0, 90, 0, 0);
  assert.deepEqual(left([{ mark: arc }, end]), left([end]), 'partial arc: its end is not known, so nothing is set');
  assert.deepEqual(left([GLINE(point(0, 0), point(20, 20)), { mark: GLINE(point(1, 1), point(9, 9)) }, GSCP(20, 20), end]), left([GLINE(point(0, 0), point(20, 20)), end]), 'moved back');
});

test('F-01: settings are no drawing, and in any order', () => {
  const reference = order(0xa0, 0, 0, point(5, 6));
  const drawn = GLINE(point(100, 100), point(200, 200));
  const mark = { mark: GLINE(point(10, 20), point(30, 40)) };
  assert.deepEqual(left([mark, reference, drawn]), left([reference, drawn]));
  assert.deepEqual(left([mark, GSCOL(2), bytes(0x19, 3), GSCP(1, 1), GCLINE(point(2, 2))]), left([GSCP(1, 1), bytes(0x19, 3), GSCOL(2), GCLINE(point(2, 2))]));
  assert.notDeepEqual(left([mark, reference, drawn]), left([order(0xa0, 0, 0, point(5, 7)), drawn]), 'another reference point');
});

test('F-01: nothing goes over into the next segment', () => {
  const mark = { mark: GLINE(point(10, 20), point(30, 40)) };
  const next = [beginSegment(), GCLINE(point(5, 5))];
  assert.deepEqual(left([beginSegment(), GSCOL(2), mark, GSCOL(7), bytes(0x71, 0), ...next]), left([beginSegment(), bytes(0x71, 0), ...next]));
  // An appended one goes on with position and settings.
  const appended = [beginSegment(true), GCLINE(point(5, 5))];
  assert.deepEqual(left([beginSegment(), GSCOL(2), mark, ...appended]).length, 5, 'color and position count');
  assert.deepEqual(left([beginSegment(), GSCOL(2), mark, ...appended]), left([beginSegment(), ...[beginSegment(true), GSCP(30, 40), GSCOL(2), GCLINE(point(5, 5))]]));
  // An area or a pattern definition that its segment leaves open ends there: what follows counts as usual.
  for (const open of [bytes(0x68, 0), order(0xde, 0, 0, 0, 3, 4, uint(0, 8))]) {
    const after = [beginSegment(), GSCOL(7), GCLINE(point(5, 5))];
    assert.deepEqual(left([beginSegment(), open, beginSegment(), GSCOL(2), mark, ...after]), left([beginSegment(), open, beginSegment(), ...after]));
  }
});

test('an unchained segment changes no position and no setting of what is drawn', () => {
  const unchained = [bytes(0x70, 12, uint(0, 4), 0, 0x80, uint(0, 2), uint(0, 4)), GSCOL(7), GCLINE(point(900, 900))];
  const mark = { mark: GLINE(point(10, 20), point(30, 40)) };
  const appended = [beginSegment(true), GCLINE(point(5, 5))];
  assert.deepEqual(left([beginSegment(), GSCOL(2), mark, ...unchained, ...appended]), left([beginSegment(), ...unchained, beginSegment(true), GSCP(30, 40), GSCOL(2), GCLINE(point(5, 5))]));
});

test('F-01: a custom pattern has its own settings', () => {
  const pattern = [order(0xde, 0, 0, 0, 1, 1, uint(0, 2), uint(10, 2), uint(0, 2), uint(10, 2)), GSCOL(4), GCLINE(point(5, 5)), order(0x5e)];
  const end = GCLINE(point(9, 9));
  const cleaned = left([GSCOL(2), ...pattern, end]);
  assert.equal(cleaned.filter((o) => o === '000a02').length, 1, 'the color before holds after it');
  assert.deepEqual(cleaned.length, 6);
});

test('F-01: a graphics object with the test print before a line from the current position', async () => {
  const lines = [GLINE(point(500, 1000), point(3000, 1000)), GCLINE(point(3000, 2000))];
  const [a, b] = [[...lines.slice(0, 1), ...boxes, GSCP(3000, 1000), ...lines.slice(1)], lines];
  const r = await compare([page(hello, graphics(a))], [page(hello, graphics(b))]);
  assert.deepEqual([r.page, r.drawn], [[], [WORD.length, 0]]);
  const shifted = await compare([page(hello, graphics([...lines.slice(0, 1), ...boxes, ...lines.slice(1)]))], [page(hello, graphics(b))]);
  assert.equal(shifted.page.length, 1, 'without the way back the line starts elsewhere');
});

const mapSegments = (...names) => field('D3B15F', bytes(12, 0, 0, 0, ...names.flatMap((n) => [uint(0, 4), ebcdic(n, 8)])));
const real = segment('S1REAL', hello);
const stamp = segment('S1TEST', text(...marks));

test('F-02: a page segment map that names a test print beside another segment', async () => {
  const withMap = (names, ...fields) => group(ID.BPG, 'P1', environmentGroup(11906, 16838, mapCodedFont(), mapSegments(...names)), ...fields);
  const a = [real, stamp, withMap(['S1REAL', 'S1TEST'], include('S1REAL'), include('S1TEST'))];
  const b = [real, withMap(['S1REAL'], include('S1REAL'))];
  for (const [x, y] of [[a, b], [b, a]]) {
    const r = await compare(x, y);
    assert.deepEqual([r.resources, r.page], [[], []]);
  }
  const other = [real, segment('S1MORE', hello), withMap(['S1REAL', 'S1MORE'], include('S1REAL'), include('S1MORE'))];
  const r = await compare(a, other);
  assert.deepEqual(r.page.filter((d) => d.includes('MPS')).join(), 'changed MPS: RG 2 PsegName null → S1MORE', 'the test print is no part of the difference');
});

test('F-03: the test print of a page segment is looked for at the size it has on the page', async () => {
  // Height 24 pels at 240 dpi, strokes of 3 pels, one pel between the letters.
  const small = [[0, 0, 17], [7, 0, 24, true], [18, 0, 14], [18, 10, 11], [18, 21, 14], [18, 0, 24, true],
    [33, 0, 14], [33, 10, 14], [33, 21, 14], [33, 0, 13, true], [44, 10, 14, true], [48, 0, 17], [55, 0, 24, true]];
  const environment = (dpiX, dpiY, ...conditions) => {
    const units = bytes(0, 0, uint(dpiX * 10, 2), uint(dpiY * 10, 2));
    const size = [uint(Math.round(8.27 * dpiX), 3), uint(Math.round(11.7 * dpiY), 3)];
    return group(ID.BAG, 'AEG1', mapCodedFont(), field(ID.PGD, bytes(units, ...size, uint(0, 3))), field(ID.PTD, bytes(units, ...size, uint(0, 2), ...conditions)));
  };
  const at240 = small.map(([x, y, length, upright]) => rule(200 + x, 100 + y, length, upright, 3));
  // 240 × 600 dpi: the height in finer units.
  const uneven = WORD.map(([x, y, length, upright]) => rule(200 + Math.round(x / 15), 100 + Math.round(y / 4), Math.round(length / (upright ? 4 : 15)), upright, upright ? 10 : 37));
  for (const [dpiY, rules] of [[240, at240], [600, uneven]]) {
    const file = (stamped) => [real, ...(stamped ? [segment('S1SMAL', text(...rules))] : []),
      group(ID.BPG, 'P1', environment(240, dpiY), hello, ...(stamped ? [include('S1SMAL')] : []))];
    const r = await compare(file(true), file(false));
    assert.deepEqual(r, { resources: [], page: [], drawn: [WORD.length, 0] }, `240 × ${dpiY}`);
  }
});

/**
 * A form definition with a page overlay and a medium overlay in its medium map.
 * @param {string[]} names Overlays.
 * @returns {Uint8Array} Resource.
 */
function formDefinition(...names) {
  const units = bytes(0, 0, uint(14400, 2), uint(14400, 2));
  const include = (n) => triplet(0x6c, 0xdf, ebcdic(n, 8), uint(0, 3), uint(0, 3), uint(0, 2));
  return resource('F1FORM', 0xfe, group('D3A8CD', 'F1FORM',
    group('D3A8C4', 'DEG00001', field('D3A688', bytes(units, uint(11906, 3), uint(16838, 3), 0))),
    group('D3A8CC', 'M1MAP', field('D3A288', bytes(uint(1, 2), uint(1, 2), 0, 1)),
      ...(names.length ? [field('D3B1DF', bytes(12, 0, 0, 0, ...names.flatMap((n, i) => [i + 1, 0, 0, 0, ebcdic(n, 8)])))] : []),
      field('D3A788', bytes(1, 0xff, 0xf4, 1, ...names.flatMap((_, i) => [0xf2, i + 1]))),
      ...names.map((n) => field('D3ABD8', bytes(uint(18, 2), triplet(0x02, 0x84, 0, ebcdic(n, 8)), triplet(0x24, 0x02, 1)))),
      ...(names.length ? [field('D3A7AF', bytes(1, 0, ...names.map(include)))] : []))));
}

test('F-04: a form definition that puts a test print on pages and sheets', async () => {
  const [test_, more] = [overlay('O1TEST', text(...marks)), overlay('O1MORE', hello)];
  const a = [test_, formDefinition('O1TEST'), page(hello)];
  for (const other of [[formDefinition(), page(hello)], [test_, formDefinition(), page(hello)]]) {
    const r = await compare(a, other);
    assert.deepEqual([r.resources, r.page], [[], []]);
    assert.deepEqual((await compare(other, a)).resources, [], 'sides swapped');
  }
  assert.deepEqual((await compare([test_, more, formDefinition('O1TEST', 'O1MORE'), page(hello)], [more, formDefinition('O1MORE'), page(hello)])).resources
    .filter((d) => /O1TEST/.test(d)), [], 'beside another overlay');
  const r = await compare([more, formDefinition('O1MORE'), page(hello)], [more, formDefinition(), page(hello)]);
  assert.match(r.resources.join(), /^changed BFM F1FORM.*MMO.*MPO.*PMC/, 'another overlay counts');
});

test('F-05: initial text conditions in the descriptor hold at the start of a text object', async () => {
  const units = bytes(0, 0, uint(14400, 2), uint(14400, 2));
  const size = [uint(11906, 3), uint(16838, 3)];
  const file = (conditions, ...parts) => [group(ID.BPG, 'P1', group(ID.BAG, 'AEG1', mapCodedFont(), field(ID.PGD, bytes(units, ...size, uint(0, 3))),
    field(ID.PTD, bytes(units, ...size, uint(0, 2), ...conditions))), text(...parts))];
  const own = [AMI(100), AMB(3000), TRN('HELLO')];
  const difference = async (conditions, ...before) => (await compare(file(conditions, ...before, ...own), file(conditions, ...own))).page;
  assert.deepEqual(await difference([SCFL(1)], STC(2), ...marks, STC(0xff07)), [], 'black again');
  assert.deepEqual(await difference([SCFL(1), STO(0)], ...marks, STO(90), STO(0)), [], 'upright again');
  assert.deepEqual(await difference([SCFL(1), STC(2)], STC(0xff07), ...marks, STC(2)), [], 'the color of the descriptor again');
  assert.equal((await difference([SCFL(1), STC(2)], ...marks, STC(0xff07))).length, 1, 'black instead of the color of the descriptor');
  assert.equal((await difference([SCFL(1)], ...marks, STC(2))).length, 1, 'another color');
});

test('F-06: moves along the line right before Begin Line have no effect', async () => {
  const start = [SCFL(1), SIM(100), SBI(400), AMI(100), AMB(3000), TRN('LINE')];
  const end = [BLN(), TRN('NEXT')];
  const difference = async (...between) => (await compare([page(text(...start, ...marks, ...between, ...end))], [page(text(...start, ...end))])).page;
  assert.deepEqual(await difference(AMI(100), AMB(3000)), []);
  assert.equal((await difference(AMI(100), AMB(3400))).length, 1, 'another line');
  assert.ok((await difference(AMI(4000), STO(90), STO(0), STO(90))).length, 'a turn after the move');
});

test('GPT 06: NOPs in what draws nothing but the test print are compared', async () => {
  const places = {
    'page segment': (...notes) => [segment('S1TEST', text(...marks), ...notes.map(nop)), page(hello, include('S1TEST'))],
    'graphics object': (...notes) => [page(hello, graphics([beginSegment(), ...boxes], ...notes.map(nop)))],
    'text object': (...notes) => [page(hello, text(...notes.map(note), ...marks))],
    'overlay': (...notes) => [overlay('O1TEST', text(...notes.map(note), ...marks)), page(hello)],
  };
  for (const [name, file] of Object.entries(places)) {
    const differences = async (a, b) => {
      const r = await compare(a, b);
      return [...r.resources, ...r.page];
    };
    assert.deepEqual(await differences(file('X'), file('X')), [], `${name}: equal`);
    assert.match((await differences(file('X'), file('Y'))).join('|'), /^[^|]*(X → |58 → )[^|]*$/, `${name}: changed`);
    assert.equal((await differences(file('X'), file())).length, 1, `${name}: missing`);
    assert.equal((await differences(file(), file('X'))).length, 1, `${name}: added`);
    assert.ok((await differences(file('X', 'Y'), file('Y', 'X'))).length, `${name}: moved`);
    assert.deepEqual(await differences(file('X'), [page(hello)]), [], `${name}: gone with the test print`);
    assert.deepEqual(await differences([page(hello)], file('X')), [], `${name}: gone with the test print, sides swapped`);
  }
});

test('GPT 06: a graphics object that draws something else is not paired with a test print', async () => {
  const other = graphics([beginSegment(), GLINE(point(1, 1), point(500, 900))]);
  const r = await compare([page(hello, graphics([beginSegment(), ...boxes]))], [page(hello, other)]);
  assert.deepEqual(r.page.map((d) => d.split(':')[0]), ['added BGR GRAPH001']);
});

test('F-08: the test print of a medium overlay is marked on the sheet', async () => {
  const ws = createWorkspace({});
  const data = bytes(resourceGroup(overlay('O1TEST', text(...marks)), formDefinition('O1TEST')), documentOf('TESTDOC', page(hello)));
  const [file] = await ws.addFiles([createBufferSource(data, 'm.afp')], 'file');
  const { items } = await ws.getSheetRenderModel(file.id, 1, 'front');
  const medium = items.filter((i) => i.mediumOverlay);
  assert.deepEqual([medium.length, medium.filter((i) => i.testPrint).length], [WORD.length, WORD.length]);
});
