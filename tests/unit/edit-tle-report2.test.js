/**
 * The findings of the second TLE test report (docs/feature-afp-editor-TLE-Pruefbericht.md, on
 * 2.0.5-preview; tasks T113–T124) as tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, field, page, uint, ebcdic, utf16be, triplet, group, environmentGroup, ID } from '../helpers/afp-builder.js';
import { ccsid, tle } from '../helpers/fixture-meta.js';
import { checkCopy } from '../../src/lib/edit/check.js';

const IEL = 'D3B2A7';
const fqn = (type, name) => triplet(0x02, type, 0x00, name);
const offset4 = (n) => triplet(0x2d, uint(n, 4));
const offset8 = (n) => triplet(0x2d, uint(n, 4), uint(0, 4));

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
 * @returns {{offset: number, id: string, flags: number, head: Uint8Array, data: Uint8Array}[]} Fields.
 */
function fieldsOf(data) {
  const out = [];
  for (let at = 0; at < data.length; ) {
    const next = at + 1 + ((data[at + 1] << 8) | data[at + 2]);
    if (next <= at + 8 || next > data.length) break;
    const ext = data[at + 6] & 0x80 ? data[at + 9] : 0;
    out.push({ offset: at, id: Buffer.from(data.subarray(at + 3, at + 6)).toString('hex').toUpperCase(), flags: data[at + 6], head: data.subarray(at, at + 9 + ext), data: data.subarray(at + 9 + ext, next) });
    at = next;
  }
  return out;
}

const hexOf = (d) => Buffer.from(d).toString('hex');
const rows = async (ws, id) => (await ws.queryTleTable(id, { count: 100 })).rows;
const copyOf = async (ws, id) => new Uint8Array(await (await ws.buildCopy(id)).blob.arrayBuffer());

/**
 * Sets the value of the first TLE of the first row.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @param {string} value Value.
 * @returns {Promise<void>} Resolves when set.
 */
async function setFirst(ws, id, value) {
  const [first] = await rows(ws, id);
  const [cell] = await ws.getTleCell(id, first.row, Object.keys(first.values)[0]);
  await ws.setTleValues(id, [{ id: cell.id, value }]);
}

const bdtOf = (name, ...triplets) => field(ID.BDT, bytes(ebcdic(name, 8), 0, 0, ...triplets));
const edt = (name) => field(ID.EDT, ebcdic(name, 8));

/**
 * The X'2D' value of the first IEL of a file and the real byte offset of the second page.
 * @param {Uint8Array} data File.
 * @returns {[number, number]} Stored and actual offset.
 */
function secondPage(data) {
  const fields = fieldsOf(data);
  const iel = fields.find((f) => f.id === IEL).data;
  let stored = null;
  for (let at = 0; at < iel.length; at += iel[at]) if (iel[at + 1] === 0x2d) stored = Buffer.from(iel).readUInt32BE(at + 2);
  return [stored, fields.filter((f) => f.id === ID.BPG)[1].offset - fields.find((f) => f.id === ID.BDT).offset];
}

test('finding 1: a segmented IEL blocks a copy that moves bytes', async () => {
  const begin = bdtOf('DOC00001', ccsid(500));
  const first = page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD')));
  const logical = bytes(...Array.from({ length: 5456 }, () => ccsid(500)), fqn(0xca, ebcdic('IEL1')), fqn(0x87, ebcdic('PAGE0002')), offset4(begin.length + first.length));
  const index = bytes(field(ID.BDI, bytes(ebcdic('INDEX001'), ccsid(500), fqn(0x83, ebcdic('DOC00001')))),
    field(IEL, logical.slice(0, 32759), { segmented: true }), field(IEL, logical.slice(32759)), field(ID.EDI, ebcdic('INDEX001')));
  const { ws, id } = await open(bytes(index, begin, first, page('PAGE0002'), edt('DOC00001')));
  await setFirst(ws, id, 'LONGER');
  assert.ok((await ws.prepareCopy(id)).problems.some((p) => p.reason === 'segmentedIndex'));
  await assert.rejects(ws.buildCopy(id), (e) => e.reason === 'copyInvalid');
});

