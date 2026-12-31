/**
 * The findings of the test report on 3.0.0-beta.18 (F-01 … F-16) and of its re-check (01 … 08),
 * each as the behaviour the copy must have now.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, field, uint, ebcdic, page, documentOf, pageGroup, listFields, nop, ID } from '../helpers/afp-builder.js';
import { tle } from '../helpers/fixture-meta.js';

const NOP = 'D3EEEE';
const PTX = 'D3EE9B';
const IPG = 'D3AFAF';

/**
 * Opens AFP bytes with edit mode on.
 * @param {Uint8Array} data File.
 * @returns {Promise<object>} Workspace, file id and helpers.
 */
async function open(data) {
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(data, 'a.afp')], 'file');
  ws.startEdit(f.id);
  const id = f.id;
  const save = async () => new Uint8Array(await (await ws.buildCopy(id)).blob.arrayBuffer());
  return {
    ws, id, save,
    rm: (...p) => ws.removePages(id, p), rd: (...d) => ws.removeDocuments(id, d), back: (...t) => ws.restoreRemoved(id, t),
    nops: () => ws.getNops(id), outline: () => ws.getDocumentOutline(id),
  };
}

const ids = (data) => listFields(data).map((f) => f.id);
/** Fields with their flags, data after the introducer and whole bytes. */
const fieldsOf = (data) => listFields(data).map((f) => ({
  ...f, flags: data[f.offset + 6], data: data.subarray(f.offset + 9, f.offset + f.length), bytes: data.subarray(f.offset, f.offset + f.length),
}));
const has = (data, text) => Buffer.from(data).includes(Buffer.from(ebcdic(text)));
const pg = (i) => page(`PAGE${String(i).padStart(4, '0')}`);
/** NOP texts of a copy, read again. */
const nopTexts = async (data) => (await (await open(data)).nops()).map((n) => n.text);
/** A text object with two PTX fields. */
const ptx = (s) => field(PTX, bytes(0x2b, 0xd3, 0x03 + s.length, 0xdb, ebcdic(s)));
const textObject = (...parts) => bytes(field('D3A89B', ebcdic('PT1', 8)), ...parts, field('D3A99B', ebcdic('PT1', 8)));

test('re-check 01: bringing back one page of a removal keeps the other removed, also after its document went and came back', async () => {
  const x = await open(bytes(documentOf('DOC00001', page('PAGE0001', tle(ebcdic('ACCOUNT'), ebcdic('SECRET'))), pg(2)), documentOf('DOC00002', pg(3), pg(4))));
  await x.rm(1, 3);
  await x.rd(1);
  await x.back({ page: 3 });
  await x.back({ document: 1 });
  const copy = await x.save();
  assert.ok(!has(copy, 'SECRET'));
  assert.ok(!has(copy, 'PAGE0001') && has(copy, 'PAGE0002') && has(copy, 'PAGE0003'));
  assert.deepEqual(x.ws.getRemoved(x.id).pages, [1]);
  // Undo brings the document's removal back, redo the restoring.
  await x.ws.undo(x.id);
  assert.deepEqual(x.ws.getRemoved(x.id).documents, [1]);
  await x.ws.redo(x.id);
  assert.deepEqual(x.ws.getRemoved(x.id).pages, [1]);
});

test('F-04: a page that comes back with an Include Page field needs its page', async () => {
  const ipg = field(IPG, bytes(ebcdic('PAGE0002', 8), uint(0, 3), uint(0, 3), uint(0, 2), uint(0, 2), uint(0, 2), 0x00));
  const x = await open(documentOf('DOC00001', page('PAGE0001', ipg), pg(2), pg(3)));
  await x.rm(1);
  await x.rm(2);
  await assert.rejects(x.back({ page: 1 }), (e) => e.reason === 'includedPage');
  assert.deepEqual(x.ws.getRemoved(x.id).pages, [1, 2]);
  await x.back({ page: 1 }, { page: 2 });
  assert.deepEqual(x.ws.getRemoved(x.id).pages, []);
});

