/**
 * The findings of the TLE test report on 2.0.5 (docs/feature-afp-editor-TLE-Pruefbericht-2.0.5.md,
 * 01–13) and of the code review on 2.0.5 (docs/neoAFP-Pruefbericht-2.0.5.md, F-…) as tests, built
 * from their counter-checks with the expected behaviour.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes as b, field as f, uint as u, ebcdic as e, triplet as t, group, page, ID, resource, utf16be, environmentGroup, objectContainer, listFields } from '../helpers/afp-builder.js';
import { tle, ccsid as cp, metadataObject } from '../helpers/fixture-meta.js';
import { findIncludedPage, decodeIncludePage } from '../../src/lib/render/include-page.js';
import { readDocument } from '../../src/lib/modca/document-model.js';
import { beginDisplayName } from '../../src/lib/modca/index-target.js';
import { decodeOid, parseTriplets } from '../../src/lib/modca/registry/triplets.js';
import { scanFields } from '../../src/lib/modca/reader.js';
import { iddBilevelColor } from '../../src/lib/ioca/ioca.js';
import { fieldData } from '../../src/lib/modca/access.js';
import { outsideCharacterSet } from '../../src/lib/meta/owner.js';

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
const cg = (g, c = 500) => t(1, u(g, 2), u(c, 2));
const tag = (decl) => tle(e('KEY'), e('OLD'), { before: [decl] });
const buf = (s) => Buffer.from(s);
const many = (n) => b(...Array.from({ length: n }, () => cp(500)));
const split = (id, d) => b(f(id, d.slice(0, 32759), { segmented: true }), f(id, d.slice(32759)));
const pageWith = (decl, ...content) => b(f(ID.BPG, b(e(P), decl)), page(P, ...content).slice(17));
/** An index before the document; its IEL points at the document's first object by offset. */
const index = (bdiTriplets, ...a) => b(f(ID.BDI, b(e('INDEX', 8), ...bdiTriplets)), f('D3B2A7', b(fq(202, 'IEL1'), t(45, u(bd().length, 4)))), ...a, f(ID.EDI, e('INDEX', 8)));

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
    file: () => w.getFileRecord(id),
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

/** Whether saving warns about a character set neoAFP cannot check. */
const unchecked = async (x) => (await x.info()).unsatisfiedRefs.some((r) => r.kind === 'characterSetUnchecked');

test('01: a page reference in a code page neoAFP cannot read names no page', async () => {
  for (const n of [850, 819]) {
    const ref = t(2, 135, 0, buf('KKKKKKKK'));
    const x = await open(b(index([cp(500), fq(131, D)], attr(cp(n), ref)), doc(page('KKKKKKKK'), page('........'))));
    const row = await x.row();
    if (n === 850) {
      assert.equal(row.firstPage, null, 'unresolved');
      await assert.rejects(x.add('X'), (err) => err.reason === 'unresolvedOwner');
    } else {
      assert.equal(row.firstPage, 1);
      await x.add('X');
      const data = await x.save();
      const at = data.indexOf(Buffer.from(fq(11, 'NEW')));
      assert.ok(at > data.indexOf(Buffer.from(f(ID.BPG, e('KKKKKKKK')))) && at < data.indexOf(Buffer.from(f(ID.BPG, e('........')))));
    }
  }
});

test('02: IBM-932 writes only what code pages 897 and 301 have', async () => {
  const ops = [(x) => x.set('①'), (x) => x.add('①'), (x) => x.w.setTleColumn(x.id, { rows: [0] }, 'KEY', '①'),
    (x) => x.w.applyTleReplace(x.id, { which: { view: {} }, search: 'A', replacement: '①' })];
  for (const op of ops) await assert.rejects(op(await open(jp(932, 65))), (err) => err.code === 'notEncodable');
  const kanji = await open(jp(932, 65));
  await kanji.set('漢');
  await contains(kanji, '0601000003a4063600008abf');
});

