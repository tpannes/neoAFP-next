/**
 * AFP compare without the test print (FR-047): the word "TEST" drawn from rules never counts, on
 * the page and in its structure, also when its rules stand between the other text.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { testPrintMarks } from '../../src/lib/compare/test-print-structure.js';
import { bytes, field, ID, group, documentOf, environmentGroup, uint, triplet, ebcdic, resource, resourceGroup, listFields } from '../helpers/afp-builder.js';
import { AMI, AMB, SCFL, STC, STO, TRN, cs, mapCodedFont } from '../helpers/fixture-text.js';

/** Bars of the solid letters T, E, S, T: x, y, length, whether upright. */
const WORD = [
  [0, 0, 700], [275, 0, 1000, true],
  [850, 0, 600], [850, 425, 450], [850, 850, 600], [850, 0, 1000, true],
  [1600, 0, 600], [1600, 425, 600], [1600, 850, 600], [1600, 0, 575, true], [2050, 425, 575, true],
  [2350, 0, 700], [2625, 0, 1000, true],
];
const note = (text) => cs(0xf8, ...new TextEncoder().encode(text));
/** The rules of the test print, each with the moves to its place. */
const marks = (before = []) => WORD.map(([x, y, length, upright]) => bytes(...before, AMI(6000 + x), AMB(500 + y), cs(upright ? 0xe6 : 0xe4, uint(length, 2), uint(150, 2), 0)));
const line = (text, n, ...more) => bytes(...more, AMI(1000), AMB(3000 + n * 400), TRN(text));
const ptx = (...parts) => field(ID.PTX, bytes(...parts));
const page = (...fields) => documentOf('TESTDOC', group(ID.BPG, 'P1', environmentGroup(11906, 16838, mapCodedFont()), ...fields));
const text = (...parts) => bytes(field(ID.BPT), ptx(...parts), field(ID.EPT));

/**
 * Compares the only page of two files.
 * @param {Uint8Array} a Left file.
 * @param {Uint8Array} b Right file.
 * @returns {Promise<{found: string[], drawn: number[]}>} Differences in the page as text, and the
 *   number of test print items on both pages.
 */
async function compare(a, b) {
  const ws = createWorkspace({});
  const ids = [];
  for (const [n, d] of [a, b].entries()) ids.push((await ws.addFiles([createBufferSource(d, `${n}.afp`)], 'file'))[0].id);
  const r = await ws.compareStructure(...ids, { from: { left: 0, right: 0 }, to: { left: 1, right: 1 } });
  const drawn = [];
  for (const id of ids) drawn.push((await ws.getRenderModel(id, 1)).items.filter((i) => i.testPrint).length);
  return { found: r.page.differences.map((d) => `${d.change} ${d.shortName} ${d.parts.map((p) => `${p.name ?? p.key}: ${p.left} → ${p.right}`).join('; ')}`), drawn };
}

const plain = page(text(SCFL(1), line('Hello', 0), line('World', 1)));

test('the rules of a test print between, before and after the text do not count', async () => {
  const [first, ...rest] = marks();
  const files = {
    after: page(text(SCFL(1), line('Hello', 0), line('World', 1), note(''), ...marks())),
    before: page(text(STO(0), ...marks(), SCFL(1), line('Hello', 0), line('World', 1))),
    between: page(text(first, SCFL(1), line('Hello', 0), ...rest, line('World', 1))),
    'turned and colored': page(text(SCFL(1), line('Hello', 0), STC(2), ...rest, STO(270), STO(0), first, STC(0), line('World', 1))),
    'in a field of its own': page(field(ID.BPT), ptx(SCFL(1), line('Hello', 0), line('World', 1)), ptx(...marks()), field(ID.EPT)),
    'over a field border': page(field(ID.BPT), ptx(first, SCFL(1), line('Hello', 0)), ptx(...rest, line('World', 1)), field(ID.EPT)),
    'in an object of its own': page(text(...marks()), text(SCFL(1), line('Hello', 0), line('World', 1))),
  };
  const colored = page(text(SCFL(1), line('Hello', 0), STC(0), line('World', 1)));
  for (const [name, file] of Object.entries(files)) {
    const other = name === 'turned and colored' ? colored : plain;
    assert.deepEqual(await compare(file, other), { found: [], drawn: [WORD.length, 0] }, name);
    assert.deepEqual((await compare(other, file)).found, [], `${name}, sides swapped`);
  }
});

