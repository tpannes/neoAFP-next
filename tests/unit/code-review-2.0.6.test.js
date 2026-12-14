/**
 * The findings of the code review on 2.0.6 (docs/neoAFP-Pruefbericht-2.0.6.md, 01–12) as tests,
 * built from its reproductions with the expected behaviour.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes as b, field as f, uint as u, ebcdic as e, triplet as t, page, ID, environmentGroup, objectContainer, listFields } from '../helpers/afp-builder.js';
import { tle, ccsid as cp, metadataObject } from '../helpers/fixture-meta.js';
import { readXmpPackets } from '../../src/lib/meta/metadata.js';
import { tagScope, resolveTagging } from '../../src/lib/meta/afp-tagging.js';
import { buildSheets } from '../../src/lib/formdef/sheets.js';
import { readCommonTriplets, decodeInclude } from '../../src/lib/modca/structures.js';
import { buildSymbol } from '../../src/lib/bcoca/bcoca.js';
import { decodeIncludePage } from '../../src/lib/render/include-page.js';
import { imageHeader } from '../../src/lib/objcontainer/object-container.js';
import { jpegSegments } from '../../src/lib/meta/icc.js';
import { readPage } from '../../src/lib/modca/document-model.js';
import { readObjectArea } from '../../src/lib/render/page-renderer.js';
import { splitUtf8 } from '../../src/lib/render/fonts.js';
import { labPixel } from '../../src/lib/ioca/color.js';

const P = 'PAGE0001';
const D = 'DOC00001';
const doc = (...fields) => b(f(ID.BDT, b(e(D), 0, 0, cp(500))), ...fields, f(ID.EDT, e(D)));
const fq = (type, n) => t(2, type, 0, e(n));
/** Object classification X'10' with the Metadata Object OID 1.3.18.0.4.1.1.67. */
const MO_OID = t(0x10, 0, 1, 0, 0, 0, 0, 6, 7, 0x2b, 0x12, 0, 4, 1, 1, 0x43, 0, 0, 0, 0, 0, 0, 0);
const XMP = '<?xpacket begin=""?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></x:xmpmeta><?xpacket end="w"?>';
/** A Metadata Object whose Begin is split: the classification is in the second segment. */
const splitMo = () => b(f(ID.BOC, e('META0001', 8), { segmented: true }), f(ID.BOC, MO_OID),
  f(ID.OCD, metadataObject(XMP)), f(ID.EOC, e('META0001', 8)));

/**
 * Opens bytes in edit mode.
 * @param {Uint8Array} data File.
 * @returns {Promise<{w: object, id: string, file: () => object}>} Workspace, id and file record.
 */
async function open(data) {
  const w = createWorkspace();
  const [{ id }] = await w.addFiles([createBufferSource(data, 'test.afp')], 'file');
  w.startEdit(id);
  return { w, id, file: () => w.getFileRecord(id) };
}

test('01: a new page TLE goes after a Metadata Object with a segmented Begin; its XMP is read', async () => {
  const x = await open(doc(page(P, splitMo(), tle(e('KEY'), e('VAL')))));
  assert.equal((await readXmpPackets(x.file(), () => {})).length, 1);
  await x.w.addTle(x.id, { rows: [0] }, 'NEW', 'X');
  const ids = listFields(Buffer.from(await (await x.w.buildCopy(x.id)).blob.arrayBuffer())).map((q) => q.id);
  const added = ids.indexOf(ID.TLE);
  assert.equal(ids[added - 1], ID.EOC);
});

test('02: an AFPTag counts from after the Metadata Object up to the End Page', async () => {
  const tags = '<AFPTag page="1"><IndexElement AFPId="EOC" count="1"/><Offset bytes="0"/></AFPTag>';
  const xml = `<AFPTagging version="1"><DOMNode>${tags}</DOMNode></AFPTagging>`;
  const data = doc(page(P, objectContainer('META0001', metadataObject(xml), MO_OID), objectContainer('DATA0001', new Uint8Array(4))));
  const x = await open(data);
  const { index } = x.file();
  const moRow = index.id.indexOf(Number(`0x${ID.BOC}`));
  const scope = tagScope(x.file(), moRow, 1);
  assert.equal(index.id[scope.from - 1], Number(`0x${ID.EOC}`));
  assert.equal(index.id[scope.to], Number(`0x${ID.EPG}`));
  assert.equal(typeof resolveTagging, 'function');
});

test('03: 1-up duplex uses the back side repeating group, in either order', () => {
  const front = { x: 100, y: 200, rotation: 0, side: 'front', pmcId: 1 };
  const back = { x: 500, y: 600, rotation: 180, side: 'back', pmcId: 2 };
  for (const groups of [[front, back], [back, front]]) {
    const map = { name: 'M1', duplex: 'normal', inputBin: null, outputBin: null, mediaType: null, nUp: 1, pagePositions: groups, mediumOverlays: [], mediumSize: null, copies: 1 };
    const [sheet] = buildSheets(2, ['M1', 'M1'], new Set(), { mediumMaps: new Map([['M1', map]]), first: map }).sheets;
    assert.deepEqual([sheet.front.placements[0].pmcId, sheet.back.placements[0].pmcId], [1, 2]);
    assert.deepEqual(sheet.back.placements[0].groupOffset, { x: 500, y: 600 });
  }
});

