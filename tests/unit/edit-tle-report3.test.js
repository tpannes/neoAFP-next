/**
 * The findings of the third TLE test report (docs/feature-afp-editor-TLE-Pruefbericht-2.0.6.md,
 * on 2.0.6-preview; tasks T126–T134) as tests. Finding 9 (the dialog's one-line fields) is in
 * the viewer and has no test here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, field, page, uint, ebcdic, utf16be, triplet, environmentGroup, ID } from '../helpers/afp-builder.js';
import { ccsid, tle } from '../helpers/fixture-meta.js';
import { checkCopy, verifyIndex } from '../../src/lib/edit/check.js';
import { buildCopy as assemble } from '../../src/lib/edit/assemble.js';

const IEL = 'D3B2A7';
const A = 'DOC00001';
const B = 'DOC00002';
const fqn = (type, name) => triplet(0x02, type, 0x00, name);

/**
 * Opens bytes in edit mode.
 * @param {Uint8Array} data File.
 * @returns {Promise<{ws: object, id: string}>} Workspace and file id.
 */
async function open(data) {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, 'probe.afp')], 'file');
  ws.startEdit(f.id);
  return { ws, id: f.id };
}

/**
 * The structured fields of a file without separators.
 * @param {Uint8Array} data File.
 * @returns {{offset: number, id: string, data: Uint8Array}[]} Fields.
 */
function fieldsOf(data) {
  const out = [];
  for (let at = 0; at + 9 <= data.length; ) {
    const next = at + 1 + ((data[at + 1] << 8) | data[at + 2]);
    out.push({ offset: at, id: Buffer.from(data.subarray(at + 3, at + 6)).toString('hex').toUpperCase(), data: data.subarray(at + 9, next) });
    at = next;
  }
  return out;
}

const rows = async (ws, id) => (await ws.queryTleTable(id, { count: 100 })).rows;
const copyOf = async (ws, id) => new Uint8Array(await (await ws.buildCopy(id)).blob.arrayBuffer());
const first = page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD')));
const second = page('PAGE0002');
const bdt = (token, ...rest) => field(ID.BDT, bytes(ebcdic(token, 8), 0, 0, ccsid(500), ...rest));
const doc = (head) => bytes(head, first, second, field(ID.EDT, ebcdic('', 8)));

/**
 * An index before the documents: one IEL for the second page of the first document, and an
 * index TLE LABEL=SECOND.
 * @param {Uint8Array} ref BDI triplets (a document reference, or none).
 * @param {number} offset The IEL's X'2D'.
 * @returns {Uint8Array} BDI … EDI.
 */
const index = (ref, offset) => bytes(
  field(ID.BDI, bytes(ebcdic('INDEX001', 8), ccsid(500), ref, ccsid(500))),
  field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), fqn(0x87, ebcdic('PAGE0002')), triplet(0x2d, uint(offset, 4)))),
  tle(ebcdic('LABEL'), ebcdic('SECOND')), field(ID.EDI, ebcdic('INDEX001', 8)));

/**
 * Changes KEY on page 1 to LONGER and gives the stored X'2D' and where page 2 of the first
 * document starts in the copy.
 * @param {Uint8Array} data File.
 * @returns {Promise<{stored: number, actual: number, labelPage: number|null, ws: object, id: string}>} Result.
 */
async function lengthen(data) {
  const { ws, id } = await open(data);
  const labelPage = (await rows(ws, id)).find((r) => r.values.LABEL !== undefined)?.firstPage ?? null;
  const keyRow = (await rows(ws, id)).find((r) => r.firstPage === 1);
  const [cell] = await ws.getTleCell(id, keyRow.row, 'KEY');
  await ws.setTleValues(id, [{ id: cell.id, value: 'LONGER' }]);
  const out = fieldsOf(await copyOf(ws, id));
  const iel = out.find((f) => f.id === IEL).data;
  const firstBdt = out.findIndex((f) => f.id === ID.BDT);
  const pageAt = out.filter((f, i) => i > firstBdt && f.id === ID.BPG)[1].offset - out[firstBdt].offset;
  return { stored: Buffer.from(iel).readUInt32BE(iel.length - 4), actual: pageAt, labelPage, ws, id };
}

const pos = bdt(A).length + first.length;

