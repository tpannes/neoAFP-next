/**
 * Removing pages and documents (feature 002-afp-editor, US4, FR-030–FR-035, tasks T030/T031):
 * pages leave the copy from Begin Page to End Page; a page group without pages goes with its TLEs
 * while IMM and LLE fields stay; Index Elements of removed objects leave the index; the last page
 * or document and pages an Include Page refers to cannot be removed; a sheet layout change is
 * reported; inline resources only removed parts used (also through other resources) are offered
 * for removal, shared and unused ones are not.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, field, uint, ebcdic, triplet, group, page, pageGroup, documentOf, resourceGroup, resource, listFields, nop, ID } from '../helpers/afp-builder.js';
import { tle } from '../helpers/fixture-meta.js';

const IMM = 'D3ABCC';
const LLE = 'D3B490';
const IEL = 'D3B2A7';
const IPG = 'D3AFAF';
const IPS = 'D3AF5F';
const IPO = 'D3AFD8';

/**
 * Opens bytes with edit mode on.
 * @param {Uint8Array} data AFP bytes.
 * @returns {Promise<{ws: object, id: string}>} Workspace and file id.
 */
async function open(data) {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, 'remove.afp')], 'file');
  ws.startEdit(f.id);
  return { ws, id: f.id };
}

/**
 * Saves the copy and opens it.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @param {object} [options] buildCopy options.
 * @returns {Promise<{bytes: Uint8Array, ws: object, id: string}>} The copy, opened.
 */
async function reopen(ws, id, options) {
  const { blob } = await ws.buildCopy(id, options);
  const out = new Uint8Array(await blob.arrayBuffer());
  const copy = createWorkspace();
  const [f] = await copy.addFiles([createBufferSource(out, 'copy.afp')], 'file');
  return { bytes: out, ws: copy, id: f.id };
}

/** Names (8 bytes after the introducer) of the Begin Page fields of bytes. */
const pageNames = (data) => listFields(data).filter((f) => f.id === ID.BPG).map((f) => fromEbcdic(data.subarray(f.offset + 9, f.offset + 17)));

