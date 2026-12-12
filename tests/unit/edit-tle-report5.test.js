/**
 * The findings of the fifth TLE test report (docs/feature-afp-editor-TLE-Pruefbericht-2.0.1.md,
 * on 2.0.1; tasks T147–T155) as tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, field, page, uint, ebcdic, triplet, group, resource, environmentGroup, ID } from '../helpers/afp-builder.js';
import { ccsid, tle } from '../helpers/fixture-meta.js';

const IEL = 'D3B2A7';
const LLE = 'D3B490';
const IPG = 'D3AFAF';
const fqn = (type, name) => triplet(0x02, type, 0x00, name);
const utf8 = (text) => new Uint8Array(Buffer.from(text, 'utf8'));
const DOC = ebcdic('DOC00001');
const start = field(ID.BDT, bytes(DOC, 0, 0, ccsid(500)));
const end = field(ID.EDT, DOC);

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
const index = (...items) => bytes(field(ID.BDI, bytes(ebcdic('INDEX001'), ccsid(500), fqn(0x83, DOC))), ...items, field(ID.EDI, ebcdic('INDEX001')));
const iel = (type, name, offset, size = 4) => field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), fqn(type, name), triplet(0x2d, uint(offset, 4), ...(size === 8 ? [uint(0, 4)] : []))));

test('finding 1: a page group nested after a segmented one keeps its own code page for new TLEs', async () => {
  const outer = ebcdic('OUTER001');
  const data = bytes(outer, ...Array.from({ length: 5459 }, () => ccsid(500)));
  const split = bytes(field(ID.BNG, data.slice(0, 32759), { segmented: true }), field(ID.BNG, data.slice(32759)));
  const inner = field(ID.BNG, bytes(ebcdic('GROUP001'), ccsid(500), ccsid(1200)));
  const pg = bytes(field(ID.BPG, bytes(ebcdic('PAGE0001'), ccsid(500))), page('PAGE0001').slice(17));
  const file = bytes(index(iel(0x0d, ebcdic('GROUP001'), start.length + split.length), tle(ebcdic('KEY'), ebcdic('OLD'))),
    start, split, inner, pg, field(ID.ENG, ebcdic('GROUP001')), field(ID.ENG, outer), end);
  const { ws, id } = await open(file);
  await ws.addTle(id, { rows: [0] }, 'NEW', 'X');
  const copy = await copyOf(ws, id);
  const added = fieldsOf(copy).filter((f) => f.id === ID.TLE)[1];
  assert.equal(Buffer.from(added.data).toString('hex'), '0601000001f407020b00d5c5e605360000e7');
  const again = await open(copy);
  assert.ok((await rows(again.ws, again.id)).some((r) => r.values.NEW === 'X'));
});

test('finding 2: an index entry pointing to an Include Page follows it', async () => {
  const saved = ebcdic('RESOURCE');
  const res = group(ID.BRG, 'RESGROUP', resource('RESOURCE', 0xa8, bytes(field(ID.BDT, bytes(saved, 0, 0, ccsid(500))), page('INCLUDE1'), field(ID.EDT, saved))));
  const first = page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD')));
  const ipg = field(IPG, bytes(ebcdic('INCLUDE1'), new Uint8Array(8), 0x80, fqn(0x83, saved)));
  for (const inGroup of [false, true]) {
    for (const size of [4, 8]) {
      const groupStart = field(ID.BNG, ebcdic('GROUP001', 8));
      const before = inGroup ? start.length + groupStart.length + first.length : start.length + first.length;
      const body = inGroup ? bytes(groupStart, first, ipg, field(ID.ENG, ebcdic('GROUP001', 8))) : bytes(first, ipg);
      const { ws, id } = await open(bytes(res, index(iel(0x87, ebcdic('INCLUDE1'), before, size)), start, body, end));
      await ws.setTleValues(id, [{ id: 't0', value: 'LONGER' }]);
      const prepared = await ws.prepareCopy(id);
      assert.deepEqual([prepared.problems, prepared.unsatisfiedRefs], [[], []], `group ${inGroup}, ${size} bytes`);
      const out = fieldsOf(await copyOf(ws, id));
      const bdt = out.filter((f) => f.id === ID.BDT).at(-1).offset;
      const target = out.find((f) => f.id === IPG).offset - bdt;
      const d = out.find((f) => f.id === IEL).data;
      const at = d.indexOf(0x2d) - 1;
      assert.equal(Buffer.from(d).readUInt32BE(at + 2), target, `group ${inGroup}, ${size} bytes`);
    }
  }
});

test('finding 3: a replacing page name is read in the code page in force before it', async () => {
  const bpg = (name) => field(ID.BPG, bytes(ebcdic('P', 8), ccsid(500), ccsid(273), fqn(0x01, name), ccsid(500)));
  const p = (name, value) => bytes(bpg(name), environmentGroup(), tle(ebcdic('KEY'), ebcdic(value)), field(ID.EPG, ebcdic('P', 8)));
  const first = page('PAGE0001', tle(ebcdic('KEY'), ebcdic('ONE')));
  const data = bytes(index(iel(0x87, ebcdic('PAGE0001'), start.length),
    field(ID.TLE, bytes(fqn(0x0b, ebcdic('KEY')), triplet(0x36, 0, 0, ebcdic('REF')), fqn(0x87, Uint8Array.of(0x4a))))),
  start, first, p(Uint8Array.of(0x4a), 'REAL'), p(Uint8Array.of(0x63), 'RIGHT'), end);
  const { ws, id } = await open(data);
  const r = await rows(ws, id);
  // X'4A' under 500 is "["; page 3's name X'63' under 273 is "[" too, page 2's X'4A' under 273 is "Ä".
  assert.equal(r.find((x) => x.firstPage === 3)?.values.KEY, 'REF; RIGHT');
  assert.equal(r.find((x) => x.firstPage === 2)?.values.KEY, 'REAL');
});

test('finding 4: full names that differ in a trailing blank are different pages', async () => {
  const bpg = (name) => field(ID.BPG, bytes(ebcdic('P', 8), ccsid(1208), fqn(0x01, utf8(name)), ccsid(500)));
  const p = (name, value) => bytes(bpg(name), environmentGroup(), tle(ebcdic('KEY'), ebcdic(value)), field(ID.EPG, ebcdic('P', 8)));
  const a = p('ABC', 'ONE');
  const data = bytes(index(field(IEL, bytes(fqn(0xca, ebcdic('IEL1')), ccsid(1208), fqn(0x87, utf8('ABC')), triplet(0x2d, uint(start.length, 4)))),
    field(ID.TLE, bytes(fqn(0x0b, ebcdic('KEY')), triplet(0x36, 0, 0, ebcdic('REF')), ccsid(1208), fqn(0x87, utf8('ABC '))))),
  start, a, p('ABC ', 'TWO'), end);
  const { ws, id } = await open(data);
  const r = await rows(ws, id);
  assert.deepEqual(r.map((x) => [x.firstPage, x.values.KEY]).sort(), [[1, 'ONE'], [2, 'REF; TWO']]);
});

/**
 * A link whose target group names a document, a page and a process.
 * @param {string|null} doc Document name, or null for none.
 * @param {string} pageName Page name.
 * @param {number} [fill] Extra X'01' triplets in the target group (to make the LLE long).
 * @returns {Uint8Array} The LLE (two segments when long).
 */
