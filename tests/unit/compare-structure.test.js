/** Structure comparison of two files (specs/003-afp-compare, user story 4). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, ebcdic, field, group, ID, triplet, uint, documentOf, environmentGroup, pageGroup, resource, resourceGroup } from '../helpers/afp-builder.js';
import { compareFields } from '../../src/lib/compare/field-compare.js';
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
  let open = [];
  for (const [left, right] of [...pairs, [0, 0]]) {
    const to = { left, right };
    const step = await ws.compareStructure(l.id, r.id, { from, to, open });
    open = step.open;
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

const doc1 = documentOf('D', page('P1'));

test('resources directly in a resource group, and a NOP before the object (test report on beta.5, F-03)', async () => {
  const direct = (words) => group(ID.BMO, 'O1LOGO', environmentGroup(), text(ptx(line(500, words))));
  const form = group('D3A8CD', 'F1FORM', nop('form'));
  const found = await compare(bytes(resourceGroup(form, direct('Logo')), doc1), bytes(resourceGroup(direct('Lego')), doc1), [[1, 1]]);
  assert.deepEqual(brief(found), ['resource removed BFM F1FORM', 'resource changed BMO O1LOGO']);
  assert.deepEqual(found[1].parts, [{ name: 'PTX · TRN – Transparent Data', left: 'Logo', right: 'Lego' }]);

  const wrapped = (words, ...first) => bytes(resourceGroup(resource('O1LOGO', 0xdf, ...first, direct(words))), doc1);
  assert.deepEqual(brief(await compare(wrapped('Logo', nop('x')), wrapped('Lego', nop('x')), [[1, 1]])), ['resource changed BMO O1LOGO']);
  const added = await compare(wrapped('Logo'), wrapped('Logo', nop('x')), [[1, 1]]);
  assert.deepEqual(brief(added), ['resource changed BMO O1LOGO']);
  assert.deepEqual(added[0].parts, [{ name: 'NOP x', left: null, right: true }]);
  const between = await compare(bytes(resourceGroup(nop('a')), doc1), bytes(resourceGroup(nop('b')), doc1), [[1, 1]]);
  assert.deepEqual(brief(between), ['nop changed NOP a']);
});

test('a resource cut differently is encoding only; sizes include the End field (test report on beta.5, F-04)', async () => {
  const data = new Uint8Array(10).fill(5);
  const file = (...cuts) => bytes(resourceGroup(resource('OBJ1', 0x92, group(ID.BOC, 'OBJ1', ...cuts.map((c) => field(ID.OCD, c))))), doc1);
  const [cut, ...none] = await compare(file(data), file(data.subarray(0, 4), data.subarray(4)), [[1, 1]]);
  assert.equal(none.length, 0);
  assert.deepEqual([cut.kind, cut.parts], ['encoding', [{ key: 'fields', left: '1', right: '2', name: 'OCD' }]]);
  const [other] = await compare(file(data), file(data.slice().fill(6)), [[1, 1]]);
  const size = String(resource('OBJ1', 0x92, group(ID.BOC, 'OBJ1', field(ID.OCD, data))).length);
  assert.deepEqual([other.kind, other.parts], ['resource', [{ key: 'content', left: size, right: size }]]);
});

test('triplets that do not count are not shown as bytes (test report on beta.5, F-05)', () => {
  const iel = (at) => ({ decoded: true, rawBytes: Uint8Array.of(4, 0x2d, 0, at), parameters: [], triplets: [{ id: 0x2d, raw: Uint8Array.of(4, 0x2d, 0, at) }] });
  assert.deepEqual(compareFields(iel(1), iel(2), { skipTriplets: new Set([0x2d]) }), []);
  assert.equal(compareFields(iel(1), iel(2)).length, 1);
});

test('TLEs of the same name in different code pages are paired (test report on beta.5, F-06)', async () => {
  const utf8 = new TextEncoder();
  const other = (name, value) => field(ID.TLE, bytes(triplet(0x01, 0, 0, uint(1208, 2)), triplet(0x02, 0x0b, 0x00, utf8.encode(name)), triplet(0x36, 0, 0, utf8.encode(value))));
  const found = await compare(documentOf('D', tle('City', 'Bonn'), tle('Customer', 'Meier'), page('P1')), documentOf('D', other('Customer', 'Schulz'), page('P1')), [[1, 1]]);
  assert.deepEqual(brief(found), ['tle removed TLE City', 'tle changed TLE Customer']);
});

test('the same number of fields cut elsewhere shows their lengths (test report on beta.5, F-11)', async () => {
  const data = new Uint8Array(30).fill(7);
  const one = (...cuts) => documentOf('D', page('P', image(...cuts.map((n) => data.subarray(0, n)))));
  const [d] = await compare(one(10, 6, 6), one(10, 10, 2), [[1, 1]]);
  assert.deepEqual([d.kind, d.parts], ['encoding', [{ key: 'fieldLengths', left: '… + 6 + 6', right: '… + 10 + 2' }]]);
});

test('a file that ends early shows what is missing (GPT report on beta.5, 03)', async () => {
  const whole = invoice();
  for (const cut of [1, 17]) assert.deepEqual(brief(await compare(whole, whole.slice(0, -cut))), ['document removed EDT DOC'], `${cut} bytes`);
  assert.deepEqual(brief(await compare(whole.slice(0, -1), whole)), ['document added EDT DOC']);
  // Cut inside the text of the page: compared as far as it goes.
  const one = documentOf('D', page('P1', text(ptx(line(1000, 'First')), ptx(line(1400, 'Second')))));
  const inText = await compare(one, one.slice(0, -60), [[1, 1]]);
  assert.ok(inText.length && inText.some((d) => d.shortName === 'EPT') && inText.some((d) => d.shortName === 'EPG') && inText.some((d) => d.shortName === 'EDT'), brief(inText).join());
  // A removed object is still one difference.
  const two = bytes(documentOf('D1', page('P1')), documentOf('D2', page('P2')));
  assert.deepEqual(brief(await compare(two, documentOf('D1', page('P1')), [[1, 1]])), ['document removed BDT D2', 'page removed BPG P2']);
});

test('changed parameters of Unicode Complex Text show their bytes (GPT report on beta.5, 10)', async () => {
  const uct = (v, last = 66) => documentOf('D', page('P', text(ptx(bytes(43, 211, 16, 106, 1, 0, 0, 4, 0, 0, 32, 32, 0, 0, 0, 0, 0, v, 0, 65, 0, last)))));
  const [d] = await compare(uct(0), uct(1), [[1, 1]]);
  assert.deepEqual(d.parts, [{ name: 'UCT – Unicode Complex Text', key: 'bytes', at: 13, left: '00', right: '01' }]);
  const [both] = await compare(uct(0), uct(1, 67), [[1, 1]]);
  assert.deepEqual(both.parts.map((p) => [p.left, p.right]), [['AB', 'AC'], ['00', '01']]);
});

test('parts left out inside a resource are counted (GPT report on beta.5, 11)', async () => {
  const file = (n, v) => bytes(resourceGroup(resource('O1', 0xdf, group(ID.BMO, 'O1', environmentGroup(), ...n.map((k) => text(ptx(...Array.from({ length: k }, () => AMB(v)))))))), doc1);
  for (const [n, shown, more] of [[[199], 199, 0], [[200], 200, 0], [[201], 200, 1], [[150, 201], 200, 151]]) {
    const [d] = await compare(file(n, 1), file(n, 2), [[1, 1]]);
    assert.deepEqual([d.parts.length, d.moreParts], [shown, more], String(n));
  }
});

test('a page group that ends elsewhere is found in both directions, also nested and of the same name (reports on beta.7, GPT 01)', async () => {
  const [p1, p2, p3] = ['P1', 'P2', 'P3'].map((n) => page(n));
  const doc = (...x) => documentOf('D', ...x);
  const three = [[1, 1], [2, 2], [3, 3]];
  const early = doc(pageGroup('G', tle('K', 'A'), p1), p2, p3);
  const late = doc(pageGroup('G', tle('K', 'A'), p1, p2), p3);
  assert.deepEqual(brief(await compare(early, late, three)), ['document removed ENG G', 'document added ENG G']);
  assert.deepEqual(brief(await compare(late, early, three)), ['document added ENG G', 'document removed ENG G']);
  // Nested groups of the same name: only the inner one ends elsewhere.
  const nested = (...inner) => doc(pageGroup('G', pageGroup('G', ...inner), ...[p1, p2, p3].slice(inner.length)));
  assert.deepEqual(brief(await compare(nested(p1), nested(p1, p2), three)), ['document removed ENG G', 'document added ENG G']);
  // A group only one file has counts once, with other groups around it and beside it.
  const plain = doc(pageGroup('A', p1, p2, p3));
  assert.deepEqual(brief(await compare(plain, doc(pageGroup('A', pageGroup('B', p1, p2), p3)), three)), ['document added BNG B']);
  assert.deepEqual(brief(await compare(doc(pageGroup('A', p1), pageGroup('B', p2, p3)), doc(pageGroup('A', p1), p2, p3), three)), ['document removed BNG B']);
  // Another name is one difference; the End field repeats it.
  assert.deepEqual(brief(await compare(plain, doc(pageGroup('Z', p1, p2, p3)), three)), ['name changed BNG A']);
});

test('a missing End Document is found under another document name; segments of a closed Begin are no open object (Gemini F-06)', async () => {
  const cut = documentOf('DOC2', page('P1')).slice(0, -17);
  assert.deepEqual(brief(await compare(documentOf('DOC1', page('P1')), cut, [[1, 1]])), ['name changed BDT DOC1', 'document removed EDT DOC1']);
  const two = bytes(documentOf('DOC1', page('P1')), documentOf('DOC2', page('P2')));
  const one = bytes(field(ID.BDT, ebcdic('DOC1', 8), { segmented: true }), field(ID.BDT, ebcdic('DOC2', 8)), page('P1'), field(ID.EDT, ebcdic('DOC1', 8)));
  assert.deepEqual(brief(await compare(two, one, [[1, 1]])).slice(-2), ['document removed BDT DOC2', 'page removed BPG P2']);
});

/**
 * A resource group with one resource in an envelope whose Begin Resource can have two segments.
 * @param {boolean} split Whether it has.
 * @param {Uint8Array} object Object inside.
 * @param {Uint8Array[]} [before] Fields before the object.
 * @returns {Uint8Array} File.
 */
