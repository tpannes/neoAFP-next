/**
 * The findings of the sixth TLE test report (docs/feature-afp-editor-TLE-Pruefbericht-2.0.2.md,
 * on 2.0.2; tasks T157–T165) as tests, built from the report's counter-checks with the expected
 * behaviour.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes as b, field as f, uint as u, ebcdic as e, triplet as t, group, page, ID, utf16be as be } from '../helpers/afp-builder.js';
import { tle, ccsid as cp } from '../helpers/fixture-meta.js';

const P = 'PAGE0001';
const Q = 'PAGE0002';
const D = 'DOC00001';
const bd = f(ID.BDT, b(e(D), 0, 0, cp(500)));
const doc = (...a) => b(bd, ...a, f(ID.EDT, e(D)));
const fq = (type, name) => t(2, type, 0, e(name));
const attr = (...extra) => tle(e('KEY'), e('OLD'), { extra });
const idx = (...a) => b(f(ID.BDI, b(e('INDEX', 8), cp(500), fq(131, D))), ...a, f(ID.EDI, e('INDEX', 8)));
const iel = (...a) => f('D3B2A7', b(fq(202, 'IEL1'), ...a, t(45, u(bd.length, 4))));

/**
 * Opens bytes in edit mode, with short helpers.
 * @param {Uint8Array} data File.
 * @returns {Promise<object>} Workspace, id and helpers.
 */
async function open(data) {
  const w = createWorkspace();
  const [file] = await w.addFiles([createBufferSource(data, 'test.afp')], 'file');
  const id = file.id;
  w.startEdit(id);
  return {
    w, id,
    set: (value, n = 0) => w.setTleValues(id, [{ id: `t${n}`, value }]),
    add: (value) => w.addTle(id, { rows: [0] }, 'NEW', value),
    info: () => w.prepareCopy(id),
    save: async () => Buffer.from(await (await w.buildCopy(id)).blob.arrayBuffer()),
  };
}

test('finding 1: UCS-2 (CCSID 13488) refuses characters beyond U+FFFF; UTF-16 writes them', async () => {
  const ucs = await open(doc(page(P, tle(be('KEY'), be('OLD'), { before: [cp(13488)] }))));
  await assert.rejects(ucs.set('😀'), (err) => err.code === 'notEncodable');
  await assert.rejects(ucs.add('😀'), (err) => err.code === 'notEncodable');
  await ucs.set('A');
  assert.ok((await ucs.save()).includes(Buffer.from('0601000034b00a020b00004b0045005906360000' + '0041', 'hex')));
  const utf = await open(doc(page(P, tle(be('KEY'), be('OLD'), { before: [cp(1200)] }))));
  await utf.set('😀');
  assert.ok((await utf.save()).includes(Buffer.from('0601000004b00a020b00004b0045005908360000d83dde00', 'hex')));
});

test('finding 2: a new TLE declares 1200 for its value when the name is in 13488', async () => {
  const mix = f(ID.TLE, b(cp(13488), t(2, 11, 0, be('KEY')), cp(1200), t(54, 0, 0, be('OLD'))));
  const m = await open(doc(page(P, mix)));
  await m.add('😀');
  assert.deepEqual((await m.info()).problems, []);
  assert.ok((await m.save()).includes(Buffer.from('0601000034b00a020b00004e004500570601000004b008360000d83dde00', 'hex')));
});

const element = fq(12, 'ELEMENT');
const linked = attr(element);
const rg = (fn, ...a) => b(u(b(...a).length + 3, 2), fn, ...a);
const link = (...target) => f('D3B490', b(1, 0, rg(2, fq(135, Q)), rg(3, ...target, element)));

/**
 * Deletes TLE n and tells whether saving warns about a link.
 * @param {Uint8Array} data File.
 * @param {number} [n] TLE number.
 * @returns {Promise<boolean>} Whether a link warning came.
 */
async function warns(data, n = 0) {
  const x = await open(data);
  await x.set(null, n);
  return (await x.info()).unsatisfiedRefs.some((r) => r.kind === 'link');
}

