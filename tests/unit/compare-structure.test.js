/** Structure comparison of two files (specs/003-afp-compare, user story 4). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, ebcdic, field, group, ID, triplet, uint, documentOf, environmentGroup, pageGroup, resource, resourceGroup } from '../helpers/afp-builder.js';
import { AMI, AMB, SCFL, TRN, mapCodedFont } from '../helpers/fixture-text.js';

const tle = (name, value) => field(ID.TLE, bytes(triplet(0x02, 0x0b, 0x00, ebcdic(name)), triplet(0x36, 0, 0, ebcdic(value))));
const nop = (text) => field(ID.NOP, ebcdic(text));
const ptx = (...controls) => field(ID.PTX, bytes(...controls));
const text = (...fields) => group(ID.BPT, 'TEXT', ...fields);
const line = (y, words) => bytes(SCFL(1), AMI(1000), AMB(y), TRN(words));
const page = (name, ...content) => group(ID.BPG, name, environmentGroup(11906, 16838, mapCodedFont()), ...content);
const overlay = (name, ...content) => resource(name, 0xdf, group(ID.BMO, name, environmentGroup(), text(ptx(...content))));
const image = (...cuts) => group(ID.BIM, 'IMG', field('D3A6FB', uint(1, 4)), ...cuts.map((c) => field('D3EEFB', c)));
const invoice = (o = {}) => bytes(
  resourceGroup(overlay('O1LOGO', line(500, o.logo ?? 'Logo')), overlay('O1FOOT', line(900, 'Foot'))),
  documentOf('DOC',
    pageGroup('G1', tle('Customer', o.customer ?? '4711'), tle('City', 'Bonn'), nop(o.nop ?? 'made by test'),
      page('P1', text(ptx(line(1000, 'First'), line(o.y ?? 1400, 'Total')))),
      page('P2', text(ptx(line(1000, 'Second')))))));

/**
 * Compares two files step by step.
 * @param {Uint8Array} a Left file.
 * @param {Uint8Array} b Right file.
 * @param {[number, number][]} [pairs] Page pairs with two pages.
 * @returns {Promise<object[]>} All differences.
 */
async function compare(a, b, pairs = [[1, 1], [2, 2]]) {
  const ws = createWorkspace({});
  const [l, r] = await ws.addFiles([createBufferSource(a, 'a.afp'), createBufferSource(b, 'b.afp')], 'file');
  const out = [...(await ws.compareStructure(l.id, r.id, { resources: true })).differences];
  let from = { left: 0, right: 0 };
  for (const [left, right] of [...pairs, [0, 0]]) {
    const to = { left, right };
    const step = await ws.compareStructure(l.id, r.id, { from, to });
    out.push(...step.differences, ...(step.page?.differences ?? []));
    from = to;
  }
  return out;
}
const brief = (list) => list.map((d) => `${d.kind} ${d.change} ${d.shortName}${d.label ? ` ${d.label}` : ''}`);

test('equal files have no differences', async () => {
  assert.deepEqual(await compare(invoice(), invoice()), []);
});

test('one TLE value, one NOP, one text position and one resource: exactly those (independent test)', async () => {
  const found = await compare(invoice(), invoice({ customer: '4712', y: 1420, logo: 'Lego', nop: 'made by hand' }));
  assert.deepEqual(brief(found), ['resource changed BMO O1LOGO', 'tle changed TLE Customer', 'nop changed NOP made by test', 'content changed PTX']);
  assert.deepEqual(found.map((d) => d.fieldKind), ['overlay', 'tle', 'nop', 'data']);
  const [res, t, n, p] = found;
  assert.deepEqual(res.parts, [{ name: 'PTX · TRN – Transparent Data', left: 'Logo', right: 'Lego' }]);
  assert.equal(t.parts.length, 1);
  assert.match(t.parts[0].name, /X'36'.*AttVal/);
  assert.deepEqual([t.parts[0].left, t.parts[0].right], ['4711', '4712']);
  assert.deepEqual(n.parts, [{ key: 'text', left: 'made by test', right: 'made by hand' }]);
  assert.deepEqual(p.parts, [{ name: 'AMB – Absolute Move Baseline', left: '1400', right: '1420' }]);
});

