/**
 * The findings of the fourth TLE test report (docs/feature-afp-editor-TLE-Pruefbericht-2.0.0.md,
 * on 2.0.0; tasks T136–T145) as tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, field, page, uint, ebcdic, utf16be, triplet, environmentGroup, ID } from '../helpers/afp-builder.js';
import { ccsid, tle } from '../helpers/fixture-meta.js';
import { checkCopy } from '../../src/lib/edit/check.js';

const IEL = 'D3B2A7';
const LLE = 'D3B490';
const fqn = (type, name) => triplet(0x02, type, 0x00, name);
const utf8 = (text) => new Uint8Array(Buffer.from(text, 'utf8'));
const offset = (n) => triplet(0x2d, uint(n, 4));
const doc = (name, ...content) => bytes(field(ID.BDT, bytes(ebcdic(name, 8), 0, 0, ccsid(500))), ...content, field(ID.EDT, ebcdic(name, 8)));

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
 * @returns {{id: string, flags: number, data: Uint8Array}[]} Fields.
 */
function fieldsOf(data) {
  const out = [];
  for (let at = 0; at + 9 <= data.length; ) {
    const next = at + 1 + ((data[at + 1] << 8) | data[at + 2]);
    out.push({ id: Buffer.from(data.subarray(at + 3, at + 6)).toString('hex').toUpperCase(), flags: data[at + 6], data: data.subarray(at + 9, next) });
    at = next;
  }
  return out;
}

const rows = async (ws, id) => (await ws.queryTleTable(id, { count: 100 })).rows;
const copyOf = async (ws, id) => new Uint8Array(await (await ws.buildCopy(id)).blob.arrayBuffer());
const lastTriplet = (d) => {
  let at = 0;
  let last = null;
  while (at < d.length && d[at] >= 2) {
    last = d.subarray(at, at + d[at]);
    at += d[at];
  }
  return Buffer.from(last).toString('hex');
};

/**
 * Sets one TLE of a row.
 * @param {object} ws Workspace.
 * @param {string} id File id.
 * @param {object} row Table row.
 * @param {string} name TLE name.
 * @param {string} value Value.
 * @returns {Promise<void>} Resolves when set.
 */
async function setCell(ws, id, row, name, value) {
  const [cell] = await ws.getTleCell(id, row.row, name);
  await ws.setTleValues(id, [{ id: cell.id, value }]);
}

/**
 * A segmented Begin field: its data split after 32,759 bytes.
 * @param {string} beginId Field id.
 * @param {Uint8Array} data Logical data.
 * @returns {Uint8Array} Two fields, the first with the segmentation flag.
 */
const split = (beginId, data) => bytes(field(beginId, data.slice(0, 32759), { segmented: true }), field(beginId, data.slice(32759)));
const many = (n) => Array.from({ length: n }, () => ccsid(500));

test('finding 1: a new TLE goes after all segments of a segmented page group start', async () => {
  const head = field(ID.BDT, bytes(ebcdic('DOC00001', 8), 0, 0, ccsid(500)));
  const index = bytes(field(ID.BDI, bytes(ebcdic('INDEX001', 8), ccsid(500))),
    field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), fqn(0x0d, ebcdic('GROUP001')), offset(head.length))),
    tle(ebcdic('KEY'), ebcdic('OLD')), field(ID.EDI, ebcdic('INDEX001', 8)));
  const data = bytes(index, head, split(ID.BNG, bytes(ebcdic('GROUP001'), ...many(5459))), page('PAGE0001'), field(ID.ENG, ebcdic('GROUP001')), field(ID.EDT, ebcdic('DOC00001', 8)));
  const { ws, id } = await open(data);
  const [row] = await rows(ws, id);
  assert.equal(row.ownerType, 'pageGroup', 'the IEL finds the group');
  await ws.addTle(id, { rows: [row.row] }, 'NEW', 'X');
  const prepared = await ws.prepareCopy(id);
  assert.deepEqual([prepared.problems, prepared.unsatisfiedRefs], [[], []]);
  const ids = fieldsOf(await copyOf(ws, id)).map((f) => f.id);
  const first = ids.indexOf(ID.BNG);
  assert.deepEqual(ids.slice(first, first + 3), [ID.BNG, ID.BNG, ID.TLE]);
});