test('finding 3: deleting an index TLE that a link names by its page warns', async () => {
  for (const inIndex of [true, false]) {
    const index = idx(iel(fq(135, P)), inIndex ? linked : []);
    assert.equal(await warns(b(index, doc(page(P, inIndex ? [] : linked), page(Q), link(fq(135, P))))), true, `in index ${inIndex}`);
  }
});

test('finding 4: a named page group narrows down pages of the same name', async () => {
  for (const first of [P, 'PAGE0003']) {
    assert.equal(await warns(doc(group(ID.BNG, 'GROUP001', page(first)), group(ID.BNG, 'GROUP002', page(P, linked)), page(Q), link(fq(13, 'GROUP002'), fq(135, P)))), true, first);
  }
});

test('finding 8: a link without page names the page it is on', async () => {
  assert.equal(await warns(doc(page(P, linked, link()), page(Q, linked)), 1), false, 'deleting on the other page');
  assert.equal(await warns(doc(page(P, linked, link()), page(Q, linked)), 0), true, 'deleting on its own page');
});

test('finding 5: an edit still waiting when edit mode ends is not applied', async () => {
  const original = doc(page(P, attr()));
  const x = await open(original);
  const pending = x.set('LEAK');
  const stop = x.w.stopEdit(x.id, { discard: true });
  x.w.startEdit(x.id);
  const [p, s] = await Promise.allSettled([pending, stop]);
  assert.equal(p.status, 'rejected');
  assert.equal(s.status, 'fulfilled');
  assert.equal(x.w.getEditState(x.id).count, 0);
  const saved = await x.save();
  assert.ok(saved.includes(e('OLD')) && !saved.includes(e('LEAK')));
});

test('finding 6: a copy waits for the edits asked for before it', async () => {
  const y = await open(doc(page(P, attr())));
  const update = y.set('UPDATE');
  const early = y.save();
  await update;
  assert.ok((await early).includes(e('UPDATE')));
});

test('finding 7: a segmented Begin Page is one object whatever its split', async () => {
  const body = b(e('TOKEN001'), ...Array.from({ length: 5457 }, () => cp(500)), fq(1, P));
  for (const n of [8, 7]) {
    const pg = b(f(ID.BPG, body.slice(0, -n), { segmented: true }), f(ID.BPG, body.slice(-n)), page(P).slice(17, -17), f(ID.EPG));
    const z = await open(b(idx(iel(), attr(fq(135, P))), doc(pg)));
    await z.add('X');
    assert.deepEqual((await z.info()).problems, [], `split ${n}`);
  }
});

test('findings 9, 10: invalid X\'01\' values and triplet lengths in a rewritten TLE are refused', async () => {
  for (const tail of [t(1, 0, 1, 0, 0), b(255, 3, new Uint8Array(253))]) {
    const z = await open(doc(page(P, attr(tail))));
    await z.set('NEW');
    assert.deepEqual((await z.info()).problems.map((p) => p.reason), ['structure']);
  }
  // A triplet shorter than 3 bytes is refused when changing already (report on 2.0.5 finding 07).
  await assert.rejects((await open(doc(page(P, attr(b(2, 3)))))).set('NEW'), (err) => err.reason === 'damagedTle');
});

test('further limits: a damaged original gives a warning; a UTF-8 signature stays', async () => {
  const cut = b(bd, f(ID.BPG, e(P, 8)), page(P).slice(17, -17), attr());
  const z = await open(cut);
  await z.set('NEW');
  const info = await z.info();
  assert.deepEqual([info.problems, info.unsatisfiedRefs.some((r) => r.kind === 'damagedInput')], [[], true]);
  const bom = f(ID.TLE, b(fq(0x0b, 'KEY'), cp(1208), t(0x36, 0, 0, 0xef, 0xbb, 0xbf, 0x41, 0x42, 0x43)));
  const w = await open(doc(page(P, bom)));
  await w.w.applyTleReplace(w.id, { search: 'B', replacement: 'Z', which: { rows: [0] } });
  assert.ok((await w.save()).includes(Buffer.from('0a360000efbbbf415a43', 'hex')));
  assert.deepEqual((await w.info()).unsatisfiedRefs.filter((r) => r.kind === 'damagedInput'), [], 'an intact file gives no warning');
});