function link(doc, pageName, fill = 0) {
  const target = bytes(...Array.from({ length: fill }, () => ccsid(500)), ...(doc ? [fqn(0x83, ebcdic(doc))] : []), fqn(0x87, ebcdic(pageName)), fqn(0x0c, ebcdic('ELEMENT')));
  const source = fqn(0x87, ebcdic('PAGE0001'));
  const data = bytes(0x01, 0x00, uint(3 + source.length, 2), 0x02, source, uint(3 + target.length, 2), 0x03, target);
  return data.length <= 32759 ? field(LLE, data) : bytes(field(LLE, data.slice(0, 32759), { segmented: true }), field(LLE, data.slice(32759)));
}

const withProcess = (value) => tle(ebcdic('KEY'), ebcdic(value), { extra: [fqn(0x0c, ebcdic('ELEMENT'))] });

test('finding 5: a link naming another document is checked against that document', async () => {
  const doc2 = ebcdic('DOC00002');
  const data = bytes(start, page('PAGE0001', link('DOC00002', 'PAGE0001')), end,
    field(ID.BDT, bytes(doc2, 0, 0, ccsid(500))), page('PAGE0001', withProcess('A')), field(ID.EDT, doc2));
  const { ws, id } = await open(data);
  await ws.deleteTleColumn(id, { rows: [(await rows(ws, id))[0].row] }, 'KEY');
  assert.deepEqual((await ws.prepareCopy(id)).unsatisfiedRefs.filter((x) => x.kind === 'link').map((x) => x.name), ['ELEMENT']);
});