test('F-05: a page comes back although a later removal took its emptied page group; a PTX of a deleted text object does not', async () => {
  const x = await open(documentOf('DOC00001', pageGroup('GROUP001', page('PAGE0001', tle(ebcdic('Kunde'), ebcdic('Meier'))), pg(2)), pg(3)));
  await x.rm(1);
  await x.rm(2);
  await x.back({ page: 1 });
  const copy = await x.save();
  assert.ok(has(copy, 'PAGE0001') && !has(copy, 'PAGE0002') && has(copy, 'GROUP001'));
  const y = await open(documentOf('DOC00001', page('PAGE0001', textObject(ptx('ONE'), ptx('TWO')))));
  const [bpt, p1] = (await y.ws.getPageContent(y.id, 1)).elements;
  await y.ws.deleteContent(y.id, 1, [p1.id]);
  await y.ws.deleteContent(y.id, 1, [bpt.id]);
  assert.equal(y.ws.getRestorable(y.id, p1.id), null);
  await assert.rejects(y.back({ content: { page: 1, id: p1.id } }), (e) => e.reason === 'insideRemoved');
  // With the object it comes back.
  await y.back({ content: { page: 1, id: bpt.id } }, { content: { page: 1, id: p1.id } });
  assert.equal(ids(await y.save()).filter((i) => i === PTX).length, 2);
});

test('F-06: a deleted TLE comes back as the file has it (padding too); not inside a removed page', async () => {
  const padded = field(ID.TLE, fieldsOf(tle(ebcdic('A'), ebcdic('1')))[0].data, { padding: 4 });
  const data = documentOf('DOC00001', page('PAGE0001', padded), page('PAGE0002', tle(ebcdic('B'), ebcdic('2'))), pg(3));
  const x = await open(data);
  const t0 = await x.ws.getTleOfField(x.id, { row: ids(data).indexOf('D3A090') });
  await x.ws.setTleValues(x.id, [{ id: t0.id, value: null }]);
  await x.ws.restoreTles(x.id, [t0.id]);
  assert.deepEqual((await x.ws.prepareCopy(x.id)).problems ?? [], []);
  assert.deepEqual(await x.save(), data);
  // TLE on page 2, deleted, then page 2 removed: it comes back only with the page.
  const t2 = await x.ws.getTleOfField(x.id, { row: ids(data).lastIndexOf('D3A090') });
  await x.ws.setTleValues(x.id, [{ id: t2.id, value: null }]);
  await x.rm(2);
  await assert.rejects(x.ws.restoreTles(x.id, [t2.id]), (e) => e.reason === 'insideRemoved');
});

test('F-09: a page of a removed document is not offered alone; the others come back together', async () => {
  const x = await open(bytes(documentOf('DOC00001', pg(1), pg(2)), documentOf('DOC00002', pg(3), pg(4))));
  await x.rm(1);
  await x.rd(1);
  await x.rm(3);
  assert.deepEqual((await x.outline()).restorablePages, [3]);
  const data = bytes(documentOf('DOC00001', pg(1), pg(2)), documentOf('DOC00002', pg(3), pg(4)));
  assert.equal(x.ws.getRestorable(x.id, ids(data).indexOf('D3A8AF')), null);
  await x.back({ page: 3 });
  assert.deepEqual(x.ws.getRemoved(x.id).pages, [1, 2]);
});

test('F-12: a NOP comes back although the other NOP of the same deletion lies in a page removed later; refusals keep redo', async () => {
  const x = await open(documentOf('DOC00001', page('PAGE0001', nop('ONE')), page('PAGE0002', nop('TWO')), pg(3)));
  const [one, two] = (await x.nops()).map((n) => n.id);
  await x.ws.deleteNops(x.id, [one, two]);
  await x.rm(2);
  await x.back({ nop: one });
  assert.deepEqual(await nopTexts(await x.save()), ['ONE']);
  // A refused restoring leaves the redo list.
  await x.ws.undo(x.id);
  const y = await open(documentOf('DOC00001', page('PAGE0001', textObject(ptx('A'), ptx('B')))));
  const [bpt, p1] = (await y.ws.getPageContent(y.id, 1)).elements;
  await y.ws.deleteContent(y.id, 1, [p1.id]);
  await y.ws.deleteContent(y.id, 1, [bpt.id]);
  await y.ws.addNop(y.id, { pageStart: 1 }, 'X');
  await y.ws.undo(y.id);
  await assert.rejects(y.back({ content: { page: 1, id: p1.id } }));
  assert.equal(y.ws.getEditState(y.id).redoCount, 1);
});

