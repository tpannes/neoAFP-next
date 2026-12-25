/**
 * AFP compare without the test print (FR-047): the word "TEST" drawn from rules never counts, on
 * the page and in its structure, also when its rules stand between the other text.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { testPrintMarks } from '../../src/lib/compare/test-print-structure.js';
import { bytes, field, ID, group, documentOf, environmentGroup, uint } from '../helpers/afp-builder.js';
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