test('differently cut or chained text is encoding only (FR-043); cut image data too', async () => {
  const all = line(1000, 'Same words');
  const one = (...content) => documentOf('D', page('P', ...content));
  const cut = await compare(one(text(ptx(all))), one(text(ptx(all.subarray(0, 9)), ptx(all.subarray(9)))), [[1, 1]]);
  assert.deepEqual(brief(cut), ['encoding changed PTX']);
  const chained = bytes(0x2b, 0xd3, 3, 0xf1, 1, 4, 0xc7, uint(1000, 2), 4, 0xd3, uint(1000, 2), 12, 0xda, ebcdic('Same words'));
  assert.deepEqual(brief(await compare(one(text(ptx(all))), one(text(ptx(chained))), [[1, 1]])), ['encoding changed PTX']);
  const data = new Uint8Array(40).fill(7);
  assert.deepEqual(brief(await compare(one(image(data)), one(image(data.subarray(0, 10), data.subarray(10))), [[1, 1]])), ['encoding changed IPD']);
  const other = await compare(one(image(data)), one(image(data.slice().fill(9, 5, 6))), [[1, 1]]);
  assert.deepEqual(brief(other), ['content changed IPD']);
  assert.deepEqual(other[0].parts, [{ key: 'content', left: '40', right: '40' }]);
});

test('an inserted field, object or page is one difference and moves nothing else (FR-041)', async () => {
  const doc = (...pages) => documentOf('D', ...pages);
  const a = doc(page('P1', text(ptx(line(1, 'A')))), page('P3', text(ptx(line(1, 'C')))));
  const b = doc(page('P1', image([1, 2, 3]), text(ptx(line(1, 'A')))), page('P2', nop('x'), nop('y')), page('P3', nop('new'), text(ptx(line(1, 'C')))));
  const found = await compare(a, b, [[1, 1], [2, 3]]);
  assert.deepEqual(brief(found), ['content added BIM IMG', 'page added BPG P2', 'nop added NOP new']);
  assert.equal(found[0].fields, 4);
  assert.equal(found[0].left, null);
  assert.deepEqual(brief(await compare(b, a, [[1, 1], [3, 2]])), ['content removed BIM IMG', 'page removed BPG P2', 'nop removed NOP new']);
});

test('TLEs are paired by their name; a removed page group is one entry with its content', async () => {
  const doc = (...tles) => documentOf('D', ...tles, page('P1'));
  const found = await compare(doc(tle('A', '1'), tle('B', '2'), tle('C', '3')), doc(tle('B', '9'), tle('C', '3')), [[1, 1]]);
  assert.deepEqual(brief(found), ['tle removed TLE A', 'tle changed TLE B']);
  const groups = await compare(documentOf('D', pageGroup('G1', tle('A', '1'), page('P1')), pageGroup('G2', page('P2'))), documentOf('D', pageGroup('G2', page('P2'))), [[2, 1]]);
  assert.deepEqual(brief(groups), ['document removed BNG G1', 'tle removed TLE A', 'page removed BPG P1']);
});

test('a page with another name only is of the kind "name"; its End field is not listed again', async () => {
  const found = await compare(documentOf('D', page('P1', nop('a'))), documentOf('D', page('P7', nop('a'))), [[1, 1]]);
  assert.deepEqual(brief(found), ['name changed BPG P1']);
  assert.deepEqual([found[0].parts[0].left, found[0].parts[0].right], ['P1', 'P7']);
});