test('findings 1, 2: an index before two documents belongs to the next one, whatever it names', async () => {
  const utfBegin = bdt('TOKEN001', ccsid(1200), fqn(0x01, utf16be(A)), ccsid(500));
  const aliasBegin = bdt(A, ccsid(1200), fqn(0x01, utf16be(B)), ccsid(500));
  const variants = {
    position: bytes(index([], pos), doc(bdt(A)), doc(bdt('INDEX001'))),
    ignored: bytes(index(fqn(0x83, ebcdic(B)), pos), doc(bdt(A)), doc(bdt(B))),
    control: bytes(index(fqn(0x83, ebcdic(A)), pos), doc(bdt(A)), doc(bdt(B))),
    alias: bytes(index(fqn(0x83, ebcdic(A)), utfBegin.length + first.length), doc(utfBegin), doc(aliasBegin)),
    utf: bytes(index(bytes(ccsid(1200), fqn(0x83, utf16be(A))), pos), doc(bdt(A)), doc(bdt(B))),
  };
  for (const [name, data] of Object.entries(variants)) {
    const r = await lengthen(data);
    assert.equal(r.labelPage, 2, `${name}: LABEL on page 2`);
    assert.equal(r.stored, r.actual, `${name}: offset`);
  }
});

test('finding 1: a TLE added to an index row goes into the document the index belongs to', async () => {
  const data = bytes(index(fqn(0x83, ebcdic(B)), pos), doc(bdt(A)), doc(bdt(B)));
  const { ws, id } = await open(data);
  const label = (await rows(ws, id)).find((r) => r.values.LABEL !== undefined);
  await ws.addTle(id, { rows: [label.row] }, 'NEW', 'X');
  const out = fieldsOf(await copyOf(ws, id));
  const at = out.findIndex((f) => f.id === ID.TLE && Buffer.from(f.data).includes(Buffer.from(ebcdic('NEW'))));
  const pagesBefore = out.slice(0, at).filter((f) => f.id === ID.BPG).length;
  assert.equal(pagesBefore, 2, 'in the second page of the first document');
});

test('finding 3: an IEL for an object outside the document keeps its TLEs apart from a local page', async () => {
  const outside = bytes(field(ID.BDI, bytes(ebcdic('INDEX001', 8), ccsid(500))),
    field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), fqn(0x87, ebcdic('PAGE0001')), Uint8Array.of(6, 0x2d, 0xff, 0xff, 0xff, 0xff))),
    tle(ebcdic('KEY'), ebcdic('EXTERNAL')), field(ID.EDI, ebcdic('INDEX001', 8)));
  const data = bytes(outside, bdt(A), page('PAGE0001', tle(ebcdic('KEY'), ebcdic('LOCAL'))), field(ID.EDT, ebcdic(A, 8)));
  const { ws, id } = await open(data);
  const r = await rows(ws, id);
  assert.deepEqual(r.map((x) => x.values.KEY).sort(), ['EXTERNAL', 'LOCAL']);
  const local = r.find((x) => x.values.KEY === 'LOCAL');
  await ws.deleteTleColumn(id, { rows: [local.row] }, 'KEY');
  const left = fieldsOf(await copyOf(ws, id)).filter((f) => f.id === ID.TLE);
  assert.equal(left.length, 1);
  assert.ok(Buffer.from(left[0].data).includes(Buffer.from(ebcdic('EXTERNAL'))));
  const external = r.find((x) => x.values.KEY === 'EXTERNAL');
  // Its page is not in this file: refused as an index entry whose object cannot be found.
  await assert.rejects(ws.addTle(id, { rows: [external.row] }, 'NEW', 'X'), (e) => e.reason === 'unresolvedOwner');
});

test('finding 4: a TLE naming the IEL\'s page in another encoding belongs to that page', async () => {
  const data = bytes(field(ID.BDI, bytes(ebcdic('INDEX001', 8), ccsid(500))),
    field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), fqn(0x87, ebcdic('PAGE0001')), triplet(0x2d, uint(bdt(A).length, 4)))),
    field(ID.TLE, bytes(fqn(0x0b, ebcdic('KEY')), triplet(0x36, 0, 0, ebcdic('V')), ccsid(1200), fqn(0x87, utf16be('PAGE0001')))),
    field(ID.EDI, ebcdic('INDEX001', 8)), bdt(A), page('PAGE0001'), field(ID.EDT, ebcdic(A, 8)));
  const { ws, id } = await open(data);
  const [row] = await rows(ws, id);
  assert.equal(row.firstPage, 1);
  await ws.addTle(id, { rows: [row.row] }, 'NEW', 'X');
});