test('F-13: NOPs moved on to a third document go back when the first document comes back; changes to a gone NOP are refused', async () => {
  const x = await open(bytes(documentOf('DOC00001', nop('GEN_NOTE'), pg(1)), documentOf('DOC00002', pg(2)), documentOf('DOC00003', pg(3))));
  await x.rd(1);
  await x.rd(2);
  await x.back({ document: 1 });
  assert.deepEqual(await nopTexts(await x.save()), ['GEN_NOTE']);
  const y = await open(bytes(documentOf('DOC00001', nop('GEN_NOTE'), pg(1)), documentOf('DOC00002', pg(2))));
  await y.rd(1);
  const moved = (await y.nops()).find((n) => n.state === 'moved').id;
  await y.ws.setNopText(y.id, [moved], 'EDITED');
  await y.back({ document: 1 });
  await assert.rejects(y.ws.setNopText(y.id, [moved], 'GHOST'), (e) => e.reason === 'unknownNop');
  assert.deepEqual(await nopTexts(await y.save()), ['GEN_NOTE']);
});

test('F-13: a moved NOP keeps its change when an earlier removal is computed again', async () => {
  const x = await open(bytes(documentOf('DOC00001', nop('GEN_NOTE'), pg(1)), documentOf('DOC00002', pg(2), pg(3))));
  await x.rd(1);
  const moved = (await x.nops()).find((n) => n.state === 'moved').id;
  await x.rm(3);
  await x.ws.setNopText(x.id, [moved], 'EDITED');
  await x.back({ page: 3 });
  assert.deepEqual(await nopTexts(await x.save()), ['EDITED']);
});

test('re-check 04 and 05: the target and the source as pending changes leave them decide what moves', async () => {
  const cases = [
    ['change', 'AAA', ['AAA', 'BBB']],
    ['same', 'BBB', ['AAA']],
    ['remove', 'AAA', ['AAA']],
    ['add', 'BBB', ['NEW', 'AAA', 'BBB']],
  ];
  for (const [op, start, expected] of cases) {
    const x = await open(bytes(documentOf('DOC00001', nop('AAA'), pg(1)), documentOf('DOC00002', nop(start), pg(2))));
    const target = (await x.nops())[1].id;
    if (op === 'change') await x.ws.setNopText(x.id, [target], 'BBB');
    if (op === 'same') await x.ws.setNopText(x.id, [target], 'AAA');
    if (op === 'remove') await x.ws.deleteNops(x.id, [target]);
    if (op === 'add') await x.ws.addNop(x.id, { documentStart: 1 }, 'NEW');
    await x.rd(1);
    assert.deepEqual(await nopTexts(await x.save()), expected, op);
  }
});

test('F-03: moved NOPs lose extension and padding; a NOP over several fields moves whole and is not changed alone', async () => {
  const ext = field(ID.NOP, ebcdic('PAPYRUS'), { extension: [0xaa, 0xbb, 0xcc] });
  const pad = field(ID.NOP, ebcdic('PAPYRUS'), { padding: 4 });
  for (const n of [ext, pad]) {
    const x = await open(bytes(documentOf('DOC00001', n, pg(1)), documentOf('DOC00002', nop('PAPYRUS'), pg(2)), documentOf('DOC00003', pg(3))));
    await x.rd(1);
    await x.rd(2);
    const copy = await x.save();
    const fields = fieldsOf(copy).filter((f) => f.id === NOP);
    assert.equal(fields.length, 1);
    assert.deepEqual([...fields[0].data], [...ebcdic('PAPYRUS')]);
    assert.equal(fields[0].flags, 0);
  }
  const seg = bytes(field(ID.NOP, ebcdic('PART1'), { segmented: true }), field(ID.NOP, ebcdic('PART2')));
  const x = await open(bytes(documentOf('DOC00001', seg, pg(1)), documentOf('DOC00002', pg(2))));
  await x.rd(1);
  const moved = (await x.nops()).filter((n) => n.state === 'moved');
  assert.equal(moved.length, 1);
  await assert.rejects(x.ws.deleteNops(x.id, [moved[0].id]), (e) => e.reason === 'segmentedNop');
  const fields = fieldsOf(await x.save()).filter((f) => f.id === NOP);
  assert.deepEqual(fields.map((f) => f.flags & 0x20), [0x20, 0]);
});