test('resources: only in one file, same name twice, other data equal or different only (FR-044)', async () => {
  const container = (name, fill) => resource(name, 0x92, group(ID.BOC, name, field(ID.OCD, new Uint8Array(50).fill(fill))));
  const file = (...r) => bytes(resourceGroup(...r), documentOf('D', page('P1')));
  const found = await compare(file(container('C1', 1), container('C2', 2), container('C3', 3)), file(container('C3', 3), container('C2', 9), container('C4', 4)), [[1, 1]]);
  assert.deepEqual(brief(found).sort(), ['resource added BOC C4', 'resource changed BOC C2', 'resource removed BOC C1']);
  assert.deepEqual(found.find((d) => d.change === 'changed').parts.map((p) => p.key), ['content']);
});

test('fields without a decoder show the differing bytes; many differences are counted', async () => {
  const odd = (...b) => documentOf('D', page('P1', field('D3FFFF', b)));
  const [d] = await compare(odd(1, 2, 3, 4), odd(1, 9, 3, 4), [[1, 1]]);
  assert.deepEqual(d.parts, [{ key: 'bytes', at: 1, left: '02', right: '09' }]);
  const many = (c) => documentOf('D', page('P1', ...Array.from({ length: 1200 }, (_, i) => nop(`${c} ${i}`))));
  const ws = createWorkspace({});
  const [l, r] = await ws.addFiles([createBufferSource(many('a'), 'a'), createBufferSource(many('b'), 'b')], 'file');
  const { page: p } = await ws.compareStructure(l.id, r.id, { from: { left: 0, right: 0 }, to: { left: 1, right: 1 } });
  assert.deepEqual([p.differences.length, p.more], [1000, 200]);
});

test('rows lead to the field in each file; files with pending changes are refused', async () => {
  const ws = createWorkspace({});
  const [l, r] = await ws.addFiles([createBufferSource(invoice(), 'a.afp'), createBufferSource(invoice({ customer: '1' }), 'b.afp')], 'file');
  const what = { from: { left: 0, right: 0 }, to: { left: 1, right: 1 } };
  const { differences: [d] } = await ws.compareStructure(l.id, r.id, what);
  for (const [id, row] of [[l.id, d.left], [r.id, d.right]]) assert.equal((await ws.getField(id, row)).shortName, 'TLE');
  ws.startEdit(l.id);
  await ws.removePages(l.id, [2], 'x');
  await assert.rejects(ws.compareStructure(l.id, r.id, what), (e) => e.code === 'pendingChanges');
});

/**
 * Edits a file and compares the saved copy with the original.
 * @param {Uint8Array} original File.
 * @param {(ws: object, id: string) => Promise<any>} edit Makes the changes.
 * @param {[number, number][]} [pairs] Page pairs.
 * @returns {Promise<object[]>} All differences.
 */
async function edited(original, edit, pairs) {
  const ws = createWorkspace({});
  const [f] = await ws.addFiles([createBufferSource(original, 'a.afp')], 'file');
  ws.startEdit(f.id);
  await edit(ws, f.id);
  const { blob } = await ws.buildCopy(f.id);
  return compare(original, new Uint8Array(await blob.arrayBuffer()), pairs);
}

test('an edited copy differs from the original in exactly the edits: one TLE, one text', async () => {
  const values = (found) => found.map((d) => d.parts.map((p) => [p.left, p.right]));
  const one = await edited(invoice(), async (ws, id) => {
    const { rows } = await ws.queryTleTable(id, { count: 1 });
    await ws.setTleColumn(id, { rows: [rows[0].row] }, 'City', 'Köln');
  });
  assert.deepEqual(brief(one), ['tle changed TLE City']);
  assert.deepEqual(values(one), [[['Bonn', 'Köln']]]);

  const letter = new Uint8Array(await readFile(new URL('../fixtures/synthetic/us1-text.afp', import.meta.url)));
  const two = await edited(letter, async (ws, id) => {
    const run = (await ws.getRenderModel(id, 1)).items.find((x) => x.type === 'glyphRun' && x.text === 'BAC');
    await ws.setText(id, 1, await ws.getTextPiece(id, run, 0), 'CCA');
  }, [[1, 1]]);
  assert.deepEqual(brief(two), ['content changed PTX']);
  assert.deepEqual(values(two), [[['BAC', 'CCA']]]);
});
