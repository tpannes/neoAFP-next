/**
 * The findings of the TLE test report on 2.0.4 (docs/feature-afp-editor-TLE-Pruefbericht-2.0.4.md,
 * 01–22) and of the code review on 2.0.3 (docs/neoAFP-Pruefbericht-2.0.3.md, F-…) as tests, built
 * from their counter-checks with the expected behaviour (tasks T178–T197).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes as b, field as f, uint as u, ebcdic as e, triplet as t, page, group, resource, ID } from '../helpers/afp-builder.js';
import { tle, ccsid as cp } from '../helpers/fixture-meta.js';
import { triplet } from '../../src/lib/edit/fields.js';
import { parseXml } from '../../src/lib/meta/xmp.js';
import { buildSheetModel } from '../../src/lib/formdef/sheets.js';
import { readDocument } from '../../src/lib/modca/document-model.js';
import { tagScope } from '../../src/lib/meta/afp-tagging.js';
import { findIncludedPage } from '../../src/lib/render/include-page.js';

const P = 'PAGE0001';
const Q = 'PAGE0002';
const D = 'DOC00001';
const bd = (n = D) => f(ID.BDT, b(e(n), 0, 0, cp(500)));
const doc = (...fields) => b(bd(), ...fields, f(ID.EDT, e(D)));
const fq = (type, n) => t(2, type, 0, e(n));
const attr = (...more) => tle(e('KEY'), e('OLD'), { extra: more });
const pg = (field) => doc(page(P, field));
const rg = (fn, ...parts) => b(u(b(...parts).length + 3, 2), fn, ...parts);
const link = (...target) => f('D3B490', b(1, 0, rg(2, fq(135, Q)), rg(3, ...target)));
const jp = (n, ...v) => pg(f(ID.TLE, b(fq(11, 'KEY'), cp(n), t(54, 0, 0, ...v))));
const cg = (n) => t(1, u(n, 2), u(500, 2));
const tag = (decl) => tle(e('KEY'), e('OLD'), { before: [decl] });
const val = (v) => t(54, 0, 0, e(v));
const many = (n) => b(...Array.from({ length: n }, () => cp(500)));
const split = (id, d) => b(f(id, d.slice(0, 32759), { segmented: true }), f(id, d.slice(32759)));

/**
 * Opens bytes in edit mode, with short helpers.
 * @param {Uint8Array} data File.
 * @returns {Promise<object>} Workspace, id and helpers.
 */
async function open(data) {
  const w = createWorkspace();
  const [{ id }] = await w.addFiles([createBufferSource(data, 'test.afp')], 'file');
  w.startEdit(id);
  return {
    w, id,
    row: async () => (await w.queryTleTable(id, { count: 10 })).rows[0],
    set: (value, n = 0) => w.setTleValues(id, [{ id: `t${n}`, value }]),
    add: (value, row = 0) => w.addTle(id, { rows: [row] }, 'NEW', value),
    info: () => w.prepareCopy(id),
    save: async () => Buffer.from(await (await w.buildCopy(id)).blob.arrayBuffer()),
  };
}

/**
 * Saves and checks that the copy contains bytes.
 * @param {object} x Opened file.
 * @param {string} hex Expected bytes.
 * @returns {Promise<void>} Resolves when checked.
 */
async function contains(x, hex) {
  assert.deepEqual((await x.info()).problems, []);
  assert.ok((await x.save()).includes(Buffer.from(hex, 'hex')), hex);
}

/**
 * The first row's values after saving and opening the copy again.
 * @param {object} x Opened file.
 * @returns {Promise<object>} Values.
 */
const again = async (x) => ({ ...(await (await open(await x.save())).row()).values });

/**
 * Deletes TLE n and tells whether saving warns about a link.
 * @param {Uint8Array} data File.
 * @param {number} n TLE number.
 * @returns {Promise<boolean>} Whether a link warning came.
 */
async function warns(data, n) {
  const x = await open(data);
  await x.set(null, n);
  return (await x.info()).unsatisfiedRefs.some((r) => r.kind === 'link');
}