test('an object left without anything to draw counts as not there', async () => {
  const hello = text(SCFL(1), line('Hello', 0));
  assert.deepEqual((await compare(page(text(...marks()), hello), page(text(AMI(5), AMB(5)), hello))).found, []);
});

test('a test print from graphics or an included page segment does not count either', async () => {
  const file = { id: 'f', index: { id: [], dataLength: [] } };
  const items = [{ testPrint: true, sourceField: 4 }, { sourceField: 7 }, { testPrint: true, sourceField: 7 },
    { testPrint: true, sourceField: 90, via: [{ fileId: 'f', row: 9 }] }];
  assert.deepEqual([...testPrintMarks(file, items).rows], [4, 9]);
  assert.equal(testPrintMarks(file, [{ sourceField: 7 }]), null);
});

test('a NOP written before every element goes with the rule', async () => {
  const n = note('PART');
  const with_ = page(text(SCFL(1), n, line('Hello', 0), ...marks([n]), n, line('World', 1)));
  assert.deepEqual((await compare(with_, page(text(SCFL(1), n, line('Hello', 0), n, line('World', 1))))).found, []);
});

test('test prints at different places are the same, other differences beside them are found', async () => {
  const [first, ...rest] = marks();
  const a = page(text(first, SCFL(1), line('Hello', 0), ...rest, line('World', 1)));
  assert.deepEqual((await compare(a, page(text(SCFL(1), line('Hello', 0), line('World', 1), ...marks())))).found, []);
  assert.deepEqual((await compare(a, page(text(SCFL(1), line('Hello', 0), line('Moon', 1))))).found, ['changed PTX TRN – Transparent Data: World → Moon']);
  assert.deepEqual((await compare(a, page(text(SCFL(1), line('Hello', 0), line('World', 2))))).found, ['changed PTX AMB – Absolute Move Baseline: 3400 → 3800']);
  const rule = bytes(AMI(1000), AMB(9000), cs(0xe4, uint(500, 2), uint(20, 2), 0));
  const other = await compare(a, page(text(SCFL(1), line('Hello', 0), line('World', 1), rule)));
  assert.match(other.found.join(), /DIR – Draw I-axis Rule: null → 01 F4 00 14 00/);
});

test('without the whole word every rule counts', async () => {
  const r = await compare(page(text(SCFL(1), line('Hello', 0), line('World', 1), ...marks().slice(0, 6))), plain);
  assert.equal(r.drawn[0], 0);
  assert.equal(r.found.length, 1);
});

/** Text objects with and without the test print in front of them. */
const own = text(...marks());
const hello = [SCFL(1), line('Hello', 0)];

test('settings after a test print that only bring back what held before do not count (check of beta.8)', async () => {
  const cases = {
    'black again': STC(0xff07), 'no adjustment': cs(0xc2, uint(0, 2), 0), 'an empty suppression': bytes(cs(0xf2, 5), cs(0xf4, 5)),
  };
  for (const [name, after] of Object.entries(cases)) {
    assert.deepEqual((await compare(page(text(...marks(), after, ...hello)), page(text(...hello)))).found, [], name);
  }
  const suppressed = page(text(cs(0xf2, 5), ...marks(), cs(0xf4, 5), ...hello));
  assert.deepEqual((await compare(suppressed, page(text(...hello)))).found, [], 'around the test print');
  assert.equal((await compare(page(text(...marks(), STC(2), ...hello)), page(text(...hello)))).found.length, 1, 'red is a difference');
});

