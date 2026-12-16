/**
 * The findings of the test report on 3.0.0-beta.12 (F-01 … F-10) and of its re-review (01 … 07),
 * each as the behaviour the copy must have now.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import {
  bytes, field, uint, ebcdic, triplet, group, page, documentOf, pageGroup, resourceGroup, resource,
  withSeparators, listFields, ID,
} from '../helpers/afp-builder.js';
import { tle, metadataObject } from '../helpers/fixture-meta.js';
import { encodeWithFont, textPieces, splitText, setText } from '../../src/lib/edit/text-edit.js';
import { emptiedResourceGroups } from '../../src/lib/edit/remove.js';
import { unicodeBytes, splitUtf8, splitUtf16 } from '../../src/lib/render/fonts.js';
import { fieldData } from '../../src/lib/modca/access.js';

const IPO = 'D3AFD8';
const IPS = 'D3AF5F';
const IPG = 'D3AFAF';
const IEL = 'D3B2A7';
const NOP = 'D3EEEE';
const PTX = 'D3EE9B';
const IMM = 'D3ABCC';

/**
 * Opens AFP bytes with edit mode on.
 * @param {Uint8Array} data File.
 * @returns {Promise<{ws: object, id: string, save: (o?: object) => Promise<Uint8Array>}>} Workspace, file id, copy.
 */
async function open(data) {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, 'a.afp')], 'file');
  ws.startEdit(f.id);
  const save = async (o) => new Uint8Array(await (await ws.buildCopy(f.id, o)).blob.arrayBuffer());
  return { ws, id: f.id, save };
}

const ids = (data) => listFields(data).map((f) => f.id);
const count = (data, id) => ids(data).filter((x) => x === id).length;
const trn = (text) => bytes(0x2b, 0xd3, text.length + 2, 0xda, ebcdic(text));
/** A single-byte font handle for setText: EBCDIC through the builder. */
const font = { encode: (ch) => ebcdic(ch)[0], split: (b) => [...b].map((code) => ({ code, length: 1 })), descriptor: { name: 'T' } };

test('F-01: Unicode fonts write UTF-8 or UTF-16BE with surrogate pairs and refuse characters without a glyph', () => {
  const all = () => true;
  assert.deepEqual([...unicodeBytes('ä', true, all)], [0xc3, 0xa4]);
  assert.deepEqual([...unicodeBytes('€', true, all)], [0xe2, 0x82, 0xac]);
  assert.deepEqual([...unicodeBytes('😀', false, all)], [0xd8, 0x3d, 0xde, 0x00]);
  assert.equal(unicodeBytes('X', true, (cp) => cp !== 0x58), null);
  const utf8 = { encodeBytes: (ch) => unicodeBytes(ch, true, (cp) => cp !== 0x2603), split: splitUtf8 };
  const bytesOf = encodeWithFont(utf8, 'März 10€');
  assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(bytesOf), 'März 10€');
  assert.throws(() => encodeWithFont(utf8, 'a☃'), (e) => e.code === 'notEncodable' && e.char === '☃');
  const utf16 = { encodeBytes: (ch) => unicodeBytes(ch, false, all), split: splitUtf16 };
  assert.deepEqual(splitUtf16(encodeWithFont(utf16, 'A😀')).map((c) => c.code), [0x41, 0x1f600]);
});

test('F-04: UCT data is skipped as one piece; splitting never cuts a UCT or a multi-byte character', () => {
  // UCT with 4 bytes of data (holding X'2BD3'), then a TRN.
  const uct = bytes(0x2b, 0xd3, 0x06, 0x6a, 0x00, 0x00, uint(4, 2), 0x2b, 0xd3, 0x00, 0x41);
  const d = bytes(uct, trn('ABC'));
  const pieces = textPieces(d);
  assert.equal(pieces.filter((p) => p.kind === 'trn').length, 1);
  assert.ok(pieces.some((p) => p.kind === 'other' && p.end === uct.length));
  // A UCT with 10 bytes of data and room for 12: no cut inside it.
  const long = bytes(0x2b, 0xd3, 0x06, 0x6a, 0x00, 0x00, uint(10, 2), new Uint8Array(10).fill(0x41), trn('AB'));
  assert.throws(() => splitText(long, 12), (e) => e.code === 'tooLong');
  // Free-standing UTF-8 "äöü": parts end on whole characters.
  const parts = splitText(new TextEncoder().encode('äöü'), 3);
  assert.deepEqual(parts.map((p) => new TextDecoder('utf-8', { fatal: true }).decode(p)), ['ä', 'ö', 'ü']);
});