test('01: IBM-942 and IBM-943 write what the IBM converters accept', async () => {
  await assert.rejects((await open(jp(942, 65))).set('①'), (err) => err.code === 'notEncodable');
  const ibm943 = await open(jp(943, 65));
  await ibm943.set('①');
  await contains(ibm943, '06010000' + '03af' + '063600008740');
  const roman = await open(jp(942, 65));
  await roman.set('ⅰ');
  await contains(roman, '0601000003ae06360000fa40');
});

test('02: a GCSGID 640 declaration allows only the invariant characters', async () => {
  for (const v of ['Ä', '$']) await assert.rejects((await open(pg(tag(cg(640))))).set(v), (err) => err.reason === 'characterSet');
  const ok = await open(pg(tag(cg(640))));
  await ok.set('AB-1');
  await contains(ok, '0601028001f407020b00d2c5e808360000c1c260f1');
});

test('03: declarations stay apart in the store and in new TLEs', async () => {
  const m = await open(pg(f(ID.TLE, b(cg(640), fq(11, 'KEY'), cp(500), val('OLD')))));
  await m.add('Ä');
  await contains(m, '0601028001f407020b00d5c5e60601000001f40536000063');
  for (const first of [true, false]) {
    const x = await open(doc(first ? page(P, tag(cp(500))) : [], page(Q, tag(cg(640)))));
    await x.add('X', first ? 1 : 0);
    assert.ok((await x.save()).includes(Buffer.from('0601028001f407020b00d5c5e6', 'hex')), `first ${first}`);
  }
});

test('04, 08, F-11: links in ASCII, text against binary names, a page outside the link\'s group', async () => {
  for (const n of [367, 819, 1208]) {
    const target = link(fq(135, P), cp(n), t(2, 12, 0, Buffer.from('ELEMENT')));
    assert.equal(await warns(doc(page(P, attr(fq(12, 'ELEMENT'))), page(Q), target), 0), true, `CCSID ${n}`);
  }
  const unknown = link(fq(135, P), cp(1025), t(2, 12, 0, Buffer.from('ELEMENT')));
  assert.equal(await warns(doc(page(P, attr(fq(12, 'ELEMENT'))), page(Q), unknown), 0), true, 'an unreadable name warns');
  const text = fq(12, '10:06022a03');
  const keep = tle(e('REF'), e('KEEP'), { extra: [text] });
  assert.equal(await warns(doc(page(P, attr(t(2, 12, 16, 6, 2, 42, 3)), keep), page(Q), link(fq(135, P), text)), 0), false);
  const lle = f('D3B490', b(1, 0, rg(2, fq(135, P)), rg(3, fq(135, Q), fq(12, 'EL'))));
  assert.equal(await warns(doc(group(ID.BNG, 'GROUP001', page(P, lle)), page(Q, attr(fq(12, 'EL')))), 0), true);
});

test('05, 12: the table shown after a code page switch has every edit', async () => {
  const s = await open(pg(attr()));
  await s.row();
  const pending = s.add('X');
  await Promise.resolve();
  s.w.setCodePageOverride('tle', 'ebcdic-500');
  await s.row();
  await pending;
  assert.equal((await s.row()).values.NEW, 'X');
  await assert.rejects(s.add('Y'), (err) => err.reason === 'nameExists');
  const redo = await open(pg(attr()));
  await redo.set('NEW');
  await redo.w.undo(redo.id);
  redo.w.setCodePageOverride('tle', 'ebcdic-500');
  await redo.row();
  await redo.w.redo(redo.id);
  assert.equal((await redo.row()).values.KEY, 'NEW');
});

test('06, 17: other valid forms of characters are no damage', async () => {
  for (const [n, v] of [[943, [250, 64]], [943, [238, 239]], [943, [135, 144]], [930, [14, 64, 64, 15, 14, 64, 64, 15]]]) {
    const x = await open(jp(n, ...v));
    await x.set('A');
    assert.deepEqual((await x.info()).problems, [], `${n} ${v}`);
  }
  for (const n of [1390, 1399]) {
    const x = await open(jp(n, 14, 236, 181, 15));
    assert.equal((await x.row()).values.KEY, 'か゚');
    await x.set('か゚A');
    await contains(x, '0eecb50fc1');
  }
});