test('re-check 06: bringing back a NOP of the file leaves an added NOP of the same deletion deleted', async () => {
  const x = await open(documentOf('DOC00001', page('PAGE0001', nop('OLD'))));
  const old = (await x.nops())[0].id;
  await x.ws.addNop(x.id, { pageStart: 1 }, 'NEW');
  await x.ws.deleteNops(x.id, (await x.nops()).map((n) => n.id));
  await x.back({ nop: old });
  assert.deepEqual(await nopTexts(await x.save()), ['OLD']);
});

test('re-check 07 and 08: the outline names documents and pages as shown; it is quick for many removed pages', async () => {
  const name = (s) => bytes(4 + s.length, 0x02, 0x01, 0x00, ebcdic(s));
  const data = bytes(field(ID.BDT, bytes(ebcdic('DOC00001', 8), 0, 0, name('ACCOUNTS'))),
    ...fieldsOf(pg(1)).map((f, k) => (k === 0 ? field(ID.BPG, bytes(ebcdic('PAGE0001', 8), name('INVOICE'))) : f.bytes)),
    pg(2), field('D3A9A8', ebcdic('DOC00001', 8)));
  const x = await open(data);
  assert.equal((await x.outline()).documents[0].name, 'ACCOUNTS');
  assert.deepEqual(await x.ws.getPageNames(x.id, 1, 2), ['INVOICE', 'PAGE0002']);
  const n = 3000;
  const y = await open(documentOf('DOC00001', ...Array.from({ length: n + 1 }, (_, i) => pg(i))));
  await y.rm(...Array.from({ length: n }, (_, i) => i + 1));
  const start = performance.now();
  assert.equal((await y.outline()).restorablePages.length, n);
  assert.ok(performance.now() - start < 1000);
});

test('F-01 and F-16: the PTX fields of a deactivated or deleted text object come back with it, not on their own', async () => {
  const x = await open(documentOf('DOC00001', page('PAGE0001', textObject(ptx('HELLO'), ptx('WORLD')))));
  const all = (await x.ws.getPageContent(x.id, 1)).elements.map((e) => e.id);
  await x.ws.deactivateContent(x.id, 1, [all[0]]);
  assert.equal((await x.ws.activateContent(x.id, 1, all)).touched, 1);
  assert.equal(ids(await x.save()).filter((i) => i === PTX).length, 2);
  await x.ws.deactivateContent(x.id, 1, [all[0]]);
  assert.equal((await x.ws.activateContent(x.id, 1, [all[1]])).touched, 0);
  assert.equal(ids(await x.save()).filter((i) => i === PTX).length, 0);
});

test('F-07: a segmented IEL that leaves the copy with its document does not block saving', async () => {
  const fqn = (type, name) => bytes(4 + name.length, 0x02, type, 0x00, ebcdic(name));
  const index = bytes(field(ID.BDI, bytes(ebcdic('INDEX001', 8), fqn(0x83, 'DOC00001'))),
    field('D3B2A7', fqn(0x87, 'PAGE0001'), { segmented: true }), field('D3B2A7', fqn(0xca, 'IEL1')), field(ID.EDI, ebcdic('INDEX001', 8)));
  const x = await open(bytes(index, documentOf('DOC00001', pg(1)), documentOf('DOC00002', pg(2))));
  await x.rd(1);
  assert.ok(!(await x.ws.prepareCopy(x.id)).problems.some((p) => p.reason === 'segmentedIndex'));
  const copy = await x.save();
  assert.ok(!ids(copy).includes('D3B2A7'));
});

