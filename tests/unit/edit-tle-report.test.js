/**
 * The findings of the TLE test report (docs/neoAFP-next-TLE-Pruefbericht.md, 2026-12-11; tasks
 * T097–T110) as tests: each builds the report's case, edits it and checks the bytes of the copy.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, field, group, page, pageGroup, uint, ebcdic, utf16be, triplet, environmentGroup, ID } from '../helpers/afp-builder.js';
import { ccsid, tle } from '../helpers/fixture-meta.js';
import { checkCopy } from '../../src/lib/edit/check.js';

const IEL = 'D3B2A7';
const LLE = 'D3B490';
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
 * The structured fields of a file: offset, id (hex), flags and data.
 * @param {Uint8Array} data File without separators.
 * @returns {{offset: number, id: string, flags: number, data: Uint8Array}[]} Fields.
 */
function fieldsOf(data) {
  const out = [];
  for (let at = 0; at < data.length; ) {
    const next = at + 1 + ((data[at + 1] << 8) | data[at + 2]);
    out.push({ offset: at, id: Buffer.from(data.subarray(at + 3, at + 6)).toString('hex').toUpperCase(), flags: data[at + 6], data: data.subarray(at + 9, next) });
    at = next;
  }
  return out;
}

/**
 * The triplets of field data as hex strings.
 * @param {Uint8Array} d Data.
 * @returns {string[]} Triplets.
 */
function tripletsHex(d) {
  const out = [];
  for (let at = 0; at < d.length; at += d[at]) out.push(Buffer.from(d.subarray(at, at + d[at])).toString('hex'));
  return out;
}

/**
 * Builds the copy.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @returns {Promise<Uint8Array>} The copy.
 */
async function copyOf(ws, id) {
  return new Uint8Array(await (await ws.buildCopy(id)).blob.arrayBuffer());
}

/**
 * The TLE table rows.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @returns {Promise<object[]>} Rows.
 */
async function rows(ws, id) {
  return (await ws.queryTleTable(id, { count: 100 })).rows;
}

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

const document = (name, ...content) => bytes(field(ID.BDT, bytes(ebcdic(name, 8), 0, 0, ccsid(500))), ...content, field(ID.EDT, ebcdic(name, 8)));

/** An external index for one page: an IEL with the page's byte offset and an index TLE. */
function indexFor(docName, pageName, byteOffset, tleBytes, bdiTriplets = []) {
  return bytes(
    field(ID.BDI, bytes(ebcdic('INDEX001', 8), ...bdiTriplets, fqn(0x83, ebcdic(docName, 8)))),
    field(IEL, bytes(fqn(0xca, ebcdic('IEL00001', 8)), fqn(0x87, ebcdic(pageName, 8)), triplet(0x2d, uint(byteOffset, 4)))),
    tleBytes,
    field(ID.EDI, ebcdic('INDEX001', 8)));
}

test('finding 1, 10: a new page TLE has no page reference and no process name of its template', async () => {
  const doc = document('DOC00001', page('PAGE0001'));
  const bdtLength = fieldsOf(doc)[0].data.length + 9;
  const template = tle(ebcdic('KEY'), ebcdic('OLD'), { extra: [fqn(0x87, ebcdic('PAGE0001', 8)), fqn(0x0c, ebcdic('ELEMENT'))] });
  const { ws, id } = await open(bytes(indexFor('DOC00001', 'PAGE0001', bdtLength, template), doc));
  await ws.addTle(id, { rows: [(await rows(ws, id))[0].row] }, 'NEW', 'X');
  const added = fieldsOf(await copyOf(ws, id)).filter((f) => f.id === ID.TLE)[1];
  assert.deepEqual(tripletsHex(added.data), ['07020b00d5c5e6', '05360000e7'], 'name and value only');
});

test('finding 17: a template without a name still gives the new TLE its name', async () => {
  const doc = document('DOC00001', group(ID.BPG, 'PAGE0001', environmentGroup(), field(ID.TLE, triplet(0x36, 0, 0, ebcdic('V')))));
  const { ws, id } = await open(doc);
  await ws.addTle(id, { rows: [(await rows(ws, id))[0].row] }, 'NEW', 'X');
  const added = fieldsOf(await copyOf(ws, id)).filter((f) => f.id === ID.TLE)[1];
  assert.deepEqual(tripletsHex(added.data), ['07020b00d5c5e6', '05360000e7']);
});