test('04: names in UTF-8, UTF-16BE with euro and ASCII code pages are decoded', () => {
  const name = (ccsid, bytes) => readCommonTriplets(b(cp(ccsid), t(2, 0xde, 0, ...bytes))).names[0xde];
  assert.equal(name(1208, Buffer.from('Arial €')), 'Arial €');
  assert.equal(name(17584, Buffer.from('\u0000A\u0000r\u0000i\u0000a\u0000l', 'latin1')), 'Arial');
  assert.equal(name(819, Buffer.from('Arial   ')), 'Arial');
  assert.equal(name(500, e('ARIAL')), 'ARIAL');
});

test('05: Aztec Code structured append allows 2–26 symbols', () => {
  const aztec = (total) => buildSymbol({ type: 0x26, modifier: 0x00, flags: 0 }, { special: Uint8Array.of(0, 0, 0xff, 0xff, 0, 0, 1, total, 0), data: Uint8Array.from(Buffer.from('ABC')) });
  assert.ok(aztec(20).rows > 0);
  assert.ok(aztec(26).rows > 0);
  assert.throws(() => aztec(27), /structured append symbols 27/);
});

test('06: an Include Page Segment has no orientation; its triplets start at byte 14', () => {
  const ips = b(e('PSEG1', 8), u(10, 3), u(20, 3), fq(1, 'REALPSEG'));
  assert.deepEqual(decodeInclude(ips, 14), { name: 'PSEG1', x: 10, y: 20, rotation: 0, fullName: 'REALPSEG' });
});

test('07: Include Page with the 12-byte Object Offset; segmented includes are one field', async () => {
  const ipg = (...triplets) => b(e('IGNORED', 8), new Uint8Array(8), 0, fq(0x83, 'RESDOC'), ...triplets);
  assert.equal(decodeIncludePage(ipg(t(0x5a, 0xaf, 0, u(0, 4), u(1, 4)))).offset, 2 ** 32);
  assert.equal(decodeIncludePage(ipg(t(0x5a, 0xaf, 0, u(3, 4)))).offset, 3);
  const ips = b(e('PSEG1', 8), u(10, 3), u(20, 3));
  const data = doc(page(P, f('D3AF5F', ips.slice(0, 9), { segmented: true }), f('D3AF5F', ips.slice(9))));
  const x = await open(data);
  const model = await x.w.getRenderModel(x.id, 1);
  const missing = model.items.filter((i) => i.reason === 'missingResource');
  assert.deepEqual(missing.map((i) => i.resourceName), ['PSEG1']);
});

test('08: JPEG markers after fill bytes are found', () => {
  const seg = (marker, ...data) => {
    const d = b(...data);
    return b(0xff, marker, u(d.length + 2, 2), d);
  };
  const jpg = b(0xff, 0xd8, 0xff, seg(0xe2, ...Buffer.from('ICC_PROFILE\0')), 0xff, seg(0xc0, 8, u(100, 2), u(200, 2), 3), 0xff, 0xda);
  assert.deepEqual(jpegSegments(jpg).map((s) => s.marker), [0xe2, 0xc0]);
  assert.deepEqual(imageHeader(jpg, 'jpeg'), { width: 200, height: 100, xRes: 96, yRes: 96 });
});

test('09: a page goes by its FQN X\'01\' name; a segmented page TLE counts once', async () => {
  const segTle = tle(e('KEY'), e('VAL'));
  const body = segTle.slice(9);
  const pageData = b(f(ID.BPG, b(e('TOKEN1', 8), fq(1, 'LONG_PAGE_NAME'))), environmentGroup(),
    f(ID.TLE, body.slice(0, 5), { segmented: true }), f(ID.TLE, body.slice(5)), f(ID.EPG, e('TOKEN1', 8)));
  const x = await open(doc(pageData));
  const p = await readPage(x.file(), 1, { objectArea: async () => null, exists: async () => true, containerFormat: async () => null, report: () => {} });
  assert.equal(p.name, 'LONG_PAGE_NAME');
  assert.equal(p.tles.length, 1);
});

test('10: the mapping option comes from the map fields of an object environment group, not from MDR', async () => {
  const mdr = f('D3ABC3', b(u(5, 2), t(0x04, 0x30)));
  const data = doc(page(P, b(f(ID.BOC, e('OBJ00001', 8)), f('D3A8C7', e('OEG00001', 8)), mdr, f('D3A9C7', e('OEG00001', 8)), f(ID.EOC, e('OBJ00001', 8)))));
  const x = await open(data);
  const row = x.file().index.id.indexOf(Number(`0x${ID.BOC}`));
  const area = await readObjectArea(x.file(), row, { kx: 1, ky: 1, width: 1000, height: 1000 });
  assert.notEqual(area?.mappingOption, 0x30);
});

test('11: invalid UTF-8 lead bytes become U+FFFD', () => {
  assert.deepEqual(splitUtf8(Uint8Array.of(0xff, 0x80, 0x80, 0x80)).map((c) => c.code), [0xfffd, 0xfffd, 0xfffd, 0xfffd]);
  assert.deepEqual(splitUtf8(Uint8Array.of(0xe2, 0x82, 0xac)), [{ code: 0x20ac, length: 3 }]);
  assert.deepEqual(splitUtf8(Uint8Array.of(0xc0, 0x80, 0xed, 0xa0, 0x80)).map((c) => c.code), Array(5).fill(0xfffd));
});

test('12: ICCLab values are relative to D50', () => {
  // sRGB red as D50 Lab.
  labPixel(54.29, 80.8, 69.89, true).forEach((v, i) => assert.ok(Math.abs(v - [255, 0, 0][i]) <= 2, `${v}`));
  // CIELab without white point stays D65 (T419).
  labPixel(53.24, 80.09, 67.2).forEach((v, i) => assert.ok(Math.abs(v - [255, 0, 0][i]) <= 2, `${v}`));
});