/** A page with a segmented IPO and a segmented PTX. */
function segmented() {
  const ipo = bytes(ebcdic('O1OVL001', 8), uint(0, 3), uint(0, 3), uint(0, 2), uint(0, 2));
  const text = bytes(trn('HELLO'), trn('WORLD'));
  return documentOf('DOC00001', page('PAGE0001',
    field(IPO, ipo.subarray(0, 8), { segmented: true }), field(IPO, ipo.subarray(8)),
    group(ID.BPT, 'TXT1', field(PTX, text.subarray(0, 9), { segmented: true }), field(PTX, text.subarray(9)))));
}

test('F-02: a segmented include or text field is deleted and deactivated with all its segments', async () => {
  let x = await open(segmented());
  const elements = (await x.ws.getPageContent(x.id, 1)).elements;
  const ipo = elements.find((e) => e.type !== 'text');
  assert.equal(ipo.to, ipo.from + 1, 'both segments');
  await x.ws.deleteContent(x.id, 1, [ipo.id]);
  assert.equal(count(await x.save(), IPO), 0);
  x = await open(segmented());
  await x.ws.deactivateContent(x.id, 1, [ipo.id]);
  const copy = await x.save();
  assert.equal(count(copy, IPO), 0);
  // F-06: the NOPs stand alone.
  for (const f of listFields(copy).filter((f) => f.id === NOP)) assert.equal(copy[f.offset + 6] & 0x20, 0);
});

test('F-06: deactivating keeps the padding between fields, so every other byte stays where it was', async () => {
  const data = withSeparators(documentOf('DOC00001', page('PAGE0001', field(IPS, bytes(ebcdic('S1SEG001', 8), uint(0, 3), uint(0, 3))))), new Uint8Array(10).fill(0x40));
  const x = await open(data);
  const [ips] = (await x.ws.getPageContent(x.id, 1)).elements;
  await x.ws.deactivateContent(x.id, 1, [ips.id]);
  const copy = await x.save();
  assert.equal(copy.length, data.length);
  const at = x.ws.getFileRecord(x.id).index.offset[ips.id];
  assert.deepEqual([...copy.subarray(at + 3, at + 6)], [0xd3, 0xee, 0xee]);
  const end = at + x.ws.getFileRecord(x.id).index.length[ips.id];
  assert.deepEqual([...copy.subarray(end, end + 10)], new Array(10).fill(0x40), 'the padding after it stays');
});

/**
 * A page with a text object of two PTX fields; the first one nearly full.
 * @returns {Uint8Array} File.
 */
function nearlyFull() {
  const chain = trn('ABCDE');
  const ptx = new Uint8Array(chain.length * 3600);
  for (let k = 0; k < 3600; k++) ptx.set(chain, k * chain.length);
  return documentOf('DOC00001', page('PAGE0001', group(ID.BPT, 'TXT1', field(PTX, ptx), field(PTX, trn('LAST')))));
}

/**
 * Lengthens the last TRN of the first PTX so that it is split.
 * @param {object} x Open file.
 * @returns {Promise<number>} The PTX row.
 */
async function split(x) {
  const file = x.ws.getFileRecord(x.id);
  const row = [...file.index.id].findIndex((v) => v === 0xd3ee9b);
  const d = await fieldData(file, row);
  const last = textPieces(d).filter((p) => p.kind === 'trn').at(-1);
  await setText({ file, session: x.ws.editSessions.get(x.id) }, { field: row, start: last.start, end: last.end }, 'X'.repeat(600), font, 'long');
  return row;
}

test('F-03: the parts a text correction split off go when its text object or PTX is deleted or deactivated', async () => {
  let x = await open(nearlyFull());
  await split(x);
  assert.equal(count(await x.save(), PTX), 3);
  let text = (await x.ws.getPageContent(x.id, 1)).elements.find((e) => e.type === 'text');
  await x.ws.deactivateContent(x.id, 1, [text.id]);
  assert.equal(count(await x.save(), PTX), 0, 'no active PTX between the NOPs');
  x = await open(nearlyFull());
  const row = await split(x);
  await x.ws.deleteContent(x.id, 1, [row]);
  assert.equal(count(await x.save(), PTX), 1, 'only the second PTX of the object');
  // Deactivated text is not written again.
  x = await open(nearlyFull());
  text = (await x.ws.getPageContent(x.id, 1)).elements.find((e) => e.id === row);
  await x.ws.deactivateContent(x.id, 1, [row]);
  await assert.rejects(split(x), (e) => e.reason === 'contentGone');
});