test('finding 2: same page names in two documents stay apart', async () => {
  const doc1 = document('DOC00001', page('PAGE0001'));
  const doc2 = document('DOC00002', page('PAGE0001'));
  const off = fieldsOf(doc1)[0].data.length + 9;
  const data = bytes(
    indexFor('DOC00001', 'PAGE0001', off, tle(ebcdic('KEY'), ebcdic('DOC00001'))), doc1,
    indexFor('DOC00002', 'PAGE0001', off, tle(ebcdic('KEY'), ebcdic('DOC00002'))), doc2);
  const { ws, id } = await open(data);
  const r = await rows(ws, id);
  assert.deepEqual(r.map((x) => [x.firstPage, x.values.KEY]), [[1, 'DOC00001'], [2, 'DOC00002']]);
  await ws.deleteTleColumn(id, { rows: [r[0].row] }, 'KEY');
  const left = fieldsOf(await copyOf(ws, id)).filter((f) => f.id === ID.TLE);
  assert.equal(left.length, 1);
  assert.ok(Buffer.from(left[0].data).includes(Buffer.from(ebcdic('DOC00002'))));
});

test('finding 3: a chosen code page never overrides a declared one when writing', async () => {
  const { ws, id } = await open(document('DOC00001', page('PAGE0001', tle(utf16be('KEY'), utf16be('OLD'), { before: [ccsid(1200)] }))));
  ws.setCodePageOverride('tle', 'ebcdic-500');
  await assert.rejects(setFirst(ws, id, 'ABC'), (e) => e.reason === 'codePageChoice');
  ws.setCodePageOverride('tle', null);
  await setFirst(ws, id, 'ABC');
  const [t] = fieldsOf(await copyOf(ws, id)).filter((f) => f.id === ID.TLE);
  assert.equal(tripletsHex(t.data).at(-1), '0a360000004100420043', 'UTF-16BE as declared');
});

test('finding 4: the last X\'01\' of a Begin field applies, and IS/3 means CCSID 500', async () => {
  const twoCps = bytes(field(ID.BDT, bytes(ebcdic('DOC00001', 8), 0, 0, ccsid(500), ccsid(1200))),
    page('PAGE0001', tle(utf16be('KEY'), utf16be('OLD'))), field(ID.EDT, ebcdic('DOC00001', 8)));
  let { ws, id } = await open(twoCps);
  await setFirst(ws, id, 'ABC');
  let [t] = fieldsOf(await copyOf(ws, id)).filter((f) => f.id === ID.TLE);
  assert.equal(tripletsHex(t.data).at(-1), '0a360000004100420043');

  const is3 = triplet(0x18, 0x01, 0x0d, 0x00);
  const data = bytes(field('D3A8A5', bytes(ebcdic('PRINTF01', 8), is3)),
    field(ID.BDT, bytes(ebcdic('DOC00001', 8), 0, 0, is3, ccsid(273))), page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD'))),
    field(ID.EDT, ebcdic('DOC00001', 8)), field('D3A9A5', ebcdic('PRINTF01', 8)));
  ({ ws, id } = await open(data));
  await setFirst(ws, id, 'Ä');
  [t] = fieldsOf(await copyOf(ws, id)).filter((f) => f.id === ID.TLE);
  assert.equal(tripletsHex(t.data).at(-1), '0536000063', 'Ä in CCSID 500 (the BDT\'s X\'01\' is ignored in IS/3)');
});

test('finding 5: a new TLE declares the encoding of its template where its place has another', async () => {
  const doc = document('DOC00001', page('PAGE0001'));
  const off = fieldsOf(doc)[0].data.length + 9;
  const data = bytes(indexFor('DOC00001', 'PAGE0001', off, tle(utf16be('KEY'), utf16be('OLD')), [ccsid(1200)]), doc);
  const { ws, id } = await open(data);
  await ws.addTle(id, { rows: [(await rows(ws, id))[0].row] }, 'NEW', 'X');
  const copy = await copyOf(ws, id);
  const added = fieldsOf(copy).filter((f) => f.id === ID.TLE)[1];
  assert.deepEqual(tripletsHex(added.data), ['06010000' + '04b0', '0a020b00004e00450057', '0636000000' + '58']);
  // Read again: the page's TLEs show name and value as written.
  const again = await open(copy);
  const pageRow = (await rows(again.ws, again.id)).find((r) => r.values.NEW !== undefined);
  assert.equal(pageRow?.values.NEW, 'X');
});