/** EBCDIC letters and digits of the test names back to text. */
const EBCDIC = new Map([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 '].map((c) => [ebcdic(c, 1)[0], c]));
const fromEbcdic = (b) => [...b].map((x) => EBCDIC.get(x) ?? '?').join('');

/** The identifiers of bytes, in order. */
const ids = (data) => listFields(data).map((f) => f.id);

const imm = (name) => field(IMM, ebcdic(name, 8));
const lle = () => field(LLE, bytes(0x01, 0x00, 0x00, 0x00));
const REG = ['D3A8D9', 'D3A9D9'];
const reg = () => bytes(field(REG[0], ebcdic('REG1', 8)), field(REG[1], ebcdic('REG1', 8)));

/** A document: IMM, group G1 (TLE, LLE, IMM, pages P1, P2), page P3, group G2 (TLE, page P4). */
function sample() {
  return documentOf('DOC00001',
    imm('MAP1'),
    pageGroup('GROUP001', tle(ebcdic('ACCOUNT'), ebcdic('A-1')), lle(), imm('MAP2'), reg(), page('PAGE0001'), page('PAGE0002')),
    page('PAGE0003'),
    pageGroup('GROUP002', tle(ebcdic('ACCOUNT'), ebcdic('B-2')), page('PAGE0004')));
}

test('remove pages: Begin Page … End Page leaves the copy; marks until saved; undo', async () => {
  const { ws, id } = await open(sample());
  const r = await ws.removePages(id, [3]);
  assert.equal(r.touched, 1);
  assert.equal(r.count, 1);
  assert.deepEqual(ws.getRemoved(id), { pages: [3], documents: [] });
  const copy = await reopen(ws, id);
  assert.deepEqual(pageNames(copy.bytes), ['PAGE0001', 'PAGE0002', 'PAGE0004']);
  // Removing it again changes nothing; undo brings it back.
  assert.equal((await ws.removePages(id, [3])).touched, 0);
  await ws.undo(id);
  assert.deepEqual(ws.getRemoved(id).pages, []);
});

test('a page group whose pages all go is removed with its TLEs; IMM and LLE stay', async () => {
  const { ws, id } = await open(sample());
  await ws.removePages(id, [1]);
  let copy = await reopen(ws, id);
  assert.ok(ids(copy.bytes).includes(ID.BNG), 'the group keeps a page');
  await ws.removePages(id, [2]);
  copy = await reopen(ws, id);
  const list = ids(copy.bytes);
  assert.deepEqual(pageNames(copy.bytes), ['PAGE0003', 'PAGE0004']);
  assert.equal(list.filter((x) => x === ID.BNG).length, 1, 'GROUP001 is gone');
  assert.equal(list.filter((x) => x === ID.TLE).length, 1, 'with its TLE');
  assert.equal(list.filter((x) => x === IMM).length, 2, 'both IMMs stay');
  assert.equal(list.filter((x) => x === LLE).length, 1, 'the LLE stays');
  assert.equal(list.filter((x) => x === REG[0]).length, 1, 'the REG stays');
  assert.equal(list.filter((x) => x === REG[1]).length, 1);
  // The IMM of the removed group still comes before page 3.
  assert.ok(list.lastIndexOf(IMM) < list.indexOf(ID.BPG));
  assert.deepEqual(await copy.ws.getTles(copy.id).then((t) => t.map((x) => x.value)), ['B-2']);
  // The TLE browser shows the TLE of the removed group deleted; undo brings it back.
  const cellOf = async (row) => ws.getTleCell(id, row, 'ACCOUNT');
  assert.deepEqual((await cellOf(0)).map((t) => t.value), []);
  await ws.undo(id);
  assert.deepEqual((await cellOf(0)).map((t) => t.value), ['A-1']);
});

test('a page group is removed with its TLEs: IMM, LLE and REG inside stay before the next page', async () => {
  // Covered in the test above; here the order: IMM, LLE and REG of GROUP001 before PAGE0003.
  const { ws, id } = await open(sample());
  await ws.removePages(id, [1, 2]);
  const list = ids((await reopen(ws, id)).bytes);
  const first = list.indexOf(ID.BPG);
  for (const x of [IMM, LLE, REG[0]]) assert.ok(list.lastIndexOf(x) < first, x);
});

test('the last page and the last document cannot be removed; unknown pages are refused', async () => {
  const { ws, id } = await open(sample());
  await assert.rejects(ws.removePages(id, [1, 2, 3, 4]), (e) => e.reason === 'lastPage');
  await ws.removePages(id, [1, 2, 3]);
  await assert.rejects(ws.removePages(id, [4]), (e) => e.reason === 'lastPage');
  await assert.rejects(ws.removePages(id, [9]), (e) => e.reason === 'unknownPage');
  await assert.rejects(ws.removeDocuments(id, [1]), (e) => e.reason === 'lastDocument');
  await assert.rejects(ws.removeDocuments(id, [2]), (e) => e.reason === 'unknownDocument');
});

test('remove documents: the copy keeps the others; the pages of a removed document are marked', async () => {
  const data = bytes(documentOf('DOC00001', page('PAGE0001')), documentOf('DOC00002', page('PAGE0002'), page('PAGE0003')), documentOf('DOC00003', page('PAGE0004')));
  const { ws, id } = await open(data);
  await ws.removeDocuments(id, [2]);
  assert.deepEqual(ws.getRemoved(id), { pages: [2, 3], documents: [2] });
  const copy = await reopen(ws, id);
  assert.deepEqual(pageNames(copy.bytes), ['PAGE0001', 'PAGE0004']);
  assert.deepEqual((await copy.ws.getFileDetails(copy.id)).documents, ['DOC00001', 'DOC00003']);
  await assert.rejects(ws.removeDocuments(id, [1, 3]), (e) => e.reason === 'lastDocument');
});

test('a page an Include Page refers to cannot be removed (FR-035)', async () => {
  const ipg = field(IPG, bytes(ebcdic('PAGE0002', 8), uint(0, 3), uint(0, 3), uint(0, 2), uint(0, 2), uint(0, 2), 0x00));
  const { ws, id } = await open(documentOf('DOC00001', page('PAGE0001', ipg), page('PAGE0002'), page('PAGE0003')));
  await assert.rejects(ws.removePages(id, [2]), (e) => e.reason === 'includedPage' && e.page === 2);
  // Once the page with the Include Page is removed, its target can go.
  await ws.removePages(id, [1]);
  assert.equal((await ws.removePages(id, [2])).touched, 1);
});

test('fields added inside a removed page are dropped; later edits do not bring removed fields back', async () => {
  const { ws, id } = await open(documentOf('DOC00001', page('PAGE0001', nop('KEEP')), page('PAGE0002', nop('ON TWO'))));
  await ws.addNop(id, { pageStart: 2 }, 'NEW ON TWO', 'ebcdic-273');
  await ws.removePages(id, [2]);
  const nops = await ws.getNops(id);
  assert.deepEqual(nops.map((n) => [n.text, n.state ?? '']), [['KEEP', ''], ['ON TWO', 'deleted']]);
  await assert.rejects(ws.setNopText(id, [nops[1].id], 'x'), (e) => e.reason === 'unknownNop' || e.code === 'notAllowed');
  const copy = await reopen(ws, id);
  assert.deepEqual((await copy.ws.getNops(copy.id)).map((n) => n.text), ['KEEP']);
});

test('Index Elements of removed pages and page groups leave the index; the others are adjusted', async () => {
  // A document index in front of the document, as ACIF writes it, with correct values.
  const ielFor = (name, type, values) => field(IEL, bytes(
    triplet(0x02, type, 0x00, ebcdic(name, 8)),
    triplet(0x2d, uint(values[0], 4)), triplet(0x57, uint(values[1], 4)), triplet(0x58, uint(values[2], 4)), triplet(0x59, uint(values[3], 4))));
  const objects = [['GROUP001', 0x0d], ['PAGE0001', 0x87], ['PAGE0002', 0x87], ['PAGE0003', 0x87]];
  const docOf = () => documentOf('DOC00001', pageGroup('GROUP001', page('PAGE0001'), page('PAGE0002')), page('PAGE0003'));
  const doc = docOf();
  const f = listFields(doc);
  const begin = (name) => f.findIndex((x, i) => (x.id === ID.BPG || x.id === ID.BNG) && Buffer.from(doc.subarray(x.offset + 9, x.offset + 17)).toString('latin1') === Buffer.from(ebcdic(name, 8)).toString('latin1') && i >= 0);
  const values = objects.map(([name]) => {
    const b = begin(name);
    let e = b;
    let depth = 0;
    for (let i = b; i < f.length; i++) {
      if (f[i].id.slice(2, 4) === 'A8') depth++;
      if (f[i].id.slice(2, 4) === 'A9') depth--;
      if (depth === 0) { e = i; break; }
    }
    return [f[b].offset, f[e].offset + f[e].length - f[b].offset, b, e - b + 1];
  });
  const file = bytes(group(ID.BDI, 'DOC00001', ...objects.map(([name, type], i) => ielFor(name, type, values[i]))), doc);
  const { ws, id } = await open(file);
  await ws.removePages(id, [1, 2]);
  const prep = await ws.prepareCopy(id);
  assert.deepEqual(prep.problems, []);
  const copy = await reopen(ws, id);
  assert.equal(ids(copy.bytes).filter((x) => x === IEL).length, 1, 'only the entry of PAGE0003 stays');
  assert.deepEqual(pageNames(copy.bytes), ['PAGE0003']);
  // Its values point at PAGE0003 in the copy.
  const cf = listFields(copy.bytes);
  const bdt = cf.findIndex((x) => x.id === ID.BDT);
  const bpg = cf.findIndex((x) => x.id === ID.BPG);
  const ielField = cf.find((x) => x.id === IEL);
  const d = copy.bytes.subarray(ielField.offset + 9, ielField.offset + ielField.length);
  const at = d.indexOf(0x2d, 12);
  const offset = (d[at + 1] << 24 | d[at + 2] << 16 | d[at + 3] << 8 | d[at + 4]) >>> 0;
  assert.equal(offset, cf[bpg].offset - cf[bdt].offset);
});

test('sheet layout: removing one page of a duplex sheet is reported (FR-034)', () => import('../../src/lib/edit/remove.js').then(({ sheetLayoutChanges }) => {
  // Sheets: pages 1–2, 3–4, 5.
  const layout = { count: 3, firstPage: Int32Array.of(1, 3, 5) };
  assert.equal(sheetLayoutChanges(layout, 5, new Set([2])), true);
  assert.equal(sheetLayoutChanges(layout, 5, new Set([3, 4])), false);
  assert.equal(sheetLayoutChanges(layout, 5, new Set([5])), false);
  assert.equal(sheetLayoutChanges({ count: 5, firstPage: Int32Array.of(1, 2, 3, 4, 5) }, 5, new Set([2])), false);
}));

// ---------------------------------------------------------------- resources (T031)

const segment = (name, ...content) => resource(name, 0x5f, group(ID.BPS, name, ...content));
const overlay = (name, ...content) => resource(name, 0xdf, group(ID.BMO, name, ...content));
const ips = (name) => field(IPS, bytes(ebcdic(name, 8), uint(0, 3), uint(0, 3)));
const ipo = (name) => field(IPO, bytes(ebcdic(name, 8), uint(0, 3), uint(0, 3), uint(0, 2), uint(0, 2)));

/** Resources: S1ONLY2 and O1ONLY2 (with S1INOVL) used only by page 2, S1SHARED by pages 2 and 3, S1UNUSED by none. */
function withResources() {
  return bytes(
    resourceGroup(
      segment('S1ONLY2'), segment('S1SHARED'), segment('S1UNUSED'), segment('S1INOVL'),
      overlay('O1ONLY2', ips('S1INOVL'))),
    documentOf('DOC00001',
      page('PAGE0001'),
      page('PAGE0002', ips('S1ONLY2'), ips('S1SHARED'), ipo('O1ONLY2')),
      page('PAGE0003', ips('S1SHARED'))));
}

test('resources only removed pages used are offered, also through an overlay; shared and unused ones are not', async () => {
  const { ws, id } = await open(withResources());
  assert.deepEqual((await ws.prepareCopy(id)).orphanResources, []);
  await ws.removePages(id, [2]);
  const prep = await ws.prepareCopy(id);
  assert.deepEqual(prep.orphanResources.map((r) => r.name).sort(), ['O1ONLY2', 'S1INOVL', 'S1ONLY2']);
  // Kept unless chosen.
  let copy = await reopen(ws, id);
  assert.equal(ids(copy.bytes).filter((x) => x === ID.BRS).length, 5);
  // Leave out two of them.
  const chosen = prep.orphanResources.filter((r) => r.name !== 'S1INOVL').map((r) => r.id);
  copy = await reopen(ws, id, { removeResources: chosen });
  const names = listFields(copy.bytes).filter((f) => f.id === ID.BRS).map((f) => Buffer.from(copy.bytes.subarray(f.offset + 9, f.offset + 17)));
  assert.equal(names.length, 3);
  assert.deepEqual(pageNames(copy.bytes), ['PAGE0001', 'PAGE0003']);
  // An id that is not offered changes nothing.
  copy = await reopen(ws, id, { removeResources: ['nope'] });
  assert.equal(ids(copy.bytes).filter((x) => x === ID.BRS).length, 5);
});

test('a resource a kept page and a removed page share stays; removing both pages offers it', async () => {
  const { ws, id } = await open(withResources());
  await ws.removePages(id, [3]);
  assert.deepEqual((await ws.prepareCopy(id)).orphanResources, []);
  await ws.removePages(id, [2]);
  assert.deepEqual((await ws.prepareCopy(id)).orphanResources.map((r) => r.name).sort(), ['O1ONLY2', 'S1INOVL', 'S1ONLY2', 'S1SHARED']);
});

test('an overlay a form definition in the file uses is not offered; a font only a removed overlay used is', async () => {
  const BFM = ID.BFM;
  const MMO = 'D3B1DF';
  const mmo = (name) => field(MMO, bytes(0x0c, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, ebcdic(name, 8)));
  const mcf = (font) => field('D38A8A', bytes(uint(16, 2), triplet(0x02, 0x8e, 0x00, ebcdic(font, 8))));
  const data = bytes(
    resourceGroup(
      resource('F1FORM', 0xfe, group(BFM, 'F1FORM', mmo('O1MEDIUM'))),
      overlay('O1MEDIUM'),
      overlay('O1PAGE2', mcf('X0ONLY2')),
      resource('X0ONLY2', 0x8a, group(ID.BCF, 'X0ONLY2'))),
    documentOf('DOC00001', page('PAGE0001'), page('PAGE0002', ipo('O1PAGE2'))));
  const { ws, id } = await open(data);
  await ws.removePages(id, [2]);
  const names = (await ws.prepareCopy(id)).orphanResources.map((r) => r.name).sort();
  assert.ok(!names.includes('O1MEDIUM') && !names.includes('F1FORM'), names.join());
  assert.deepEqual(names, ['O1PAGE2', 'X0ONLY2']);
});

test('TLEs added to a group that is then removed are shown deleted; the group takes no new ones', async () => {
  const { ws, id } = await open(sample());
  const row = (await ws.queryTleTable(id, { count: 10 })).rows.find((r) => r.ownerName === 'GROUP002').row;
  await ws.addTle(id, { rows: [row] }, 'CHANNEL', 'MAIL');
  assert.deepEqual((await ws.getTleCell(id, row, 'CHANNEL')).map((t) => t.value), ['MAIL']);
  await ws.removePages(id, [4]);
  assert.deepEqual(await ws.getTleCell(id, row, 'CHANNEL'), [], 'gone with its group, not kept until saving');
  await assert.rejects(ws.addTle(id, { rows: [row] }, 'OTHER', 'X'), (e) => e.reason === 'removedPlace');
  // Setting a column over all rows leaves the removed group out instead of refusing.
  const all = (await ws.queryTleTable(id, { count: 10 })).rows.map((r) => r.row);
  await ws.setTleColumn(id, { rows: all }, 'CHANNEL', 'PRINT');
  assert.deepEqual(await ws.getTleCell(id, row, 'CHANNEL'), []);
  await ws.undo(id);
  await ws.undo(id);
  assert.deepEqual((await ws.getTleCell(id, row, 'CHANNEL')).map((t) => t.value), ['MAIL'], 'undo brings it back');
});

test('a resource group left empty by the resources left out goes as well', async () => {
  const data = bytes(
    resourceGroup(segment('S1ONLY2')),
    resourceGroup(segment('S1KEEP')),
    documentOf('DOC00001', page('PAGE0001', ips('S1KEEP')), page('PAGE0002', ips('S1ONLY2'))));
  const { ws, id } = await open(data);
  await ws.removePages(id, [2]);
  const prep = await ws.prepareCopy(id);
  assert.deepEqual(prep.orphanResources.map((r) => r.name), ['S1ONLY2']);
  const copy = await reopen(ws, id, { removeResources: prep.orphanResources.map((r) => r.id) });
  const list = ids(copy.bytes);
  assert.equal(list.filter((x) => x === ID.BRG).length, 1, 'the emptied group is gone');
  assert.equal(list.filter((x) => x === ID.BRS).length, 1, 'S1KEEP stays in its group');
  assert.equal(list.filter((x) => x === 'D3A9C6').length, 1, 'with one End Resource Group');
});

test('NOPs at the start of a removed document move to the next document the copy keeps', async () => {
  const note = (text) => nop(text);
  const nopTexts = async (w, fileId) => (await w.getNops(fileId)).filter((n) => n.state !== 'deleted').map((n) => n.text);
  // Generator notes before the first page of DOC1 (as Papyrus DocEXEC writes them), one NOP in its page.
  const data = bytes(
    documentOf('DOC00001', note('DOCEXEC V5'), note('COMPILED'), imm('MAP1'), page('PAGE0001', note('IN PAGE'))),
    documentOf('DOC00002', page('PAGE0002')),
    documentOf('DOC00003', note('COMPILED'), page('PAGE0003')));
  const { ws, id } = await open(data);
  await ws.removeDocuments(id, [1]);
  // The NOP browser lists them once, as moved, where they go; the NOP of the page as deleted.
  const listed = (await ws.getNops(id)).map((n) => [n.text, n.state ?? '']);
  assert.deepEqual(listed, [['IN PAGE', 'deleted'], ['DOCEXEC V5', 'moved'], ['COMPILED', 'moved'], ['COMPILED', '']]);
  let copy = await reopen(ws, id);
  assert.deepEqual(await nopTexts(copy.ws, copy.id), ['DOCEXEC V5', 'COMPILED', 'COMPILED']);
  assert.deepEqual(ids(copy.bytes).slice(0, 3), [ID.BDT, ID.NOP, ID.NOP], 'right after Begin Document of DOC2');
  // Removing DOC2 as well: they move on to DOC3, without repeating the note DOC3 has.
  await ws.removeDocuments(id, [2]);
  copy = await reopen(ws, id);
  assert.deepEqual(await nopTexts(copy.ws, copy.id), ['DOCEXEC V5', 'COMPILED']);
  // A moved NOP deleted: listed deleted where it was again.
  const movedRow = (await ws.getNops(id)).find((n) => n.state === 'moved' && n.text === 'DOCEXEC V5');
  await ws.deleteNops(id, [movedRow.id]);
  assert.deepEqual((await ws.getNops(id)).filter((n) => n.text === 'DOCEXEC V5').map((n) => n.state), ['deleted']);
  await ws.undo(id);
  // Undo brings back where they were.
  await ws.undo(id);
  await ws.undo(id);
  copy = await reopen(ws, id);
  assert.deepEqual(await nopTexts(copy.ws, copy.id), ['DOCEXEC V5', 'COMPILED', 'IN PAGE', 'COMPILED']);
});

test('moved NOPs keep the code page they are shown in: an ASCII note stays readable', async () => {
  const ascii = nop(new TextEncoder().encode('Generated by DocEXEC V7'));
  const { ws, id } = await open(bytes(documentOf('DOC00001', ascii, nop('EBCDIC NOTE'), page('PAGE0001')), documentOf('DOC00002', page('PAGE0002'))));
  const before = (await ws.getNops(id)).map((n) => [n.text, n.codePage]);
  await ws.removeDocuments(id, [1]);
  const moved = (await ws.getNops(id)).filter((n) => n.state === 'moved').map((n) => [n.text, n.codePage]);
  assert.deepEqual(moved, before);
  assert.equal(moved[0][1], 'windows-1252');
});