test('F-05: a document index before a removed document goes with it; index TLEs of removed pages leave the index', async () => {
  const iel = (name) => field(IEL, triplet(0x02, 0x87, 0x00, ebcdic(name, 8)));
  const indexTle = (name, value) => tle(ebcdic('KEY'), ebcdic(value), { extra: [triplet(0x02, 0x87, 0x00, ebcdic(name, 8))] });
  let x = await open(bytes(group(ID.BDI, 'DOC00001', iel('PAGE0001'), indexTle('PAGE0001', 'SECRET')),
    documentOf('DOC00001', page('PAGE0001')), documentOf('DOC00002', page('PAGE0002'))));
  await x.ws.removeDocuments(x.id, [1]);
  let copy = await x.save();
  assert.deepEqual(ids(copy).slice(0, 2), [ID.BDT, ID.BPG]);
  x = await open(bytes(group(ID.BDI, 'DOC00001', iel('PAGE0001'), indexTle('PAGE0001', 'GONE'), iel('PAGE0002'), indexTle('PAGE0002', 'STAYS')),
    documentOf('DOC00001', page('PAGE0001'), page('PAGE0002'))));
  await x.ws.removePages(x.id, [1]);
  copy = await x.save();
  assert.equal(count(copy, IEL), 1);
  assert.equal(count(copy, ID.TLE), 1);
  assert.ok(!Buffer.from(copy).includes(Buffer.from(ebcdic('GONE'))));
});

test('F-07: a font linked through the Begin Resource of a used font is not offered', async () => {
  const linked = triplet(0x02, 0x7e, 0x00, ebcdic('S1LINKED', 8));
  const base = bytes(field(ID.BRS, bytes(ebcdic('S1BASE01', 8), 0, 0, triplet(0x21, 0x5f, new Uint8Array(7)), linked)), group('D3A85F', 'S1BASE01'), field(ID.ERS, ebcdic('S1BASE01', 8)));
  const ips = (name) => field(IPS, bytes(ebcdic(name, 8), uint(0, 3), uint(0, 3)));
  const x = await open(bytes(resourceGroup(base, resource('S1LINKED', 0x5f, group('D3A85F', 'S1LINKED'))),
    documentOf('DOC00001', page('PAGE0001', ips('S1LINKED')), page('PAGE0002', ips('S1BASE01')))));
  await x.ws.removePages(x.id, [1]);
  assert.deepEqual((await x.ws.prepareCopy(x.id)).orphanResources, []);
});

/**
 * An AFPT Metadata Object in a page group, then pages.
 * @param {string} tags AFPTag elements.
 * @param {{pad?: number, segmented?: boolean}} [o] Comment length; split the data over a segmented OCD.
 * @param {...Uint8Array} pages Pages.
 * @returns {Uint8Array} File.
 */
function tagged(tags, o, ...pages) {
  const xml = `<DocumentObjectModel xmlns="https://www.afpconsortium.org/schemas/metadata/metadata-2/1.0" version="1.0" method="Index">${o.pad ? `<!--${'x'.repeat(o.pad)}-->` : ''}<DOMNode did="1"><SemanticProperties><NodeType>P</NodeType></SemanticProperties>${tags}</DOMNode></DocumentObjectModel>`;
  const mo = metadataObject(xml, { format: 'AFPT' });
  const oid = triplet(0x10, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x06, 0x07, 0x2b, 0x12, 0x00, 0x04, 0x01, 0x01, 67, ...Array(7).fill(0));
  const parts = [];
  for (let k = 0; k < mo.length; k += 30000) parts.push(field(ID.OCD, mo.subarray(k, k + 30000), { segmented: o.segmented && k + 30000 < mo.length }));
  return documentOf('DOC00001', pageGroup('GROUP001', bytes(field(ID.BOC, bytes(ebcdic('MO000001', 8), oid)), ...parts, field(ID.EOC, ebcdic('MO000001', 8))), ...pages));
}