test('finding 2: a segmented Begin Page is one page and gives its last X\'01\' to its TLEs', async () => {
  const pageData = bytes(ebcdic('PAGE0001'), ...many(5458), ccsid(1200));
  const data = doc('DOC00001', split(ID.BPG, pageData), environmentGroup(), tle(utf16be('KEY'), utf16be('OLD')), field(ID.EPG, ebcdic('PAGE0001')));
  const { ws, id } = await open(data);
  assert.equal(ws.listDocuments()[0].pageCount, 1);
  const [row] = await rows(ws, id);
  assert.equal(row.firstPage, 1);
  await setCell(ws, id, row, 'KEY', 'ABC');
  const t = fieldsOf(await copyOf(ws, id)).find((f) => f.id === ID.TLE);
  assert.equal(lastTriplet(t.data), '0a360000004100420043');
});

test('finding 3: names equal in bytes but not in text are different pages', async () => {
  const build = (cp, cpRef, names) => {
    // Pages named by FQN type X'01' in code page `cp`; the IEL names page 1; the index TLE names
    // page 2 in `cpRef`, with the same bytes as page 1's name.
    const bpg = (name) => field(ID.BPG, bytes(ebcdic('P', 8), ccsid(cp), fqn(0x01, name)));
    const p = (name, value) => bytes(bpg(name), environmentGroup(), tle(ebcdic('KEY'), ebcdic(value), { before: [ccsid(500)] }), field(ID.EPG, ebcdic('P', 8)));
    const head = field(ID.BDT, bytes(ebcdic('DOC00001', 8), 0, 0, ccsid(500)));
    const index = bytes(field(ID.BDI, bytes(ebcdic('INDEX001', 8), ccsid(500))),
      field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), ccsid(cp), fqn(0x87, names.iel), offset(head.length))),
      field(ID.TLE, bytes(fqn(0x0b, ebcdic('KEY')), triplet(0x36, 0, 0, ebcdic('REF')), ccsid(cpRef), fqn(0x87, names.ref))),
      field(ID.EDI, ebcdic('INDEX001', 8)));
    return bytes(index, head, p(names.page1, 'ONE'), p(names.page2, 'TWO'), field(ID.EDT, ebcdic('DOC00001', 8)));
  };
  const variants = {
    utf8: build(1208, 1208, { iel: utf8('ABC'), ref: utf8('ABC@'), page1: utf8('ABC'), page2: utf8('ABC@') }),
    ebcdic: build(500, 273, { iel: Uint8Array.of(0x4a), ref: Uint8Array.of(0x4a), page1: Uint8Array.of(0x4a), page2: Uint8Array.of(0x63) }),
  };
  for (const [name, data] of Object.entries(variants)) {
    const { ws, id } = await open(data);
    const r = await rows(ws, id);
    assert.deepEqual(r.map((x) => [x.firstPage, x.values.KEY]).sort(), [[1, 'ONE'], [2, 'REF; TWO']], name);
  }
});

test('finding 4: a link whose attribute group gives the code page is found', async () => {
  const groups = bytes(uint(3 + 6, 2), 0x01, ccsid(1200),
    uint(3 + 4 + 14, 2), 0x02, fqn(0x0c, utf16be('ELEMENT')),
    uint(3 + 4 + 16, 2), 0x03, fqn(0x87, utf16be('PAGE0002')));
  const lle = field(LLE, bytes(0x01, 0x00, groups));
  const data = doc('DOC00001', page('PAGE0001', tle(ebcdic('KEY'), ebcdic('V'), { extra: [fqn(0x0c, ebcdic('ELEMENT'))] }), lle), page('PAGE0002'));
  const { ws, id } = await open(data);
  await ws.deleteTleColumn(id, { rows: [(await rows(ws, id))[0].row] }, 'KEY');
  assert.deepEqual((await ws.prepareCopy(id)).unsatisfiedRefs.filter((x) => x.kind === 'link').map((x) => x.name), ['ELEMENT']);
});