test('03, F-01, F-07: the character set in force at the text, inherited ones too', async () => {
  for (const op of [(x) => x.set('Ä'), (x) => x.add('Ä')]) {
    const x = await open(doc(pageWith(cg(101), attr())));
    await op(x);
    assert.equal(await unchecked(x), true, 'inherited GCSGID 101');
  }
  const local = await open(pg(tag(cg(101))));
  await local.set('Ä');
  assert.equal(await unchecked(local), true);
  const after = await open(pg(attr(cg(101))));
  await after.set('NEW');
  assert.equal(await unchecked(after), false, 'a declaration after the text does not apply to it');
  // GCSGID 695 is known: 697 with the euro sign in place of the currency sign.
  const euro = await open(pg(tag(cg(695, 1140))));
  await euro.set('Grüße für 100 €');
  assert.deepEqual([(await euro.info()).problems, await unchecked(euro)], [[], false]);
  assert.deepEqual(['€', 'ÿ', '\u00a0', '¤', 'Š'].map((c) => outsideCharacterSet({ gcsgid: 695 }, `A${c}`)), [null, null, null, '¤', 'Š']);
  for (const decl of [cg(697, 1140), cg(697, 1141)]) await assert.rejects((await open(pg(tag(decl)))).set('100 €'), (err) => err.reason === 'characterSet');
  const latin = await open(pg(tag(cg(697, 1141))));
  await latin.set('Grüße');
  assert.deepEqual([(await latin.info()).problems, await unchecked(latin)], [[], false]);
  await assert.rejects((await open(doc(pageWith(cg(697, 1140), attr())))).add('€'), (err) => err.reason === 'characterSet');
});

test('04, F-09: a deleted TLE with a process name neoAFP cannot read warns about the link', async () => {
  for (const n of [850, 1025]) {
    const name = [cp(n), t(2, 12, 0, buf('ELEMENT'))];
    assert.equal(await warns(doc(page(P, attr(...name)), page(Q), link(fq(135, P), fq(12, 'ELEMENT'))), 0), true, `TLE in ${n}`);
    assert.equal(await warns(doc(page(P, attr(fq(12, 'ELEMENT'))), page(Q), link(fq(135, P), ...name)), 0), true, `link in ${n}`);
  }
});

test('05, F-06: object identifiers in the fewest bytes', async () => {
  for (const v of [[6, 2, 128, 42], [6, 3, 42, 128, 3], [6, 3, 43, 128, 1]]) {
    const x = await open(pg(attr(t(2, 12, 16, ...v))));
    await x.set('NEW');
    assert.deepEqual((await x.info()).problems.map((p) => p.reason), ['structure'], v.join());
  }
  for (const v of [[6, 2, 42, 3], [6, 3, 42, 129, 0]]) {
    const x = await open(pg(attr(t(2, 12, 16, ...v))));
    await x.set('NEW');
    assert.deepEqual((await x.info()).problems, [], v.join());
  }
});

test('06: names the file has are valid in their code page', async () => {
  for (const data of [pg(f(ID.TLE, b(cp(367), t(2, 11, 0, 255), t(54, 0, 0, 65)))), pg(attr(cp(367), t(2, 12, 0, 255)))]) {
    const x = await open(data);
    await x.set('NEW');
    assert.deepEqual((await x.info()).problems.map((p) => p.reason), ['encoding']);
  }
  const alternative = await open(pg(f(ID.TLE, b(cp(943), t(2, 11, 0, 0xee, 0xef), t(54, 0, 0, 65)))));
  await alternative.set('B');
  assert.deepEqual((await alternative.info()).problems, [], 'another valid form of a character');
});

test('07: a too short value triplet is not repaired silently', async () => {
  for (const v of [[2, 54], [3, 54, 0]]) await assert.rejects((await open(pg(f(ID.TLE, b(fq(11, 'KEY'), ...v))))).set('NEW'), (err) => err.reason === 'damagedTle');
  const empty = await open(pg(f(ID.TLE, b(fq(11, 'KEY'), t(54, 0, 0)))));
  await empty.set('NEW');
  await contains(empty, '07360000d5c5e6');
});