test('finding 5: the end check finds an offset that leads to another page with the same first bytes', async () => {
  const same = page('SAME');
  // A TLE on page 1 exactly as long as page 2: deleting it moves page 3 to where page 2 was.
  const valueLength = same.length - 9 - (4 + 3) - 4;
  const head = bdt(A);
  const p1 = page('PAGE0001', tle(ebcdic('KEY'), ebcdic('X'.repeat(valueLength))));
  const data = bytes(field(ID.BDI, bytes(ebcdic('INDEX001', 8), ccsid(500))),
    field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), triplet(0x2d, uint(head.length + p1.length, 4)))), field(ID.EDI, ebcdic('INDEX001', 8)),
    head, p1, same, same, field(ID.EDT, ebcdic(A, 8)));
  const { ws, id } = await open(data);
  await ws.deleteTleColumn(id, { rows: [(await rows(ws, id))[0].row] }, 'KEY');
  const file = ws.getFileRecord(id);
  const state = ws.editSessions.get(id).fold();
  // The copy without the index rewrite: its IEL still says where page 2 was, now page 3.
  const unadjusted = await assemble(file, state);
  assert.deepEqual((await verifyIndex(file, state, unadjusted)).map((p) => p.reason), ['indexOffset']);
  assert.deepEqual((await ws.prepareCopy(id)).problems, [], 'the normal copy is adjusted and passes');
});

test('finding 6: the save check refuses invalid triplets the TLE already had', async () => {
  const { ws, id } = await open(bytes(bdt(A), page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD'))), field(ID.EDT, ebcdic(A, 8))));
  const file = ws.getFileRecord(id);
  const tleRow = [...Array(file.index.count).keys()].find((r) => file.index.id[r] === 0xd3a090);
  const reasons = async (d) => (await checkCopy(file, { rows: new Map([[tleRow, { op: 'replace', bytes: field(ID.TLE, d) }]]), inserts: new Map() })).map((p) => p.reason);
  const base = [fqn(0x0b, ebcdic('KEY')), triplet(0x36, 0, 0, ebcdic('NEW'))];
  const qualifier = (seq, level) => triplet(0x80, uint(seq, 4), uint(level, 4));
  assert.deepEqual(await reasons(bytes(...base, qualifier(1, 1), qualifier(2, 1))), ['structure'], 'two qualifiers');
  assert.deepEqual(await reasons(bytes(...base, qualifier(0x80000000, 1))), ['structure'], 'sequence too large');
  assert.deepEqual(await reasons(bytes(...base, Uint8Array.of(5, 0x02, 0x0c, 0xff, 0xc1))), ['structure'], 'FQN format X\'FF\'');
  assert.deepEqual(await reasons(bytes(...base, triplet(0x18, 0x01, 0x0d, 0x00))), ['structure'], 'X\'18\' in a TLE');
  assert.deepEqual(await reasons(bytes(...base, ccsid(1200), Uint8Array.of(7, 0x02, 0x0c, 0x00, 0x00, 0x41, 0x00))), ['encoding'], 'odd UTF-16 process name');
  assert.deepEqual(await reasons(bytes(...base, qualifier(1, 1))), [], 'a valid TLE passes');
});

test('finding 7: a cut-off end after more than 64 KB of zeros is still found', async () => {
  const docBytes = bytes(bdt(A), field(ID.BPG, ebcdic('PAGE0001', 8)), environmentGroup(), tle(ebcdic('KEY'), ebcdic('OLD')));
  const data = bytes(docBytes, new Uint8Array(65536), Uint8Array.of(0x5a, 0x00, 0x10, 0xd3, 0xa9, 0xaf, 0x00, 0x00, 0x00, 0xc1));
  const { ws, id } = await open(data);
  await ws.deleteTleColumn(id, { rows: [(await rows(ws, id))[0].row] }, 'KEY');
  assert.ok((await ws.prepareCopy(id)).problems.some((p) => p.reason === 'truncatedFile'));
});

test('finding 8: the same TLE twice in one call is refused', async () => {
  const { ws, id } = await open(bytes(bdt(A), page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD'))), field(ID.EDT, ebcdic(A, 8))));
  const row = (await rows(ws, id))[0].row;
  await ws.addTle(id, { rows: [row] }, 'NEW', 'X');
  const [cell] = await ws.getTleCell(id, row, 'NEW');
  await assert.rejects(ws.setTleValues(id, [{ id: cell.id, value: null }, { id: cell.id, value: 'LAST' }]), (e) => e.reason === 'duplicateTle');
});