const enveloped = (split, object, before = []) => {
  const data = bytes(ebcdic('C1', 8), 0, 0, triplet(0x21, 0x92, new Uint8Array(7)));
  const begin = split ? [field(ID.BRS, data.slice(0, 10), { segmented: true }), field(ID.BRS, data.slice(10))] : [field(ID.BRS, data)];
  return bytes(resourceGroup(...begin, ...before, object, field(ID.ERS, ebcdic('C1', 8))), doc1);
};

test('a segmented Begin Resource is encoding only, and changes inside are found (GPT 04, Gemini F-01, F-02)', async () => {
  const container = (v) => group(ID.BOC, 'C1', field(ID.OCD, [v]));
  for (const before of [[], [nop('note')]]) {
    assert.deepEqual(brief(await compare(enveloped(false, container(1), before), enveloped(true, container(1), before), [[1, 1]])), ['encoding changed BOC C1']);
    assert.deepEqual(brief(await compare(enveloped(true, container(1), before), enveloped(true, container(2), before), [[1, 1]])), ['resource changed BOC C1']);
  }
  const both = await compare(enveloped(true, container(1)), enveloped(false, container(2)), [[1, 1]]);
  assert.deepEqual(brief(both), ['resource changed BOC C1'], 'changed content and another cut: content');
  const form = (x) => group(ID.BMO, 'C1', environmentGroup(), nop(x));
  const [d] = await compare(enveloped(true, form('one')), enveloped(true, form('two')), [[1, 1]]);
  assert.deepEqual([d.shortName, d.parts[0].left, d.parts[0].right], ['BMO', 'one', 'two']);
});