test('F-08: a re-split Metadata Object whose first OCD was segmented saves; an EndIndex covers the parts of a split PTX', async () => {
  const body = (n) => group(ID.BPT, `TXT${n}`, field(PTX, trn('A')));
  let x = await open(tagged('<AFPTag tid="1" page="3"><BeginIndex AFPId="BPT" count="1"/><EndIndex AFPId="EPT" count="1"/></AFPTag>', { pad: 40000, segmented: true },
    page('PAGE0001'), page('PAGE0002'), page('PAGE0003', body(1))));
  await x.ws.removePages(x.id, [1]);
  const prep = await x.ws.prepareCopy(x.id);
  assert.deepEqual(prep.problems, []);
  assert.equal(prep.taggingUpdates, 1);
  x = await open(tagged('<AFPTag tid="1" page="1"><BeginIndex AFPId="PTX" count="1"/><EndIndex AFPId="PTX" count="1"/></AFPTag>', {}, page('PAGE0001', group(ID.BPT, 'TXT1', field(PTX, nearlyFullText())))));
  await split(x);
  assert.equal((await x.ws.prepareCopy(x.id)).taggingUpdates, 1, 'the EndIndex counts the split-off PTX');
});

/** @returns {Uint8Array} PTX data of 3,600 chains. */
function nearlyFullText() {
  const chain = trn('ABCDE');
  const ptx = new Uint8Array(chain.length * 3600);
  for (let k = 0; k < 3600; k++) ptx.set(chain, k * chain.length);
  return ptx;
}

test('F-09: a NOP at the start of the first document does not go into a document of a resource group', async () => {
  const x = await open(bytes(resourceGroup(resource('DOCRES01', 0xa8, documentOf('DOCRES01', page('PAGE0009')))), documentOf('REALDOC1', page('PAGE0001'))));
  await x.ws.addNop(x.id, { documentStart: null }, 'HELLO', 'ebcdic-273');
  const list = ids(await x.save());
  assert.ok(list.indexOf(NOP) > list.lastIndexOf(ID.BRG.replace('A8', 'A9')));
});

test('F-10: a page and the page whose Include Page names it go together; a segmented emptied resource group goes', async () => {
  const ipg = field(IPG, bytes(ebcdic('PAGE0002', 8), uint(0, 3), uint(0, 3), uint(0, 2), uint(0, 2), uint(0, 2), 0x00));
  const x = await open(documentOf('DOC00001', page('PAGE0001', ipg), page('PAGE0002'), page('PAGE0003')));
  assert.equal((await x.ws.removePages(x.id, [1, 2])).touched, 2);
  const brg = bytes(field(ID.BRG, ebcdic('RES', 3), { segmented: true }), field(ID.BRG, ebcdic('GRP', 3)));
  const data = bytes(brg, resource('S1SEG001', 0x5f, group('D3A85F', 'S1SEG001')), field('D3A9C6'), documentOf('DOC00001', page('PAGE0001')));
  const y = await open(data);
  const file = y.ws.getFileRecord(y.id);
  const brs = [...file.index.id].indexOf(0xd3a8ce);
  assert.deepEqual(emptiedResourceGroups(file, [[brs, file.index.end[brs]]]), [[0, file.index.end[0]]]);
});

test('re-review 01: removing a document after some of its pages still keeps the last page', async () => {
  for (let n = 2; n <= 4; n++) {
    for (let mask = 0; mask < (1 << n) - 1; mask++) {
      const pages = Array.from({ length: n }, (_, i) => page(`PAGE000${i + 1}`));
      const x = await open(bytes(documentOf('DOC00001', ...pages), documentOf('DOC00002', page('KEEP0001'))));
      const prior = pages.map((_, i) => i + 1).filter((i) => mask & (1 << (i - 1)));
      if (prior.length) await x.ws.removePages(x.id, prior);
      await x.ws.removeDocuments(x.id, [1]);
      assert.equal(x.ws.getRemoved(x.id).pages.length, n);
      await assert.rejects(x.ws.removePages(x.id, [n + 1]), (e) => e.reason === 'lastPage');
    }
  }
});

test('re-review 02: a TLE added to a page group that goes leaves with it, also before a kept IMM', async () => {
  for (const before of [true, false]) {
    const x = await open(documentOf('DOC00001', pageGroup('GROUP001', tle(ebcdic('OLD'), ebcdic('A')), field(IMM, ebcdic('MAP00001')), page('PAGE0001')), page('PAGE0002')));
    const add = () => x.ws.addTle(x.id, { rows: [0] }, 'NEW', 'X');
    if (before) await add();
    await x.ws.removePages(x.id, [1]);
    if (!before) await assert.rejects(add(), (e) => e.reason === 'removedPlace');
    const copy = await x.save();
    assert.equal(count(copy, IMM), 1);
    assert.equal(count(copy, ID.TLE), 0);
  }
});