test('08, F-04: lone surrogates and unbalanced shift codes are damage', async () => {
  for (const [n, v] of [[1200, [216, 0]], [1200, [220, 0]], [13488, [216, 0]], [13488, [216, 61, 222, 0]], [1202, [0, 216]], [930, [14, 66, 193]], [930, [193, 15, 194]], [930, [14, 14, 66, 193, 15]]]) {
    await assert.rejects((await open(jp(n, ...v))).set('A'), (err) => err.reason === 'damagedValue', `${n} ${v}`);
  }
  for (const [n, v] of [[1200, [216, 61, 222, 0]], [930, [14, 64, 64, 15, 14, 64, 64, 15]], [1208, [239, 191, 189]]]) {
    const x = await open(jp(n, ...v));
    await x.set('A');
    assert.deepEqual((await x.info()).problems, [], `${n} ${v}`);
  }
});

const res = (...pages) => group(ID.BRG, 'RESGROUP', resource('RESOURCE', 0xa8, b(bd('RESOURCE'), ...pages, f(ID.EDT, e('RESOURCE')))));
const repl = (token, name) => b(f(ID.BPG, b(e(token), fq(1, name))), page(P).slice(17, -17), f(ID.EPG));

test('09: an Include Page finds a page by the name it goes by', async () => {
  for (const order of [[repl(P, 'DIFFERENT'), repl(Q, P)], [repl(Q, P), repl(P, 'DIFFERENT')]]) {
    const x = await open(b(res(...order), doc(page(Q))));
    const row = await findIncludedPage(x.file(), { name: P, document: 'RESOURCE', offset: null });
    assert.equal(await beginDisplayName(x.file(), row), P);
  }
});

test('10: an Include Page reads its names in the code page in force at them', async () => {
  for (const n of [500, 367, 1208, 1200, 1025]) {
    const enc = n === 500 || n === 1025 ? e : n === 1200 ? utf16be : buf;
    const ipg = f('D3AFAF', b(e(P), new Uint8Array(8), 128, cp(500), cp(n), t(2, 131, 0, enc('RESOURCE'))));
    const x = await open(b(res(page(P)), doc(page(Q, ipg))));
    const { index } = x.file();
    const ipgRow = [...Array(index.count).keys()].find((r) => index.id[r] === 0xd3afaf);
    const found = await findIncludedPage(x.file(), decodeIncludePage(await fieldData(x.file(), ipgRow)), ipgRow);
    if (n === 1025) assert.equal(found, null, 'a name neoAFP cannot read finds nothing');
    else assert.equal(await beginDisplayName(x.file(), found), P, `CCSID ${n}`);
  }
});

test('11–13: document model with segmented fields, several documents, resources', async () => {
  const G = 'GROUP001';
  const grouped = await open(doc(split(ID.BNG, b(e(G), many(5459))), split(ID.TLE, b(many(5458), fq(11, 'KEY'), t(54, 0, 0, e('OLD')))), page(P), f(ID.ENG, e(G))));
  const [g] = (await readDocument(grouped.file())).pageGroups;
  assert.deepEqual([g.name, g.children.length, g.tles.length], [G, 0, 1]);
  const multi = await open(b(doc(group(ID.BNG, G, page(P, attr()))), bd('DOC00002'), group(ID.BNG, 'GROUP002', page(Q)), f(ID.EDT, e('DOC00002'))));
  assert.deepEqual((await readDocument(multi.file())).pageGroups.map((x) => x.name), [G, 'GROUP002']);
  const meta = await open(b(res(f('D3ABCC', e('MAP00001')), page(P)), f(ID.BDT, b(e('TOKEN001'), 0, 0, cp(500), fq(1, 'FULLDOC'))), page(Q), f(ID.EDT)));
  const main = await readDocument(meta.file());
  assert.deepEqual([main.name, main.mediumMapInvocations], ['FULLDOC', []]);
});