test('an absolute move after a turn counts, also with the number from before it (check of beta.8)', async () => {
  const turned = (...moves) => page(own, text(SCFL(1), AMI(300), AMB(2000), TRN('A'), STO(90), AMI(3000), ...moves, TRN('B')));
  const r = await compare(turned(AMB(2000)), turned());
  assert.equal(r.found.length, 1);
  assert.match(r.found[0], /AMB/);
});

test('moves inside an underscore draw and count (check of beta.8)', async () => {
  const lined = (...moves) => page(own, text(SCFL(1), AMI(300), AMB(2000), cs(0x76, 1), TRN('A'), ...moves, TRN('B'), cs(0x76, 0)));
  assert.equal((await compare(lined(AMI(4000), AMI(2000)), lined(AMI(2000)))).found.length, 1);
  assert.equal((await compare(page(text(cs(0x76, 1), ...marks()), text(...hello)), page(own, text(...hello)))).found.length, 1, 'only the moves of the test print');
});

test('a NOP beside a test print counts with its content and place (check of beta.8)', async () => {
  const nop = (content) => field(ID.NOP, new TextEncoder().encode(content));
  const beside = (content) => page(field(ID.BPT), ptx(...marks()), nop(content), field(ID.EPT));
  assert.equal((await compare(beside('X'), beside('Y'))).found.length, 1, 'content');
  assert.deepEqual((await compare(beside('X'), beside('X'))).found, []);
  const [a, b] = [ptx(...hello), ptx(line('World', 1))];
  const placed = (...fields) => page(own, field(ID.BPT), ...fields, field(ID.EPT));
  assert.equal((await compare(placed(a, nop('X'), b), placed(a, b, nop('X')))).found.length, 1, 'place');
  const once = page(text(...hello, note('ONCE'), ...marks()));
  assert.equal((await compare(once, page(text(...hello)))).found.length, 1, 'a PTOCA NOP that stands there once');
});

test('with initial text conditions in the descriptor nothing is known at the start of an object', async () => {
  const units = bytes(0, 0, uint(14400, 2), uint(14400, 2));
  const environment = group(ID.BAG, 'AEG1', mapCodedFont(), field(ID.PGD, bytes(units, uint(11906, 3), uint(16838, 3), uint(0, 3))),
    field(ID.PTD, bytes(units, uint(11906, 3), uint(16838, 3), uint(0, 2), STC(2))));
  const red = (...parts) => documentOf('TESTDOC', group(ID.BPG, 'P1', environment, own, text(...parts)));
  assert.equal((await compare(red(STC(0xff07), ...hello), red(...hello))).found.length, 1);
});

test('a resource that draws only the test print does not count, one that draws more is compared without it', async () => {
  const file = (rules, include, content = [], name = 'O1TEST') => bytes(
    ...(rules || content.length ? [resourceGroup(resource(name, 0xfc, group(ID.BMO, name, environmentGroup(11906, 16838, mapCodedFont()), text(...rules ?? [], ...content))))] : []),
    documentOf('TESTDOC', group(ID.BPG, 'P1', environmentGroup(11906, 16838, mapCodedFont(), ...(include ? [field('D3ABD8', bytes(uint(18, 2), triplet(0x02, 0x84, 0, ebcdic(name, 8)), triplet(0x24, 0x02, 1)))] : [])),
      text(...hello), ...(include ? [field('D3AFD8', bytes(ebcdic(name, 8), uint(0, 3), uint(0, 3), uint(0, 2)))] : []))));
  const differences = async (a, b) => {
    const ws = createWorkspace({});
    const ids = [];
    for (const d of [a, b]) ids.push((await ws.addFiles([createBufferSource(d, 'x.afp')], 'file'))[0].id);
    const resources = await ws.compareStructure(...ids, { resources: true });
    const pages = await ws.compareStructure(...ids, { from: { left: 0, right: 0 }, to: { left: 1, right: 1 } });
    return [resources, pages.page, pages].flatMap((r) => r.differences.map((d) => `${d.change} ${d.shortName}`));
  };
  const none = file(null, false);
  assert.deepEqual(await differences(file(marks(), true), none), [], 'overlay, its map and its include');
  assert.deepEqual(await differences(none, file(marks(), true)), [], 'sides swapped');
  const shared = [SCFL(1), line('Form', 2)];
  assert.deepEqual(await differences(file(marks(), true, shared), file(null, true, shared)), [], 'in an overlay with other text');
  assert.deepEqual(await differences(file(marks(), true, shared), file(null, true, [SCFL(1), line('Norm', 2)])), ['changed BMO'], 'its other text differs');
});