test('finding 2: an IEL or BDI naming its target in another encoding is adjusted', async () => {
  for (const variant of ['page', 'document']) {
    const begin = bdtOf('DOC00001', ccsid(500));
    const first = page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD')));
    const docName = variant === 'document' ? utf16be('DOC00001') : ebcdic('DOC00001');
    const pageName = variant === 'page' ? utf16be('PAGE0002') : ebcdic('PAGE0002');
    const index = bytes(field(ID.BDI, bytes(ebcdic('INDEX001'), ccsid(variant === 'document' ? 1200 : 500), fqn(0x83, docName))),
      field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), ccsid(variant === 'page' ? 1200 : 500), fqn(0x87, pageName), offset4(begin.length + first.length))),
      field(ID.EDI, ebcdic('INDEX001')));
    const { ws, id } = await open(bytes(index, begin, first, page('PAGE0002'), edt('DOC00001')));
    await setFirst(ws, id, 'LONGER');
    const [stored, actual] = secondPage(await copyOf(ws, id));
    assert.equal(stored, actual, variant);
  }
});

test('finding 3: TLEs after nameless IELs belong to their own pages', async () => {
  const begin = bdtOf('DOC00001', ccsid(500));
  const p1 = page('PAGE0001');
  const index = bytes(field(ID.BDI, bytes(ebcdic('INDEX001'), ccsid(500), fqn(0x83, ebcdic('DOC00001')))),
    field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), offset4(begin.length))), tle(ebcdic('KEY'), ebcdic('ONE')),
    field(IEL, bytes(fqn(0xca, ebcdic('IEL2')), offset4(begin.length + p1.length))), tle(ebcdic('KEY'), ebcdic('TWO')),
    field(ID.EDI, ebcdic('INDEX001')));
  const { ws, id } = await open(bytes(index, begin, p1, page('PAGE0002'), edt('DOC00001')));
  const r = await rows(ws, id);
  assert.deepEqual(r.map((x) => [x.ownerType, x.firstPage, x.values.KEY]), [['page', 1, 'ONE'], ['page', 2, 'TWO']]);
  await ws.deleteTleColumn(id, { rows: [r[0].row] }, 'KEY');
  const left = fieldsOf(await copyOf(ws, id)).filter((f) => f.id === ID.TLE);
  assert.equal(left.length, 1);
  assert.ok(hexOf(left[0].data).endsWith(hexOf(ebcdic('TWO'))));
});

test('finding 4: names differing in characters the display replaces stay apart', async () => {
  const utf8 = (name) => field(ID.TLE, bytes(ccsid(1208), triplet(0x02, 0x0b, 0x00, Buffer.from(name)), triplet(0x36, 0, 0, Buffer.from('X'))));
  const { ws, id } = await open(bytes(bdtOf('DOC00001'), page('PAGE0001', utf8('A�'), utf8('A·')), edt('DOC00001')));
  const [row] = await rows(ws, id);
  assert.deepEqual(Object.keys(row.values).sort(), ['A·', 'A�'].sort());
  await ws.deleteTleColumn(id, { rows: [row.row] }, 'A·');
  assert.equal(fieldsOf(await copyOf(ws, id)).filter((f) => f.id === ID.TLE).length, 1);
});

test('finding 5: deleting also needs the shown code page to agree with the declared one', async () => {
  const { ws, id } = await open(bytes(bdtOf('DOC00001', ccsid(500)), page('PAGE0001', tle(ebcdic('KEY1A'), ebcdic('V')), tle(ebcdic('KEY1B'), ebcdic('W'))), edt('DOC00001')));
  ws.setCodePageOverride('tle', 'utf-16be');
  const [row] = await rows(ws, id);
  await assert.rejects(ws.deleteTleColumn(id, { rows: [row.row] }, Object.keys(row.values)[0]), (e) => e.reason === 'codePageChoice');
});