test('F-02: a new page TLE goes after the Metadata Objects; an open environment group is refused', async () => {
  const moTriplet = t(0x10, 0, 1, 0, 0, 0, 0, 6, 7, 0x2b, 0x12, 0, 4, 1, 1, 0x43, 0, 0, 0, 0, 0, 0, 0);
  const mo = objectContainer('META0001', metadataObject('<x/>'), moTriplet);
  const x = await open(b(index([], attr()), doc(page(P, mo))));
  await x.add('X');
  const ids = listFields(await x.save()).map((q) => q.id);
  const tle = ids.lastIndexOf(ID.TLE);
  assert.deepEqual([ids[tle - 1], ids[tle + 1]], [ID.EOC, ID.EPG]);
  const open2 = await open(b(index([], attr()), doc(b(f(ID.BPG, e(P)), f(ID.BAG, e('AEG1')), f(ID.EPG, e(P))))));
  await assert.rejects(open2.add('X'), (err) => err.reason === 'openEnvironment');
});

test('F-08: a segmented End field ends its group with its last segment', async () => {
  const body = b(f(ID.BPG, e(P)), environmentGroup(), attr(), f(ID.EPG, e(P).slice(0, 4), { segmented: true }), f(ID.EPG, e(P).slice(4)));
  const iel = f('D3B2A7', b(fq(202, 'IEL1'), fq(135, P), t(45, u(bd().length, 4)), t(87, u(body.length, 4))));
  const x = await open(b(f(ID.BDI, b(e('INDEX', 8), cp(500), fq(131, D))), iel, f(ID.EDI, e('INDEX', 8)), doc(body)));
  assert.deepEqual(x.file().index.pairingProblems, []);
  await x.set('LONGER', 0);
  const info = await x.info();
  assert.deepEqual([info.problems, info.indexUpdates.length], [[], 1]);
});

test('F-10: a new TLE in a place whose code page differs from the chosen one is refused', async () => {
  const data = b(index([], tle(e('KEY'), e('OLD'))), doc(pageWith(cp(1208))));
  const x = await open(data);
  x.w.setCodePageOverride('tle', 'ebcdic-273');
  const row = (await x.w.queryTleTable(x.id, { count: 10 })).rows[0];
  await assert.rejects(x.w.addTle(x.id, { rows: [row.row] }, 'NEW', 'X'), (err) => err.reason === 'codePageChoice');
  const plain = await open(data);
  await plain.add('Ä');
  await contains(plain, '06360000c384');
});

test('F-12 to F-15: reader, object identifiers, object offsets, IDD fields', async () => {
  const fields = [];
  await scanFields(createBufferSource(Uint8Array.of(0x5a, 0, 8, 0xd3, 0xa0, 0x90, 0x80, 0, 0), 'x'), (q) => { fields.push(q); });
  assert.ok(Number.isFinite(fields[0].dataOffset) && Number.isFinite(fields[0].dataLength), 'F-12');
  const oid = (h) => decodeOid(Buffer.from(h, 'hex'));
  assert.deepEqual([oid('0603813403'), oid('06027801'), oid('06022b81'), oid('06062b120004010143'.slice(0, 18))], ['2.100.3', '2.40.1', null, '1.3.18.0.4.1.1'], 'F-13');
  const [offset] = parseTriplets(t(0x5a, 0xaf, 0, u(5, 4), u(1, 4)));
  assert.equal(offset.decoded.objectCount, 5 + 2 ** 32, 'F-14');
  const idd = b(new Uint8Array(9), 0xfe, 0x01, u(4, 2), 0, 0, 0, 0, 0xf6, 4, 0, 0, u(2, 2));
  assert.equal(iddBilevelColor(idd)?.color, '#ff0000', 'F-15');
});