test('re-review 03: a count written as a character reference is replaced, not doubled', async () => {
  const body = (n) => group(ID.BPT, `TXT${n}`, field(PTX, trn('A')));
  const x = await open(tagged('<AFPTag tid="1" page="2"><BeginIndex AFPId="BPT" count="&#51;"/><EndIndex AFPId="EPT" count="1"/></AFPTag>', {},
    page('PAGE0001'), page('PAGE0002', body(1), body(2), body(3))));
  await x.ws.deleteContent(x.id, 2, [(await x.ws.getPageContent(x.id, 2)).elements[0].id]);
  const xml = Buffer.from(await x.save()).toString('latin1').match(/<BeginIndex[^>]*>/)[0];
  assert.equal(xml, '<BeginIndex AFPId="BPT" count="2"/>');
});

test('re-review 04: an index entry outside the document stays; one whose offset points elsewhere stays and is listed', async () => {
  for (const [offset, kept] of [[0xffffffff, true], [17, false], [18, true]]) {
    const iel = field(IEL, bytes(triplet(0x02, 0xca, 0x00, ebcdic('ITEM0001', 8)), triplet(0x02, 0x87, 0x00, ebcdic('PAGE0001', 8)), triplet(0x2d, uint(offset, 4))));
    const x = await open(bytes(group(ID.BDI, 'DOC00001', iel), documentOf('DOC00001', page('PAGE0001'), page('PAGE0002'))));
    await x.ws.removePages(x.id, [1]);
    const prep = await x.ws.prepareCopy(x.id);
    assert.equal(count(await x.save(), IEL), kept ? 1 : 0, `offset ${offset}`);
    if (offset === 18) assert.ok(prep.unsatisfiedRefs.some((r) => r.kind === 'indexEntry'));
  }
});

test('re-review 05: a kept resource keeps the resources it refers to', async () => {
  const ips = field(IPS, bytes(ebcdic('S1INOVL', 8), new Uint8Array(6)));
  const ipo = field(IPO, bytes(ebcdic('O1ONLY2', 8), new Uint8Array(10)));
  const rg = resourceGroup(resource('S1INOVL', 0x5f, group('D3A85F', 'S1INOVL')), resource('O1ONLY2', 0xdf, group('D3A8DF', 'O1ONLY2', ips)));
  for (const use of [ips, ipo]) {
    const x = await open(bytes(rg, documentOf('DOC00001', page('PAGE0001'), page('PAGE0002', use))));
    await x.ws.removePages(x.id, [2]);
    const offered = (await x.ws.prepareCopy(x.id)).orphanResources;
    const chosen = offered.filter((o) => o.name === 'S1INOVL').map((o) => o.id);
    assert.equal(count(await x.save({ removeResources: chosen }), 'D3A85F'), 1, 'the segment stays');
  }
});

test('re-review 06: a page of the main document is not held by an Include Page of a resource document with the same names', async () => {
  const ipg = bytes(ebcdic('PAGE0002', 8), new Uint8Array(8), 128, triplet(0x02, 0x83, 0x00, ebcdic('DOC00001', 8)));
  const resources = resourceGroup(resource('DOC00001', 0xa8, documentOf('DOC00001', page('PAGE0002'))));
  const main = bytes(field(ID.BDT, bytes(ebcdic('DOC00001', 8), 0, 0, triplet(0x02, 0x01, 0x00, ebcdic('FULLDOC')))),
    page('PAGE0001', field(IPG, ipg)), page('PAGE0002'), field('D3A9A8'));
  const x = await open(bytes(resources, main));
  const n = x.ws.getFileRecord(x.id).index.pages.length;
  assert.equal((await x.ws.removePages(x.id, [n])).touched, 1);
});

test('re-review 07: a link removed with its page raises no warning', async () => {
  const src = triplet(0x02, 0x0c, 0x00, ebcdic('ELEMENT'));
  const target = triplet(0x02, 0x87, 0x00, ebcdic('PAGE0001'));
  const link = field('D3B490', bytes(1, 0, uint(src.length + 3, 2), 2, src, uint(target.length + 3, 2), 3, target));
  const x = await open(documentOf('DOC00001', page('PAGE0001'), page('PAGE0002', tle(ebcdic('KEY'), ebcdic('A'), { extra: [src] }), link)));
  await x.ws.removePages(x.id, [2]);
  assert.ok(!(await x.ws.prepareCopy(x.id)).unsatisfiedRefs.some((r) => r.kind === 'link'));
});