test('finding 6: a declared code page neoAFP does not know cannot be written', async () => {
  const { ws, id } = await open(document('DOC00001', page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD'), { before: [ccsid(1025)] }))));
  await assert.rejects(setFirst(ws, id, 'ABC'), (e) => e.reason === 'unknownCodePage');
});

test('finding 7: a segmented TLE cannot be edited', async () => {
  const data = document('DOC00001', page('PAGE0001',
    field(ID.TLE, fqn(0x0b, ebcdic('KEY')), { segmented: true }), field(ID.TLE, triplet(0x36, 0, 0, ebcdic('OLD')))));
  const { ws, id } = await open(data);
  await assert.rejects(setFirst(ws, id, ''), (e) => e.reason === 'segmented');
});

test('finding 8: the index is adjusted in a print file, with a replaced document name, and without object names', async () => {
  const build = (variant) => {
    const bdt = variant === 'fqn'
      ? field(ID.BDT, bytes(ebcdic('TOKEN001', 8), 0, 0, fqn(0x01, ebcdic('FULLNAME')), ccsid(500)))
      : field(ID.BDT, bytes(ebcdic('DOC00001', 8), 0, 0, ccsid(500)));
    const p1 = page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD')));
    const p2 = page('PAGE0002');
    const off2 = bdt.length + p1.length;
    const docName = variant === 'fqn' ? 'FULLNAME' : 'DOC00001';
    const ielName = variant === 'noName' ? [] : [fqn(0x87, ebcdic('PAGE0002', 8))];
    const index = bytes(
      field(ID.BDI, bytes(ebcdic('INDEX001', 8), fqn(0x83, ebcdic(docName)))),
      field(IEL, bytes(fqn(0xca, ebcdic('IEL00002', 8)), ...ielName, triplet(0x2d, uint(off2, 4)))),
      field(ID.EDI, ebcdic('INDEX001', 8)));
    const doc = bytes(bdt, p1, p2, field(ID.EDT, ebcdic(variant === 'fqn' ? 'TOKEN001' : 'DOC00001', 8)));
    const body = bytes(index, doc);
    return variant === 'printFile' ? bytes(field('D3A8A5', ebcdic('PRINTF01', 8)), body, field('D3A9A5', ebcdic('PRINTF01', 8))) : body;
  };
  for (const variant of ['printFile', 'fqn', 'noName']) {
    const { ws, id } = await open(build(variant));
    await setFirst(ws, id, 'LONGER');
    const prepared = await ws.prepareCopy(id);
    assert.equal(prepared.indexUpdates.length, 1, variant);
    assert.deepEqual(prepared.unsatisfiedRefs.filter((r) => r.kind === 'indexEntry'), [], variant);
    const fields = fieldsOf(await copyOf(ws, id));
    const bdt = fields.find((f) => f.id === ID.BDT);
    const second = fields.filter((f) => f.id === ID.BPG)[1];
    const iel = fields.find((f) => f.id === IEL);
    const value = Buffer.from(iel.data).readUInt32BE(iel.data.length - 4);
    assert.equal(value, second.offset - bdt.offset, variant);
  }
});

test('finding 9: a link naming a deleted TLE in another encoding is found', async () => {
  const lle = field(LLE, bytes(0x01, 0x00, uint(3 + 4 + 7, 2), 0x02, fqn(0x0c, ebcdic('ELEMENT'))));
  const data = document('DOC00001', page('PAGE0001',
    tle(utf16be('KEY'), utf16be('OLD'), { before: [ccsid(1200)], extra: [fqn(0x0c, utf16be('ELEMENT'))] })), lle);
  const { ws, id } = await open(data);
  await ws.deleteTleColumn(id, { rows: [(await rows(ws, id))[0].row] }, 'KEY');
  assert.deepEqual((await ws.prepareCopy(id)).unsatisfiedRefs.filter((r) => r.kind === 'link').map((r) => r.name), ['ELEMENT']);
});

test('finding 11: search and replace keeps characters outside the match', async () => {
  const value = Uint8Array.of(0x41, 0xef, 0xbf, 0xbd, 0x42); // "A�B" in UTF-8
  // The value has its own X'01' for UTF-8.
  const data = document('DOC00001', page('PAGE0001', field(ID.TLE, bytes(fqn(0x0b, ebcdic('KEY')), ccsid(1208), triplet(0x36, 0, 0, value)))));
  const { ws, id } = await open(data);
  const which = { rows: [(await rows(ws, id))[0].row] };
  await ws.applyTleReplace(id, { search: 'B', replacement: 'C', which });
  const [t] = fieldsOf(await copyOf(ws, id)).filter((f) => f.id === ID.TLE);
  assert.equal(tripletsHex(t.data).at(-1), '0936000041efbfbd43');
});

test('findings 12, 13: empty names and lone surrogates are refused by the library', async () => {
  const { ws, id } = await open(document('DOC00001', page('PAGE0001', tle(utf16be('KEY'), utf16be('OLD'), { before: [ccsid(1200)] }))));
  await assert.rejects(ws.addTle(id, { rows: [(await rows(ws, id))[0].row] }, '', 'X'), (e) => e.reason === 'noName');
  await assert.rejects(setFirst(ws, id, String.fromCharCode(0xd800)), (e) => e.code === 'notEncodable');
});

test('finding 15: a TLE named __proto__ is shown and exported', async () => {
  const { ws, id } = await open(document('DOC00001', page('PAGE0001', tle(ebcdic('KEY'), ebcdic('V')))));
  await ws.addTle(id, { rows: [(await rows(ws, id))[0].row] }, '__proto__', 'DATA');
  const [row] = await rows(ws, id);
  assert.equal(Object.getOwnPropertyDescriptor(row.values, '__proto__')?.value, 'DATA');
});

test('finding 16: GB18030 four-byte characters are written', async () => {
  const data = document('DOC00001', page('PAGE0001', field(ID.TLE, bytes(fqn(0x0b, ebcdic('KEY')), ccsid(1392), triplet(0x36, 0, 0, 0x94, 0x39, 0xfc, 0x36)))));
  const { ws, id } = await open(data);
  await setFirst(ws, id, '😀A');
  const [t] = fieldsOf(await copyOf(ws, id)).filter((f) => f.id === ID.TLE);
  assert.equal(tripletsHex(t.data).at(-1), '093600009439fc3641');
});

test('finding 17: bytes after the last complete field are kept', async () => {
  const doc = bytes(field(ID.BDT, bytes(ebcdic('DOC00001', 8), 0, 0)), field(ID.BPG, ebcdic('PAGE0001', 8)), environmentGroup(), tle(ebcdic('KEY'), ebcdic('OLD')));
  const truncated = bytes(doc, field(ID.EPG, ebcdic('PAGE0001', 8)).subarray(0, 10));
  const { ws, id } = await open(truncated);
  await setFirst(ws, id, 'NEW');
  const copy = await copyOf(ws, id);
  assert.deepEqual([...copy.subarray(-10)], [...truncated.subarray(-10)]);
});

test('the save check refuses a copy with an invalid field (FR-009b)', async () => {
  const data = document('DOC00001', page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD'))));
  const { ws, id } = await open(data);
  const file = ws.getFileRecord(id);
  const tleRow = [...Array(file.index.count).keys()].find((r) => file.index.id[r] === 0xd3a090);
  const bad = (d) => ({ rows: new Map([[tleRow, { op: 'replace', bytes: field(ID.TLE, d) }]]), inserts: new Map() });
  assert.deepEqual((await checkCopy(file, bad(bytes(fqn(0x0b, ebcdic('KEY')), triplet(0x36, 0, 0, ebcdic('V')))))), []);
  assert.deepEqual((await checkCopy(file, bad(bytes(fqn(0x0b, ebcdic('KEY')), triplet(0x36, 0, 0, ebcdic('V')), fqn(0x87, ebcdic('PAGE0001', 8)))))).map((p) => p.reason), ['tleReference']);
  assert.deepEqual((await checkCopy(file, bad(bytes(triplet(0x36, 0, 0, ebcdic('V')))))).map((p) => p.reason), ['tleName']);
  assert.deepEqual((await checkCopy(file, bad(bytes(fqn(0x0b, ebcdic('KEY')), 0x09, 0x36, 0, 0)))).map((p) => p.reason), ['structure']);
});

test('finding 17c: new TLEs directly in a document are saved with a warning', async () => {
  const data = document('DOC00001', tle(ebcdic('CLIENT'), ebcdic('4711')), page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD'))));
  const { ws, id } = await open(data);
  const docRow = (await rows(ws, id)).find((r) => r.ownerType === 'document');
  await ws.addTle(id, { rows: [docRow.row] }, 'RUN', 'R1');
  const prepared = await ws.prepareCopy(id);
  assert.deepEqual(prepared.unsatisfiedRefs.filter((r) => r.kind === 'documentTle'), [{ kind: 'documentTle', count: 1 }]);
  assert.deepEqual(prepared.problems, [], 'a warning, saving is allowed');
  assert.ok((await copyOf(ws, id)).length > data.length);
  // A changed value of an existing document TLE adds nothing new: no warning.
  const again = await open(data);
  const row = (await rows(again.ws, again.id)).find((r) => r.ownerType === 'document');
  const [cell] = await again.ws.getTleCell(again.id, row.row, 'CLIENT');
  await again.ws.setTleValues(again.id, [{ id: cell.id, value: '4712' }]);
  assert.deepEqual((await again.ws.prepareCopy(again.id)).unsatisfiedRefs.filter((r) => r.kind === 'documentTle'), []);
});