test('F-10: index TLEs after later IELs and over several segments leave the index with their page or group', async () => {
  const fqn = (type, name) => bytes(4 + name.length, 0x02, type, 0x00, ebcdic(name));
  const bdi = field(ID.BDI, bytes(ebcdic('INDEX001', 8), fqn(0x83, 'DOC00001')));
  const edi = field(ID.EDI, ebcdic('INDEX001', 8));
  const iel = (type, name) => field('D3B2A7', fqn(type, name));
  const doc = documentOf('DOC00001', pageGroup('GRP00001', pg(1)), pg(2));
  const late = tle(ebcdic('KEY'), ebcdic('V'), { before: [fqn(0x0d, 'GRP00001')] });
  const x = await open(bytes(bdi, iel(0x0d, 'GRP00001'), iel(0x87, 'PAGE0001'), late, edi, doc));
  await x.rm(1);
  assert.ok(!ids(await x.save()).includes('D3A090'));
  const whole = fieldsOf(tle(ebcdic('KEY'), ebcdic('V')))[0].data;
  const segmented = bytes(field('D3A090', whole, { segmented: true }), field('D3A090', fqn(0x87, 'PAGE0001')));
  const y = await open(bytes(bdi, iel(0x87, 'PAGE0001'), segmented, edi, documentOf('DOC00001', pg(1), pg(2))));
  await y.rm(1);
  assert.ok(!ids(await y.save()).includes('D3A090'));
});

test('F-02: a long new text fills TRNs with whole characters only', async () => {
  const { replacePiece, textPieces, encodeWithFont } = await import('../../src/lib/edit/text-edit.js');
  const { unicodeBytes, splitUtf8, splitUtf16 } = await import('../../src/lib/render/fonts.js');
  const all = () => true;
  const fonts = [
    ['A'.repeat(130), { encodeBytes: (ch) => unicodeBytes(ch, false, all), split: splitUtf16 }, 'utf-16be'],
    ['ä'.repeat(130), { encodeBytes: (ch) => unicodeBytes(ch, true, all), split: splitUtf8 }, 'utf-8'],
    ['😀'.repeat(64), { encodeBytes: (ch) => unicodeBytes(ch, false, all), split: splitUtf16 }, 'utf-16be'],
  ];
  for (const [text, font, enc] of fonts) {
    const d = bytes(0x2b, 0xd3, 0x03, 0xda, 0x40);
    const bytesOf = encodeWithFont(font, text);
    const out = replacePiece(d, textPieces(d)[1], bytesOf, font.split(bytesOf).map((c) => c.length));
    const trns = textPieces(out).filter((p) => p.kind === 'trn');
    assert.ok(trns.length > 1);
    const decoded = trns.map((p) => new TextDecoder(enc, { fatal: true }).decode(out.subarray(p.start, p.end)));
    assert.equal(decoded.join(''), text);
    assert.ok(trns.every((p) => p.end - p.start <= 253));
  }
});

test('F-15: a long run of EBCDIC small letters is split into fields between characters', async () => {
  const { splitText } = await import('../../src/lib/edit/text-edit.js');
  const run = new Uint8Array(33000).fill(0x81);
  // A run in a font neoAFP does not know here: without a byte that begins a UTF-8 character
  // every even distance is between characters.
  assert.deepEqual(splitText(run, 32759).map((p) => p.length), [32758, 242]);
  const cjk = new Uint8Array(33000).map((_, k) => (k % 2 ? 0x2d : 0x4e));
  cjk.fill(0x9e, 200);
  assert.ok(splitText(cjk, 32759).every((p) => p.length % 2 === 0), 'double-byte characters stay whole');
  const parts = splitText(run, 32759, { start: 0, lengths: Array(33000).fill(1) });
  assert.deepEqual(parts.map((p) => p.length), [32759, 241]);
});