test('finding 5: an explicit reference in another encoding finds the page by its name', async () => {
  const bpg = (name) => field(ID.BPG, bytes(ebcdic('P', 8), ccsid(1208), fqn(0x01, utf8(name))));
  const p = (name) => bytes(bpg(name), environmentGroup(), field(ID.EPG, ebcdic('P', 8)));
  const head = field(ID.BDT, bytes(ebcdic('DOC00001', 8), 0, 0, ccsid(500)));
  const index = bytes(field(ID.BDI, bytes(ebcdic('INDEX001', 8), ccsid(500))),
    field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), ccsid(1208), fqn(0x87, utf8('ABC')), offset(head.length))),
    field(ID.TLE, bytes(fqn(0x0b, ebcdic('KEY')), triplet(0x36, 0, 0, ebcdic('V')), ccsid(1200), fqn(0x87, utf16be('DEF')))),
    field(ID.EDI, ebcdic('INDEX001', 8)));
  const { ws, id } = await open(bytes(index, head, p('ABC'), p('DEF'), field(ID.EDT, ebcdic('DOC00001', 8))));
  const [row] = await rows(ws, id);
  assert.equal(row.firstPage, 2);
  await ws.addTle(id, { rows: [row.row] }, 'NEW', 'X');
});

test('finding 6: padding of an IEL is not read as an extent', async () => {
  const head = field(ID.BDT, bytes(ebcdic('DOC00001', 8), 0, 0, ccsid(500)));
  const p1 = page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD')));
  const iel = field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), fqn(0x87, ebcdic('PAGE0002')), offset(head.length + p1.length), 0x06, 0x57, 0, 0, 0, 1, 0x07));
  iel[6] |= 0x08; // the last seven bytes are padding
  const data = bytes(field(ID.BDI, bytes(ebcdic('INDEX001', 8), ccsid(500))), iel, field(ID.EDI, ebcdic('INDEX001', 8)),
    head, p1, page('PAGE0002'), field(ID.EDT, ebcdic('DOC00001', 8)));
  const { ws, id } = await open(data);
  await setCell(ws, id, (await rows(ws, id))[0], 'KEY', 'LONGER');
  assert.deepEqual((await ws.prepareCopy(id)).problems, []);
});

test('finding 7: a value before an X\'01\' keeps the code page in force before it', async () => {
  // No code page above the TLE (the document has no X'01'): the value takes the default (273).
  const data = bytes(field(ID.BDT, bytes(ebcdic('DOC00001', 8), 0, 0)), field(ID.BPG, ebcdic('PAGE0001', 8)), environmentGroup(),
    field(ID.TLE, bytes(triplet(0x36, 0, 0, ebcdic('OLD')), ccsid(1200), fqn(0x0b, utf16be('KEY')))), field(ID.EPG, ebcdic('PAGE0001', 8)),
    field(ID.EDT, ebcdic('DOC00001', 8)));
  const { ws, id } = await open(data);
  const [row] = await rows(ws, id);
  assert.equal(row.values.KEY, 'OLD');
  await setCell(ws, id, row, 'KEY', 'ABC');
  const t = fieldsOf(await copyOf(ws, id)).find((f) => f.id === ID.TLE);
  assert.ok(Buffer.from(t.data).toString('hex').startsWith('07360000c1c2c3'), 'EBCDIC, not UTF-16');
});