test('finding 6: a new TLE from a template without a code page is written in its place\'s', async () => {
  // Index TLE without X'01' anywhere above it; the page's document declares 500.
  const begin = bdtOf('DOC00001', ccsid(500));
  const index = bytes(field(ID.BDI, bytes(ebcdic('INDEX001'), fqn(0x83, ebcdic('DOC00001')))),
    field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), fqn(0x87, ebcdic('PAGE0001', 8)), offset4(begin.length))),
    tle(ebcdic('KEY'), ebcdic('OLD')), field(ID.EDI, ebcdic('INDEX001')));
  let { ws, id } = await open(bytes(index, begin, page('PAGE0001'), edt('DOC00001')));
  await ws.addTle(id, { rows: [(await rows(ws, id))[0].row] }, 'Ä', 'Ä');
  let added = fieldsOf(await copyOf(ws, id)).filter((f) => f.id === ID.TLE)[1];
  assert.equal(hexOf(added.data), '05020b006305360000' + '63', 'Ä as X\'63\' (CCSID 500)');

  // The same index template; the page's Begin Page declares 1200 (its last X'01').
  const begin2 = bdtOf('DOC00001');
  const index2 = bytes(field(ID.BDI, bytes(ebcdic('INDEX001'), fqn(0x83, ebcdic('DOC00001')))),
    field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), fqn(0x87, ebcdic('PAGE0001', 8)), offset4(begin2.length))),
    tle(ebcdic('KEY'), ebcdic('OLD')), field(ID.EDI, ebcdic('INDEX001')));
  const page1200 = bytes(field(ID.BPG, bytes(ebcdic('PAGE0001', 8), ccsid(1200))), environmentGroup(), field(ID.EPG, ebcdic('PAGE0001', 8)));
  ({ ws, id } = await open(bytes(index2, begin2, page1200, edt('DOC00001'))));
  await ws.addTle(id, { rows: [(await rows(ws, id))[0].row] }, 'AB', 'CD');
  added = fieldsOf(await copyOf(ws, id)).filter((f) => f.id === ID.TLE)[1];
  assert.equal(hexOf(added.data), '08020b0000410042' + '08360000' + '00430044');
});

test('finding 7: a cell gives its raw value for editing', async () => {
  const value = Uint8Array.of(0x41, 0xef, 0xbf, 0xbd, 0x42);
  const { ws, id } = await open(bytes(bdtOf('DOC00001'), page('PAGE0001', field(ID.TLE, bytes(fqn(0x0b, ebcdic('KEY')), ccsid(1208), triplet(0x36, 0, 0, value)))), edt('DOC00001')));
  const [row] = await rows(ws, id);
  assert.equal(row.values.KEY, 'A·B', 'shown with the placeholder');
  const [cell] = await ws.getTleCell(id, row.row, 'KEY');
  assert.equal(cell.value, 'A�B', 'edited as it is');
});

test('finding 8: 8-byte offsets identify pages of the same name', async () => {
  const begin = bdtOf('DOC00001', ccsid(500));
  const p1 = page('SAME');
  const index = bytes(field(ID.BDI, bytes(ebcdic('INDEX001'), ccsid(500), fqn(0x83, ebcdic('DOC00001')))),
    field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), fqn(0x87, ebcdic('SAME', 8)), offset8(begin.length))), tle(ebcdic('KEY'), ebcdic('ONE')),
    field(IEL, bytes(fqn(0xca, ebcdic('IEL2')), fqn(0x87, ebcdic('SAME', 8)), offset8(begin.length + p1.length))), tle(ebcdic('KEY'), ebcdic('TWO')),
    field(ID.EDI, ebcdic('INDEX001')));
  const { ws, id } = await open(bytes(index, begin, p1, page('SAME'), edt('DOC00001')));
  const r = await rows(ws, id);
  assert.deepEqual(r.map((x) => x.firstPage), [1, 2]);
  await ws.addTle(id, { rows: [r[1].row] }, 'NEW', 'X');
});