test('segmented Begin and End fields of a page differ in encoding only (GPT 05, Gemini F-03)', async () => {
  const whole = (name, end = [field(ID.EPG, ebcdic(name, 8))], begin = [field(ID.BPG, ebcdic(name, 8))]) => documentOf('D', bytes(...begin, environmentGroup(), ...end));
  for (let at = 1; at < 8; at++) {
    const cut = (id, name) => [field(id, ebcdic(name, 8).slice(0, at), { segmented: true }), field(id, ebcdic(name, 8).slice(at))];
    assert.deepEqual(brief(await compare(whole('P'), whole('P', undefined, cut(ID.BPG, 'P')), [[1, 1]])), ['encoding changed BPG P'], `begin after ${at}`);
    assert.deepEqual(brief(await compare(whole('P'), whole('P', cut(ID.EPG, 'P')), [[1, 1]])), ['encoding changed EPG P'], `end after ${at}`);
    assert.deepEqual(brief(await compare(whole('PAGE0001', undefined, cut(ID.BPG, 'PAGE0001')), whole('PAGE0002', undefined, cut(ID.BPG, 'PAGE0002')), [[1, 1]])), ['name changed BPG PAGE0001']);
  }
  const comment = triplet(0x65, [1, 2, 3, 4]);
  const end = (...x) => documentOf('D', page('P', bytes(field(ID.BPT, ebcdic('TX', 8)), ptx(line(1, 'A')), ...x)));
  const found = await compare(end(field(ID.EPT, ebcdic('TX', 8), { segmented: true }), field(ID.EPT, comment)), end(field(ID.EPT, bytes(ebcdic('TX', 8), comment))), [[1, 1]]);
  assert.deepEqual(brief(found), ['encoding changed EPT TX']);
  // A segmented End Resource Group is no field beside the resources.
  const res = resource('C1', 0x92, group(ID.BOC, 'C1', field(ID.OCD, [1])));
  const grouped = (...ends) => bytes(field(ID.BRG, ebcdic('RG', 8)), res, ...ends, doc1);
  assert.deepEqual(await compare(grouped(field(ID.ERG, ebcdic('RG', 8))), grouped(field(ID.ERG, ebcdic('RG', 8).slice(0, 4), { segmented: true }), field(ID.ERG, ebcdic('RG', 8).slice(4))), [[1, 1]]), []);
});