test('finding 8: a broken Unicode page reference in a rewritten index TLE is refused', async () => {
  const head = field(ID.BDT, bytes(ebcdic('DOC00001', 8), 0, 0, ccsid(500)));
  const data = bytes(field(ID.BDI, bytes(ebcdic('INDEX001', 8), ccsid(500))),
    field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), fqn(0x87, ebcdic('PAGE0001')), offset(head.length))),
    tle(ebcdic('KEY'), ebcdic('OLD')), field(ID.EDI, ebcdic('INDEX001', 8)), head, page('PAGE0001'), field(ID.EDT, ebcdic('DOC00001', 8)));
  const { ws, id } = await open(data);
  const file = ws.getFileRecord(id);
  const tleRow = [...Array(file.index.count).keys()].find((r) => file.index.id[r] === 0xd3a090);
  const bad = field(ID.TLE, bytes(fqn(0x0b, ebcdic('KEY')), triplet(0x36, 0, 0, ebcdic('NEW')), ccsid(1200), Uint8Array.of(7, 0x02, 0x87, 0x00, 0x00, 0x41, 0x00)));
  assert.deepEqual((await checkCopy(file, { rows: new Map([[tleRow, { op: 'replace', bytes: bad }]]), inserts: new Map() })).map((p) => p.reason), ['encoding']);
});

test('finding 9: Shift-JIS half-width katakana are written', async () => {
  const data = doc('DOC00001', page('PAGE0001', field(ID.TLE, bytes(fqn(0x0b, ebcdic('KEY')), ccsid(943), triplet(0x36, 0, 0, 0xb1, 0x41)))));
  const { ws, id } = await open(data);
  const [row] = await rows(ws, id);
  await setCell(ws, id, row, 'KEY', 'ｱB');
  const t = fieldsOf(await copyOf(ws, id)).find((f) => f.id === ID.TLE);
  assert.equal(lastTriplet(t.data), '06360000b142');
});

test('finding 10: an edited value is shown like one read from the file', async () => {
  const data = doc('DOC00001', page('PAGE0001', field(ID.TLE, bytes(fqn(0x0b, ebcdic('KEY')), ccsid(1208), triplet(0x36, 0, 0, utf8('X'))))));
  const { ws, id } = await open(data);
  await setCell(ws, id, (await rows(ws, id))[0], 'KEY', 'A\r\nB');
  assert.equal((await rows(ws, id))[0].values.KEY, 'A··B', 'in the session');
  const copy = await copyOf(ws, id);
  assert.equal(lastTriplet(fieldsOf(copy).find((f) => f.id === ID.TLE).data), '08360000410d0a42', 'CR LF in the copy');
  const again = await open(copy);
  assert.equal((await rows(again.ws, again.id))[0].values.KEY, 'A··B', 'after reading the copy');
});

test('finding 11: ids are canonical, and a deleted TLE of the file cannot be set by its id', async () => {
  const { ws, id } = await open(doc('DOC00001', page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD')))));
  await assert.rejects(ws.setTleValues(id, [{ id: 't0', value: 'A' }, { id: 't00', value: 'Z' }]), (e) => e.reason === 'unknownTle');
  const row = (await rows(ws, id))[0].row;
  await ws.setTleValues(id, [{ id: 't0', value: null }]);
  await ws.setTleColumn(id, { rows: [row] }, 'KEY', 'NEW');
  await assert.rejects(ws.setTleValues(id, [{ id: 't0', value: 'OLD2' }]), (e) => e.reason === 'unknownTle');
});

test('finding 12: a link in another document is not affected', async () => {
  const withName = (value) => tle(ebcdic('KEY'), ebcdic(value), { extra: [fqn(0x0c, ebcdic('ELEMENT'))] });
  const lle = field(LLE, bytes(0x01, 0x00, uint(3 + 11, 2), 0x02, fqn(0x0c, ebcdic('ELEMENT')), uint(3 + 12, 2), 0x03, fqn(0x87, ebcdic('PAGE0002'))));
  const data = bytes(doc('DOC00001', page('PAGE0001', withName('A'))), doc('DOC00002', page('PAGE0002', withName('B'), lle)));
  const { ws, id } = await open(data);
  const first = (await rows(ws, id)).find((r) => r.values.KEY === 'A');
  await ws.deleteTleColumn(id, { rows: [first.row] }, 'KEY');
  assert.deepEqual((await ws.prepareCopy(id)).unsatisfiedRefs.filter((x) => x.kind === 'link'), []);
});