test('finding 9: the save check looks at every triplet of a written TLE', async () => {
  const { ws, id } = await open(bytes(bdtOf('DOC00001'), page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD'))), edt('DOC00001')));
  const file = ws.getFileRecord(id);
  const tleRow = [...Array(file.index.count).keys()].find((r) => file.index.id[r] === 0xd3a090);
  const reasons = async (d) => (await checkCopy(file, { rows: new Map([[tleRow, { op: 'replace', bytes: field(ID.TLE, d) }]]), inserts: new Map() })).map((p) => p.reason);
  const name = fqn(0x0b, ebcdic('KEY'));
  const value = triplet(0x36, 0, 0, ebcdic('V'));
  assert.deepEqual(await reasons(bytes(0x03, 0x01, 0x00, name, value)), ['structure'], 'X\'01\' of 3 bytes');
  assert.deepEqual(await reasons(bytes(name, value, 0x03, 0x80, 0x00)), ['structure'], 'X\'80\' of 3 bytes');
  assert.deepEqual(await reasons(bytes(name, fqn(0x0c, ebcdic('A')), fqn(0x0c, ebcdic('B')), value)), ['structure'], 'two process names');
  assert.deepEqual(await reasons(bytes(ccsid(1200), triplet(0x02, 0x0b, 0x00, 0x00, 0x41, 0x00), triplet(0x36, 0, 0, 0x00, 0x56))), ['encoding'], 'odd UTF-16 name');
});

test('finding 10: deleting or adding at a cut-off file end is refused', async () => {
  const doc = bytes(bdtOf('DOC00001'), field(ID.BPG, ebcdic('PAGE0001', 8)), environmentGroup(), tle(ebcdic('KEY'), ebcdic('OLD')));
  const data = bytes(doc, Uint8Array.of(0x5a, 0x00, 0x10, 0xd3, 0xa9, 0xaf, 0x00, 0x00, 0x00, 0xc1));
  let { ws, id } = await open(data);
  await ws.deleteTleColumn(id, { rows: [(await rows(ws, id))[0].row] }, 'KEY');
  assert.ok((await ws.prepareCopy(id)).problems.some((p) => p.reason === 'truncatedFile'));
  ({ ws, id } = await open(data));
  await ws.addTle(id, { rows: [(await rows(ws, id))[0].row] }, 'NEW', 'X');
  assert.ok((await ws.prepareCopy(id)).problems.some((p) => p.reason === 'truncatedFile'));
});

test('finding 11: the introducer extension of a changed TLE is kept', async () => {
  const withExt = field(ID.TLE, bytes(fqn(0x0b, ebcdic('KEY')), triplet(0x36, 0, 0, ebcdic('OLD'))), { extension: [1, 2, 3] });
  const { ws, id } = await open(bytes(bdtOf('DOC00001'), page('PAGE0001', withExt), edt('DOC00001')));
  await setFirst(ws, id, 'NEW');
  const [t] = fieldsOf(await copyOf(ws, id)).filter((f) => f.id === ID.TLE);
  assert.equal(t.flags, 0x80);
  assert.equal(hexOf(t.head.subarray(9)), '04010203');
});

test('findings 12, 13: deleted or unknown TLEs cannot be set, and rows count once', async () => {
  const { ws, id } = await open(bytes(bdtOf('DOC00001'), page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD'))), edt('DOC00001')));
  const row = (await rows(ws, id))[0].row;
  await ws.addTle(id, { rows: [row, row] }, 'NEW', '1');
  const [cell] = await ws.getTleCell(id, row, 'NEW');
  assert.equal((await ws.getTleCell(id, row, 'NEW')).length, 1, 'one new TLE for a row given twice');
  await ws.setTleValues(id, [{ id: cell.id, value: null }]);
  await assert.rejects(ws.setTleValues(id, [{ id: cell.id, value: 'RESTORE' }]), (e) => e.reason === 'unknownTle');
  await assert.rejects(ws.setTleValues(id, [{ id: 't999', value: null }]), (e) => e.reason === 'unknownTle');
});

test('finding 14: a code page declared before the value only does not apply to the name', async () => {
  const data = bytes(bdtOf('DOC00001'), page('PAGE0001', field(ID.TLE, bytes(fqn(0x0b, ebcdic('KEY')), ccsid(1200), triplet(0x36, 0, 0, utf16be('OLD'))))), edt('DOC00001'));
  const { ws, id } = await open(data);
  ws.setCodePageOverride('tle', null);
  const [row] = await rows(ws, id);
  assert.ok('KEY' in row.values, Object.keys(row.values).join());
});