test('long triplets show the bytes that differ (Gemini F-08)', () => {
  const raw = (v) => Uint8Array.from({ length: 50 }, (_, i) => (i === 0 ? 50 : i === 1 ? 0xfe : i === 40 ? v : 0xaa));
  const with40 = (v) => ({ decoded: true, parameters: [], triplets: [{ id: 0xfe, name: null, decoded: null, rawOnly: true, raw: raw(v) }], rawBytes: raw(v) });
  assert.deepEqual(compareFields(with40(1), with40(2)), [{ key: 'bytes', at: 40, left: '01', right: '02', name: "X'FE'" }]);
});

test('the name of a resource group (second reports on beta.7, GPT 04)', async () => {
  const grouped = (name, logo) => bytes(group(ID.BRG, name, overlay('O1LOGO', line(500, logo))), doc1);
  assert.deepEqual(brief(await compare(grouped('ABC', 'Logo'), grouped('XYZ', 'Logo'), [[1, 1]])), ['name changed BRG ABC']);
  assert.deepEqual(brief(await compare(grouped('ABC', 'Logo'), grouped('XYZ', 'Lego'), [[1, 1]])), ['name changed BRG ABC', 'resource changed BMO O1LOGO']);
  // A group only one file has shows by its resources.
  assert.deepEqual(brief(await compare(doc1, grouped('ABC', 'Logo'), [[1, 1]])), ['resource added BMO O1LOGO']);
});

