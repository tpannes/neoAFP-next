/** Size and shown part of embedded PDF pages (MO:DCA, triplet X'9C'; ISO 32000-1, 14.11.2). */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { PdfDocument } from '../../src/lib/pdf/reader.js';
import { ID, MAX_FIELD_DATA, bytes, documentOf, ebcdic, field, group, page, resource, resourceGroup, triplet, uint } from '../helpers/afp-builder.js';
import { modernPdfFile, onePage, packed, pdfFile } from '../helpers/pdf-documents.js';

const OID_PDF = [0x06, 0x07, 0x2b, 0x12, 0x00, 0x04, 0x01, 0x01, 0x19];
const presentationSpace = (choice) => triplet(0x9c, 0, 0, choice);
const POSITION = triplet(0x04, 0x00);

/** Places a PDF with an Include Object field at (0, 0) and gives its render item and the resource. */
async function placed(pdf, triplets = [], containerTriplets = null) {
  const oeg = containerTriplets ? [group('D3A8C7', 'OEG', field('D3A692', bytes(new Array(12).fill(0), ...containerTriplets)))] : [];
  const name = ebcdic('PDF1', 8);
  const begin = bytes(name, triplet(0x10, 0, 1, 0, 0, OID_PDF, new Array(16 - OID_PDF.length).fill(0)));
  const container = bytes(field(ID.BOC, begin), ...oeg,
    ...Array.from({ length: Math.ceil(pdf.length / MAX_FIELD_DATA) }, (_, i) => field(ID.OCD, pdf.subarray(i * MAX_FIELD_DATA, (i + 1) * MAX_FIELD_DATA))), field(ID.EOC, name));
  const include = field('D3AFC3', bytes(name, 0, 0x92, uint(0, 3), uint(0, 3), uint(0, 2), uint(0x2d00, 2), uint(0, 3), uint(0, 3), 0, ...triplets));
  const ws = createWorkspace();
  await ws.addFiles([createBufferSource(bytes(resourceGroup(resource('PDF1', 0x92, container)), documentOf('DOC', page('PAGE1', include))), 'a.afp')], 'file');
  const [{ id }] = ws.listDocuments();
  const [item] = (await ws.getRenderModel(id, 1)).items;
  return { item, resource: (await ws.getResources()).find((r) => r.name === 'PDF1') };
}

const BOXES = '/MediaBox[0 0 200 100]/CropBox[20 10 120 60]/BleedBox[-50 0 90 300]/ArtBox[0 0 20 30]';

test('the media box of the shown page gives the size, unless the file chooses another box', async () => {
  const shown = async (...rest) => { const { item: { rect, box } } = await placed(onePage({ page: BOXES }), ...rest); return [rect.width / 20, rect.height / 20, box]; };
  assert.deepEqual(await shown([POSITION]), [200, 100, [0, 0, 200, 100]]);
  assert.deepEqual(await shown([POSITION, presentationSpace(1)]), [200, 100, [0, 0, 200, 100]]);
  assert.deepEqual(await shown([POSITION, presentationSpace(2)]), [100, 50, [20, 10, 120, 60]]);
  assert.deepEqual(await shown([POSITION, presentationSpace(3)]), [90, 100, [0, 0, 90, 100]], 'cut at the media box');
  assert.deepEqual(await shown([POSITION, presentationSpace(4)]), [100, 50, [20, 10, 120, 60]], 'missing: the crop box');
  assert.deepEqual(await shown([POSITION, presentationSpace(5)]), [20, 30, [0, 0, 20, 30]]);
  assert.deepEqual(await shown([POSITION, presentationSpace(9)]), [200, 100, [0, 0, 200, 100]]);
  // The container's own choice counts where the including field has none.
  assert.deepEqual(await shown([POSITION], [presentationSpace(2)]), [100, 50, [20, 10, 120, 60]]);
  assert.deepEqual(await shown([POSITION, presentationSpace(5)], [presentationSpace(2)]), [20, 30, [0, 0, 20, 30]]);
});

test('turned pages keep their proportions in the object area', async () => {
  const area = [triplet(0x4c, 2, uint(2000, 3), uint(2000, 3)), triplet(0x4b, 0, 0, uint(14400, 2), uint(14400, 2)), triplet(0x04, 0x20)];
  for (const [turn, width, height] of [[0, 2000, 1000], [90, 1000, 2000], [-90, 1000, 2000], [180, 2000, 1000], [45, 2000, 1000]]) {
    const { item } = await placed(onePage({ page: `/Rotate ${turn}` }), area);
    assert.deepEqual([item.rect.width, item.rect.height], [width, height], `${turn}`);
  }
});

test('every page has its own size, also where it is compressed', async () => {
  const objects = { 1: '<</Type/Catalog/Pages 2 0 R>>', 2: '<</Kids[3 0 R 4 0 R]/Count 2/MediaBox[0 0 300 100]>>', 3: '<</Contents 5 0 R>>', 4: '<</Contents 5 0 R/MediaBox[0 0 50 7 0 R]/UserUnit 2>>', 7: '70' };
  const streams = { 5: packed('', '0 0 9 9 re f') };
  for (const pdf of [modernPdfFile(objects, streams), pdfFile({ ...objects, ...streams })]) {
    for (const [number, width, height] of [[1, 300, 100], [2, 100, 140], [9, 100, 140]]) {
      const { item, resource: r } = await placed(pdf, [POSITION, triplet(0x5a, 0xaf, 0, uint(number - 1, 4))]);
      assert.deepEqual([item.pageNumber, item.rect.width / 20, item.rect.height / 20], [number, width, height]);
      assert.equal(Math.round(r.widthMm), Math.round((300 * 25.4) / 72));
    }
  }
});

test('documents that cannot be read completely have the size of the first media box', async () => {
  const damaged = new TextEncoder().encode('%PDF-1.4\n3 0 obj <</MediaBox [0 0 80 40]>>');
  const { item } = await placed(damaged, [POSITION]);
  assert.deepEqual([item.rect.width / 20, item.rect.height / 20, item.box], [80, 40, undefined]);
  await assert.rejects(PdfDocument.open(damaged), RangeError);
  await assert.rejects(PdfDocument.open(onePage({ trailer: '/Encrypt<</Filter/Standard>>' })), /encrypted/);
  // A page without a usable size
  assert.deepEqual((await placed(onePage({ page: '/MediaBox[0 0 0 0]' }), [POSITION])).item.rect.width / 20, 200);
  // Crop box outside of the media box
  assert.deepEqual((await placed(onePage({ page: '/CropBox[500 500 600 600]' }), [POSITION, presentationSpace(2)])).item.box, [0, 0, 200, 100]);
});