test('07: broken object identifiers in a rewritten TLE are refused', async () => {
  const oid = (...v) => t(2, 12, 16, ...v);
  for (const v of [[6], [6, 2, 42], [6, 1, 128], [4, 2, 42, 3]]) {
    const x = await open(pg(attr(oid(...v))));
    await x.set('NEW');
    assert.deepEqual((await x.info()).problems.map((p) => p.reason), ['structure'], v.join());
  }
  const ok = await open(pg(attr(oid(6, 2, 42, 3))));
  await ok.set('NEW');
  assert.deepEqual((await ok.info()).problems, []);
});

test('09: the structure tree and search read a segmented TLE as one', async () => {
  const body = b(many(5458), fq(11, 'KEY'), t(54, 0, 0, e('OLD')));
  for (const n of [3, 7]) {
    const tail = body.slice(-n);
    const x = await open(pg(b(f(ID.TLE, body.slice(0, -n), { segmented: true }), f(ID.TLE, tail))));
    assert.equal((await x.row()).values.KEY, 'OLD');
    assert.equal((await x.w.findFields(x.id, 'OLD')).length, 1, `split ${n}`);
  }
});

test('10, F-02, F-03, 13: TLEs with an odd shape or code pages; written text reads back', async () => {
  for (const tail of [b(113), t(54, 0, 0, e('TWO'))]) {
    const x = await open(pg(f(ID.TLE, b(fq(11, 'KEY'), t(54, 0, 0, e('OLD')), tail))));
    await assert.rejects(x.set('NEW'), (err) => err.reason === 'damagedTle');
  }
  const reverse = await open(group(ID.BDT, D, page(P, f(ID.TLE, b(val('X'), cp(500), fq(11, 'KEY'))))));
  await reverse.add('ÄÖÜ');
  assert.equal((await open(await reverse.save()).then((y) => y.w.queryTleTable(y.id, { count: 10 }))).rows[0].values.NEW, 'ÄÖÜ');
  const noValue = await open(pg(f(ID.TLE, b(cp(273), fq(11, 'KEY')))));
  await noValue.set('ÄÖÜ');
  assert.equal((await again(noValue)).KEY, 'ÄÖÜ');
});

test('11: triplet() builds 3 to 254 bytes only', () => {
  assert.throws(() => triplet(0x36, new Uint8Array(0)), RangeError);
  assert.throws(() => triplet(0x36, new Uint8Array(253)));
  assert.equal(triplet(0x36, new Uint8Array(252)).length, 254);
});

test('14: no field is added behind a trailing X\'1A\'', async () => {
  const cut = await open(b(doc(page(P, attr())).slice(0, -34), 26));
  await cut.add('X');
  assert.ok((await cut.info()).problems.some((p) => p.reason === 'truncatedFile'));
});

test('15: an index in a resource group belongs to the document of that group', async () => {
  const p1 = page(P, attr());
  const p2 = page(Q);
  const res = (...v) => group(ID.BRG, 'RESGROUP', resource('RESOURCE', 0xa8, ...v));
  const resourceDoc = (...v) => b(bd('RESOURCE'), ...v, f(ID.EDT, e('RESOURCE')));
  const offset = bd().length + p1.length;
  const index = b(f(ID.BDI, b(e('INDEX', 8), cp(500), fq(131, D))), f('D3B2A7', b(fq(202, 'IEL1'), fq(135, Q), t(45, u(offset, 4)))), f(ID.EDI, e('INDEX', 8)));
  const ri = await open(b(res(index, resourceDoc(p1, p2)), doc(page(P, tle(e('OTHER'), e('X'))), p2)));
  const row = (await ri.w.queryTleTable(ri.id, { count: 10 })).rows.find((r) => r.values.KEY !== undefined);
  const [cell] = await ri.w.getTleCell(ri.id, row.row, 'KEY');
  await ri.w.setTleValues(ri.id, [{ id: cell.id, value: 'LONGER' }]);
  assert.equal((await ri.info()).indexUpdates.length, 1);
  const copy = await ri.save();
  const iel = copy.indexOf(Buffer.from('d3b2a7', 'hex'));
  const stored = copy.readUInt32BE(copy.indexOf(Buffer.from('062d', 'hex'), iel) + 2);
  assert.equal(stored, offset + 3);
});

