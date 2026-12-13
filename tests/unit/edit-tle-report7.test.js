/**
 * The findings of the seventh TLE test report (docs/feature-afp-editor-TLE-Pruefbericht-2.0.3.md,
 * on 2.0.3; tasks T167–T176) as tests, built from the report's counter-checks with the expected
 * behaviour.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes as b, field as f, uint as u, ebcdic as e, triplet as t, group, page, ID, utf16be as be, resource } from '../helpers/afp-builder.js';
import { tle, ccsid as cp } from '../helpers/fixture-meta.js';

const P = 'PAGE0001';
const Q = 'PAGE0002';
const D = 'DOC00001';
const a = (s) => Buffer.from(s);
const bd = (n = D) => f(ID.BDT, b(e(n), 0, 0, cp(500)));
const doc = (...fields) => b(bd(), ...fields, f(ID.EDT, e(D)));
const fq = (type, n) => t(2, type, 0, e(n));
const attr = (...more) => tle(e('KEY'), e('OLD'), { extra: more });
const pg = (field) => doc(page(P, field));
const idx = (...fields) => b(f(ID.BDI, b(e('INDEX', 8), cp(500), fq(131, D))), ...fields, f(ID.EDI, e('INDEX', 8)));
const pos = t(45, u(bd().length, 4));
const ca = fq(202, 'IEL1');
const rg = (fn, ...parts) => b(u(b(...parts).length + 3, 2), fn, ...parts);
const link = (...target) => f('D3B490', b(1, 0, rg(2, fq(135, Q)), rg(3, ...target)));
const el = fq(12, 'EL');
const named = attr(el);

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

test('finding 1: IBM-1252 has no euro; 5348 has; a new TLE keeps the value\'s declaration', async () => {
  const ibm = await open(pg(tle(a('KEY'), a('OLD'), { before: [cp(1252)] })));
  await assert.rejects(ibm.set('€'), (err) => err.code === 'notEncodable');
  const euro = await open(pg(tle(a('KEY'), a('OLD'), { before: [cp(5348)] })));
  await euro.set('€');
  await contains(euro, '0601000014e407020b004b45590536000080');
  const mix = f(ID.TLE, b(cp(1252), t(2, 11, 0, a('KEY')), cp(5348), t(54, 0, 0, a('OLD'))));
  const m = await open(pg(mix));
  await m.w.addTle(m.id, { rows: [0] }, 'NEW', '€');
  await contains(m, '0601000004e407020b004e45570601000014e40536000080');
});

const res = group(ID.BRG, 'RESGROUP', resource('RESOURCE', 0xa8, b(bd('RESOURCE'), page('INCLUDE1'), f(ID.EDT, e('RESOURCE')))));
const ipg = f('D3AFAF', b(e('INCLUDE1'), new Uint8Array(8), 128, fq(131, 'RESOURCE')));
const inc = fq(135, 'INCLUDE1');
const included = (...names) => b(res, idx(f('D3B2A7', b(ca, ...names, pos)), named), doc(ipg, page(Q), link(inc, el)));

test('findings 2, 3: an index TLE of an Include Page is a page\'s, and a link to it is checked', async () => {
  assert.equal(await warns(included(inc), 0), true);
  assert.equal(await warns(doc(page(P, named), page(Q), link(fq(135, P), el)), 0), true);
  assert.equal((await (await open(included())).row()).ownerType, 'page');
  assert.equal((await (await open(included(inc))).row()).ownerType, 'page');
});

test('finding 4: a change running while edit mode ends is not applied', async () => {
  const s = await open(pg(attr()));
  await s.row();
  const pending = s.set('LEAK');
  await Promise.resolve();
  const stop = s.w.stopEdit(s.id, { discard: true });
  s.w.startEdit(s.id);
  await Promise.allSettled([pending, stop]);
  assert.equal(s.w.getEditState(s.id).count, 0);
  assert.equal((await s.row()).values.KEY, 'OLD');
  const saved = await s.save();
  assert.ok(saved.includes(e('OLD')) && !saved.includes(e('LEAK')));
});

test('finding 5: a value with bytes its code page cannot read is not changed in part', async () => {
  for (const [cc, key, value] of [[1208, a('KEY'), b(65, 255, 66)], [13488, be('KEY'), b(0, 65, 0, 66, 67)]]) {
    const x = await open(pg(tle(key, value, { before: [cp(cc)] })));
    await assert.rejects(x.w.applyTleReplace(x.id, { which: { view: {} }, search: 'B', replacement: 'C' }), (err) => err.reason === 'damagedValue');
    assert.equal(x.w.getEditState(x.id).count, 0);
    await x.set(null);
    assert.equal(x.w.getEditState(x.id).count, 1, 'deleting it is possible');
  }
});

const many = (n) => b(...Array.from({ length: n }, () => cp(500)));
const split = (id, d, n) => b(f(id, d.slice(0, -n), { segmented: true }), f(id, d.slice(-n)));

test('findings 6, 7: segmented TLEs and IELs are read as one field', async () => {
  const body = b(many(5458), fq(11, 'KEY'), t(54, 0, 0, e('OLD')));
  for (const n of [7, 3]) {
    const x = await open(pg(split(ID.TLE, body, n)));
    const row = await x.row();
    assert.deepEqual({ ...row.values }, { KEY: 'OLD' }, `split ${n}`);
    await assert.rejects(x.set('NEW'), (err) => err.reason === 'segmented');
  }
  const iel = b(many(5456), ca, fq(135, P), pos);
  for (const n of [6, 4]) {
    const x = await open(b(idx(split('D3B2A7', iel, n), named), doc(page(P))));
    assert.equal((await x.row()).ownerType, 'page', `split ${n}`);
    await x.set(null);
    assert.ok((await x.info()).problems.some((p) => p.reason === 'segmentedIndex'));
  }
});

test('finding 8: a page shows the name it goes by', async () => {
  const replaced = b(f(ID.BPG, b(e('TOKEN001'), fq(1, 'TARGET02'))), page(P).slice(17, -17), attr(), f(ID.EPG));
  assert.equal((await (await open(doc(replaced))).row()).ownerName, 'TARGET02');
});

test('finding 9: replacing a tab by a real middle dot is marked as a change', async () => {
  const mark = await open(pg(tle(a('KEY'), a('A\tB'), { before: [cp(1208)] })));
  await mark.set('A·B');
  assert.equal((await mark.row()).edits?.KEY?.state, 'changed');
  await contains(mark, '0836000041c2b742');
});

test('findings 10, 11: a link\'s group comes from where it is; process names are exact', async () => {
  assert.equal(await warns(doc(group(ID.BNG, 'GROUP001', page(P, named), page(Q, link(fq(135, P), el))), group(ID.BNG, 'GROUP002', page(P, named))), 1), false, 'another group');
  assert.equal(await warns(doc(group(ID.BNG, 'GROUP001', page(P, named), page(Q, link(fq(135, P), el))), group(ID.BNG, 'GROUP002', page(P, named))), 0), true, 'its own group');
  assert.equal(await warns(doc(page(P, named, attr(fq(12, 'EL '))), page(Q), link(fq(135, P), el)), 1), false, '"EL " is not "EL"');
});

test('findings 12, 13: only TLE triplets in a written TLE; object identifier process names', async () => {
  const bad = await open(pg(attr(t(3, 0))));
  await bad.set('NEW');
  assert.deepEqual((await bad.info()).problems.map((p) => p.reason), ['structure']);
  const oid = t(2, 12, 16, 6, 2, 42, 3);
  const oidDoc = doc(page(P, attr(oid)), page(Q), link(fq(135, P), oid));
  assert.equal(await warns(oidDoc, 0), true);
  const z = await open(oidDoc);
  await z.set('NEW');
  assert.deepEqual((await z.info()).problems, []);
});