test('finding 6: a segmented link is read as one field', async () => {
  const data = bytes(start, page('PAGE0001', withProcess('A')), page('PAGE0002', link(null, 'PAGE0001', 5455)), end);
  const { ws, id } = await open(data);
  await ws.deleteTleColumn(id, { rows: [(await rows(ws, id))[0].row] }, 'KEY');
  assert.deepEqual((await ws.prepareCopy(id)).unsatisfiedRefs.filter((x) => x.kind === 'link').map((x) => x.name), ['ELEMENT']);
});

test('finding 7: the cell dialog keeps literal symbols and line breaks', () => {
  // The two helpers of the TLE browser (the view needs a browser; the helpers are plain code).
  const source = readFileSync(new URL('../../src/viewer/views/tle-browser.js', import.meta.url), 'utf8');
  const showBreaks = eval(source.match(/const showBreaks = ([^\n]+);/)[1]);
  const readBreaks = eval(source.match(/const readBreaks = ([^\n]+);/)[1]);
  const value = 'A␍␊B\r\nC\\x';
  const shown = showBreaks(value);
  assert.equal(readBreaks(shown), value);
  assert.equal(readBreaks(`${shown.slice(0, -1)}y`), 'A␍␊B\r\nC\\y');
  assert.equal(showBreaks('plain \\ text'), 'plain \\ text', 'values without line breaks are shown as they are');
});

test('finding 8: deleting a process of the same name on another page gives no link warning', async () => {
  const data = bytes(start, page('PAGE0001', withProcess('A')), page('PAGE0002', withProcess('B'), link(null, 'PAGE0002')), end);
  const { ws, id } = await open(data);
  const first = (await rows(ws, id)).find((r) => r.values.KEY === 'A');
  await ws.deleteTleColumn(id, { rows: [first.row] }, 'KEY');
  assert.deepEqual((await ws.prepareCopy(id)).unsatisfiedRefs.filter((x) => x.kind === 'link'), []);
});

test('finding 9: two additions of the same name at once give one TLE', async () => {
  const { ws, id } = await open(bytes(start, page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD'))), end));
  const results = await Promise.allSettled([ws.addTle(id, { rows: [0] }, 'SAME', '1'), ws.addTle(id, { rows: [0] }, 'SAME', '2')]);
  assert.deepEqual(results.map((x) => x.status), ['fulfilled', 'rejected']);
  assert.equal(results[1].reason.reason, 'nameExists');
  assert.equal(fieldsOf(await copyOf(ws, id)).filter((f) => f.id === ID.TLE).length, 2);
});

test('finding 10: deleting an added TLE follows the code page rule', async () => {
  const { ws, id } = await open(bytes(start, page('PAGE0001', tle(ebcdic('KEY'), ebcdic('OLD'))), end));
  await ws.addTle(id, { rows: [0] }, 'NEW', 'X');
  const [cell] = await ws.getTleCell(id, 0, 'NEW');
  ws.setCodePageOverride('tle', 'utf-16be');
  await assert.rejects(ws.setTleValues(id, [{ id: cell.id, value: null }]), (e) => e.reason === 'codePageChoice');
});