test('16: a segmented Include Page is one index object', async () => {
  const resDoc = group(ID.BRG, 'RESGROUP', resource('RESOURCE', 0xa8, b(bd('RESOURCE'), page('INCLUDE1'), f(ID.EDT, e('RESOURCE')))));
  const p1 = page(P, attr());
  const ipg = split('D3AFAF', b(e('INCLUDE1'), new Uint8Array(8), 128, many(5456), fq(131, 'RESOURCE')));
  const offset = bd().length + p1.length;
  const index = b(f(ID.BDI, b(e('INDEX', 8), cp(500), fq(131, D))),
    f('D3B2A7', b(fq(202, 'IEL1'), fq(135, 'INCLUDE1'), t(45, u(offset, 4)), t(87, u(ipg.length, 4)), t(89, u(2, 4)))), f(ID.EDI, e('INDEX', 8)));
  const x = await open(b(resDoc, index, doc(p1, ipg)));
  await x.set('LONGER');
  const info = await x.info();
  assert.deepEqual([info.problems, info.indexUpdates.length], [[], 1]);
});

test('18–22: viewer and library outside the editor', async () => {
  const first = { duplex: 'normal', mediumOverlays: [], nUp: 2, pagePositions: ['front', 'back'].map((side) => ({ side, partition: 1, x: 0, y: 0, rotation: 0 })) };
  const model = buildSheetModel(2, [], new Set(), { first });
  assert.equal(model.sheet(1).back.placements.length, 1);
  assert.equal(model.layout().hasBack[0], 1, '18');
  const embedded = group(ID.BRG, 'RESGROUP', resource('RESOURCE', 0xa8, b(bd('RESOURCE'), page('INCLUDE1'), f(ID.EDT, e('RESOURCE')))));
  const r = await open(b(embedded, doc(f('D3ABCC', e('MAP00001')), page(Q))));
  const modelDoc = await readDocument(r.w.getFileRecord(r.id));
  assert.equal(modelDoc.name, D, '19');
  assert.equal(modelDoc.mediumMapInvocations[0].beforePage, 1, '19');
  const splitPage = b(split(ID.BPG, b(e(P), many(5459))), page(P).slice(17));
  const q = await open(doc(group('D3A892', 'META0001'), splitPage, page(Q)));
  const file = q.w.getFileRecord(q.id);
  assert.equal(tagScope(file, 1, 2).from, file.index.pages[1], '20');
  assert.doesNotThrow(() => parseXml(`<root${' '.repeat(200)}a="1"/>`), '21');
  const repl = b(f(ID.BPG, b(e(P), fq(1, 'FULLNAME'))), page(P).slice(17, -17), f(ID.EPG));
  const rf = await open(b(group(ID.BRG, 'RESGROUP', resource('RESOURCE', 0xa8, b(bd('RESOURCE'), repl, f(ID.EDT, e('RESOURCE'))))), doc(page(Q))));
  const row = await findIncludedPage(rf.w.getFileRecord(rf.id), { name: 'FULLNAME', document: 'RESOURCE', offset: null });
  assert.notEqual(row, null, '22');
});

test('F-13: a new TLE into a place with an unknown code page is refused at once', async () => {
  const head = f(ID.BDT, b(e(D), 0, 0));
  const index = b(f(ID.BDI, b(e('INDEX', 8), fq(131, D))), f('D3B2A7', b(fq(202, 'IEL1'), fq(135, P), t(45, u(head.length, 4)))), tle(e('KEY'), e('OLD')), f(ID.EDI, e('INDEX', 8)));
  const pageUnknown = b(f(ID.BPG, b(e(P, 8), cp(1025))), page(P).slice(17, -17), f(ID.EPG, e(P, 8)));
  const x = await open(b(index, head, pageUnknown, f(ID.EDT, e(D))));
  await assert.rejects(x.add('X'), (err) => err.reason === 'unknownCodePage');
});

test('F-15: the worker keeps a "__proto__" key as a value', () => {
  const source = readFileSync(new URL('../../src/viewer/worker/parser-worker.js', import.meta.url), 'utf8');
  const fn = source.slice(source.indexOf('function prepareTransfer'), source.indexOf('\n}\n', source.indexOf('function prepareTransfer')) + 2);
  const prepareTransfer = new Function(`${fn}; return prepareTransfer;`)();
  const values = Object.create(null);
  values.__proto__ = 'DATA';
  const out = prepareTransfer({ values }, []);
  assert.equal(Object.getOwnPropertyDescriptor(out.values, '__proto__')?.value, 'DATA');
});