test('F-14: a TrueType font with a code page on the MDR can be written in', async () => {
  const { FontManager } = await import('../../src/lib/render/fonts.js');
  const { encodeWithFont } = await import('../../src/lib/edit/text-edit.js');
  const be = (n, v) => Array.from({ length: n }, (_, i) => (v >>> (8 * (n - 1 - i))) & 0xff);
  const head = [...Array(18).fill(0), ...be(2, 1000), ...Array(34).fill(0)];
  const hhea = [...be(4, 0x10000), ...be(2, 800), ...be(2, 0x10000 - 200), ...Array(26).fill(0), ...be(2, 2)];
  const sub = [...be(2, 4), ...be(2, 32), ...be(2, 0), ...be(2, 4), ...be(2, 4), ...be(2, 1), ...be(2, 0),
    ...be(2, 65), ...be(2, 0xffff), ...be(2, 0), ...be(2, 65), ...be(2, 0xffff), ...be(2, (1 - 65) & 0xffff), ...be(2, 1), ...be(2, 0), ...be(2, 0)];
  const tables = [['cmap', [...be(2, 0), ...be(2, 1), ...be(2, 3), ...be(2, 1), ...be(4, 12), ...sub]], ['glyf', [0, 0]], ['head', head], ['hhea', hhea],
    ['hmtx', [...be(2, 500), ...be(2, 0), ...be(2, 600), ...be(2, 0)]], ['loca', [0, 0, 0, 0, 0, 0]], ['maxp', [...be(4, 0x5000), ...be(2, 2)]]];
  const out = [...be(4, 0x10000), ...be(2, tables.length), ...Array(6).fill(0)];
  let at = 12 + 16 * tables.length;
  const data = [];
  for (const [tag, body] of tables) {
    out.push(...[...tag].map((c) => c.charCodeAt(0)), ...be(4, 0), ...be(4, at), ...be(4, body.length));
    data.push(...body);
    at += body.length;
  }
  const fontBytes = Uint8Array.from([...out, ...data]);
  const entry = { id: 'f:-1', fileId: 'f', beginRow: -1, fontIndex: 0 };
  const fm = new FontManager({
    catalog: { lookup: async () => entry }, getFile: () => ({ byteSource: { read: async () => fontBytes }, size: fontBytes.length }),
    resourceCache: new Map(), handles: new Map(), documentFileId: 'doc', resolution: null, report: () => {},
  });
  const handle = await fm.resolve({ dataObject: { name: 'TEST', height: 1000, encoding: { cpgid: 273, codePageName: null, utf8: false } }, rotation: 0 });
  assert.deepEqual([...encodeWithFont(handle, 'AA')], [0xc1, 0xc1]);
  assert.throws(() => encodeWithFont(handle, 'B'), (e) => e.code === 'notEncodable');
});

test('F-11: a NOP added after a tagged NOP does not widen its EndIndex', async () => {
  const { metadataObject } = await import('../helpers/fixture-meta.js');
  const { triplet } = await import('../helpers/afp-builder.js');
  const tags = '<AFPTag tid="1" page="1"><BeginIndex AFPId="NOP" count="1"/><EndIndex AFPId="NOP" count="1"/></AFPTag>';
  const xml = `<DocumentObjectModel xmlns="https://www.afpconsortium.org/schemas/metadata/metadata-2/1.0" version="1.0" method="Index"><DOMNode did="1"><SemanticProperties><NodeType>P</NodeType></SemanticProperties>${tags}</DOMNode></DocumentObjectModel>`;
  const oid = triplet(0x10, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x06, 0x07, 0x2b, 0x12, 0x00, 0x04, 0x01, 0x01, 67, ...Array(7).fill(0));
  const mo = bytes(field(ID.BOC, bytes(ebcdic('MO000001', 8), oid)), field(ID.OCD, metadataObject(xml, { format: 'AFPT' })), field(ID.EOC, ebcdic('MO000001', 8)));
  const x = await open(documentOf('DOC00001', pageGroup('GROUP001', mo, page('PAGE0001', nop('TAGGED')))));
  const tagged = (await x.nops()).find((n) => n.text === 'TAGGED');
  await x.ws.addNop(x.id, { after: tagged.row ?? tagged.id }, 'UNRELATED');
  assert.equal((await x.ws.prepareCopy(x.id)).taggingUpdates ?? 0, 0);
});