test('a graphics object that draws the test print and more is compared without it', async () => {
  const point = (x, y) => bytes(uint(x, 2), uint(y, 2));
  // Filled boxes: x, y from the top, width, height; the y axis of graphics points up.
  const box = (x, y, w, h) => bytes(0xc0, 10, 0x40, 0, point(x, 5000 - y), point(x + w, 5000 - y - h));
  const print = WORD.map(([x, y, length, upright]) => (upright ? box(5000 + x, 500 + y, 150, length) : box(5000 + x, 500 + y, length, 150)));
  const other = (y) => bytes(0xc1, 8, point(500, y), point(3000, y));
  const graphics = (...orders) => {
    const data = bytes(...orders);
    const units = bytes(0, 0, uint(14400, 2), uint(14400, 2));
    return page(text(...hello), group('D3A8BB', 'GRAPH001',
      group('D3A8C7', 'OEG00001', field('D3A66B', bytes(triplet(0x43, 1), triplet(0x4b, units.subarray(0, 2), units.subarray(2)), triplet(0x4c, 2, uint(10000, 3), uint(5000, 3)))),
        field('D3AC6B', bytes(1, 23, uint(0, 3), uint(0, 3), uint(0, 2), uint(0x2d00, 2), 0, uint(0, 3), uint(0, 3), uint(0, 2), uint(0x2d00, 2), 1)),
        field('D3A6BB', bytes(0xf7, 7, 0xb0, 0, 0, 0, 2, 0, 1, 0xf6, 18, 0, 0, 0, uint(14400, 2), uint(14400, 2), uint(0, 2), uint(0, 2), uint(10000, 2), uint(0, 2), uint(5000, 2)))),
      field('D3EEBB', bytes(0x70, 12, uint(0, 4), 0, 0, uint(data.length, 2), uint(0, 4), data))));
  };
  const r = await compare(graphics(other(1000), ...print, other(2000)), graphics(other(1000), other(2000)));
  assert.equal(r.drawn[0], WORD.length, 'recognized');
  assert.deepEqual(r.found, []);
  assert.equal((await compare(graphics(other(1000), ...print, other(2000)), graphics(other(1000), other(2100)))).found.length, 1, 'another line differs');
});

test('the test print of an overlay that the form definition puts on the page is recognized', async () => {
  const { buildBytes } = await import('../fixtures/synthetic/us1-formdef-modifications.fixture.js');
  // The fixture's overlay "B" gives way to the word.
  const fixture = buildBytes();
  const fields = listFields(fixture);
  const name = Buffer.from(ebcdic('O1PMCOVL', 8));
  const begin = fields.findIndex((f) => f.id === ID.BMO && Buffer.from(fixture.subarray(f.offset, f.offset + 40)).includes(name));
  const at = fields.findIndex((f, i) => i > begin && f.id === ID.PTX);
  const changed = bytes(fixture.subarray(0, fields[at].offset), ptx(...marks()), fixture.subarray(fields[at + 1].offset));
  const ws = createWorkspace({});
  const [f] = await ws.addFiles([createBufferSource(changed, 'm.afp')], 'file');
  const { items } = await ws.getRenderModel(f.id, 1);
  assert.equal(items.filter((i) => i.pmcOverlay && i.testPrint).length, WORD.length);
});