test('a NOP at another place in the text (second reports on beta.7, GPT 05)', async () => {
  const [a, b] = [line(1000, 'One'), line(1400, 'Two')];
  const file = (...fields) => documentOf('D', page('P', text(...fields)));
  const [d, ...more] = await compare(file(ptx(a), nop('X'), ptx(b)), file(ptx(a), ptx(b), nop('X')), [[1, 1]]);
  assert.equal(more.length, 0);
  assert.deepEqual([d.kind, d.parts], ['nop', [{ key: 'position', left: String(a.length), right: String(a.length + b.length) }]]);
  // Other cuts at the same place are encoding only; other text says nothing about the place.
  assert.deepEqual(brief(await compare(file(ptx(a), nop('X'), ptx(b)), file(ptx(a.slice(0, 5)), ptx(a.slice(5)), nop('X'), ptx(b)), [[1, 1]])), ['encoding changed PTX']);
  assert.deepEqual(brief(await compare(file(ptx(a), nop('X'), ptx(b)), file(ptx(line(1000, 'Three')), nop('X'), ptx(b)), [[1, 1]])), ['content changed PTX']);
});

test('fields of unknown types show their bytes (second reports on beta.7, GPT 06)', async () => {
  const file = (...data) => documentOf('D', page('P', ...data.map((x) => field('D3EEFF', x))));
  assert.deepEqual((await compare(file([1, 2]), file([1, 3]), [[1, 1]])).map((d) => d.parts), [[{ key: 'bytes', at: 1, left: '02', right: '03' }]]);
  assert.equal((await compare(file([1, 2]), file([1], [2]), [[1, 1]])).some((d) => d.kind === 'encoding'), false);
});

test('chaining at other places names the control sequences (second reports on beta.7, GPT 08)', async () => {
  const move = (type, n) => [4, type, 0, n];
  const file = (first) => documentOf('D', page('P', text(ptx([0x2b, 0xd3], move(first ? 0xc7 : 0xc6, 1), first ? [] : [0x2b, 0xd3], move(first ? 0xd2 : 0xd3, 2), first ? [0x2b, 0xd3] : [], move(0xc6, 3)))));
  const [d] = await compare(file(true), file(false), [[1, 1]]);
  assert.deepEqual([d.kind, d.parts], ['encoding', [{ key: 'chainedAt', left: '1 AMI', right: '2 AMB' }]]);
});

test('text of a TrueType font (UTF-16BE) is readable with "€", dashes and other scripts too', async () => {
  const utf16 = (words) => Uint8Array.from([...words].flatMap((c) => [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 0xff]));
  const file = (data) => documentOf('DOC', page('P1', text(ptx(SCFL(1), AMI(1000), AMB(1000), bytes([0x2b, 0xd3, data.length + 2, TRN('')[3]], data)))));
  const values = async (a, b) => (await compare(file(a), file(b), [[1, 1]])).flatMap((d) => d.parts ?? []).filter((p) => p.name.includes('TRN')).map((p) => [p.left, p.right]);
  for (const pair of [['€2,624.05', '€2,570.39'], ['– €1,044.00', '– €1,045.00'], ['Total 5', 'Total 6'], ['Łódź 1', 'Łódź 2'], ['Привет, мир', 'Привет, Мир']]) {
    assert.deepEqual(await values(...pair.map(utf16)), [pair]);
  }
  // EBCDIC stays EBCDIC, also with an even number of bytes.
  assert.deepEqual(await values(ebcdic('Logo 1'), ebcdic('Logo 2')), [['Logo 1', 'Logo 2']]);
});
