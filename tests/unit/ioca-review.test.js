/**
 * IOCA review fixes (T364–T366, T373): the transparency mask of an untiled image belongs to its
 * part; Image Size unit base X'02' gives no resolution; Tile Size RELRES is kept; the IDD
 * resolution decides the image size on the page.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIoca, decodePart } from '../../src/lib/ioca/ioca.js';

const size = (base, res, w, h) => [0x94, 0x09, base, res >> 8, res & 0xff, res >> 8, res & 0xff, w >> 8, w & 0xff, h >> 8, h & 0xff];

test('the mask of an untiled image is applied to its part', () => {
  const seg = [0x70, 0x00, 0x91, 0x01, 0xff, ...size(0, 0x960, 8, 1), 0x95, 0x02, 0x03, 0x01,
    0x8e, 0x00, ...size(0, 0x960, 8, 1), 0xfe, 0x92, 0x00, 0x01, 0x0f, 0x8f, 0x00,
    0xfe, 0x92, 0x00, 0x01, 0xff, 0x93, 0x00, 0x71, 0x00];
  const img = parseIoca(Uint8Array.from(seg));
  assert.equal(img.parts.length, 1);
  assert.ok(img.parts[0].mask);
  const part = decodePart(img.parts[0]);
  assert.deepEqual([...part.mask.bits], [0x0f]);
});

test('unit base X\'02\' gives an undefined resolution', () => {
  const img = parseIoca(Uint8Array.from([0x70, 0x00, 0x91, 0x01, 0xff, ...size(2, 2, 8, 1), 0x93, 0x00, 0x71, 0x00]));
  assert.equal(img.xRes, 0);
  assert.equal(img.yRes, 0);
});

test('Tile Size RELRES is kept and the mask keeps the presentation space size', () => {
  const tile = [0x8c, 0x00, 0xb5, 0x08, 0, 0, 0, 8, 0, 0, 0, 0, 0xb6, 0x09, 0, 0, 0, 4, 0, 0, 0, 1, 0x02,
    0x8e, 0x00, ...size(0, 0x960, 8, 2), 0xfe, 0x92, 0x00, 0x02, 0xf0, 0xf0, 0x8f, 0x00,
    0xfe, 0x92, 0x00, 0x01, 0xf0, 0x8d, 0x00];
  const seg = [0x70, 0x00, 0x91, 0x01, 0xff, ...size(0, 0x960, 16, 2), 0xfe, 0xbb, 0x00, 0x02, 0x00, 0x00, ...tile, 0x93, 0x00, 0x71, 0x00];
  const img = parseIoca(Uint8Array.from(seg));
  assert.equal(img.parts[0].relres, 2);
  const part = decodePart(img.parts[0]);
  assert.equal(part.relres, 2);
  assert.deepEqual([part.mask.width, part.mask.height], [8, 2]);
});

test('the IDD resolution, not the Image Size resolution, sizes the image on the page', async () => {
  const { bytes, field, uint, ebcdic, triplet, group, ID } = await import('../helpers/afp-builder.js');
  const { createWorkspace, createBufferSource } = await import('../../src/lib/index.js');
  // Image Size says 300 dpi, the IDD 240 dpi: 240 image points are 1 inch = 1440 page units.
  const seg = Uint8Array.from([0x70, 0x00, 0x91, 0x01, 0xff, ...size(0, 3000, 240, 8), 0x95, 0x02, 0x03, 0x01,
    0xfe, 0x92, 0x00, 240, ...new Array(240).fill(0xff), 0x93, 0x00, 0x71, 0x00]);
  const idd = field('D3A6FB', bytes(0x00, uint(2400, 2), uint(2400, 2), uint(240, 2), uint(8, 2)));
  const obd = field('D3A66B', bytes(triplet(0x43, 0x01), triplet(0x4b, 0x00, 0x00, uint(14400, 2), uint(14400, 2)),
    triplet(0x4c, 0x02, uint(2880, 3), uint(2880, 3))));
  const obp = field('D3AC6B', bytes(0x01, 23, uint(0, 3), uint(0, 3), uint(0, 2), uint(0x2d00, 2), 0x00,
    uint(0, 3), uint(0, 3), uint(0, 2), uint(0x2d00, 2), 0x00));
  const mio = field('D3ABFB', bytes(uint(5, 2), triplet(0x04, 0x00)));
  const image = group('D3A8FB', 'IMG00001', group('D3A8C7', 'OEG00001', obd, obp, mio, idd), field('D3EEFB', seg));
  const aeg = group(ID.BAG, 'AEG1', field(ID.PGD, bytes(0x00, 0x00, uint(14400, 2), uint(14400, 2), uint(12240, 3), uint(15840, 3), uint(0, 3))));
  const doc = bytes(field(ID.BDT, ebcdic('IDDDOC', 8)), group(ID.BPG, 'PAGE0001', aeg, image), field(ID.EDT, ebcdic('IDDDOC', 8)));
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(doc, 'idd.afp')], 'file');
  const model = await ws.getRenderModel(f.id, 1);
  const item = model.items.find((i) => i.type === 'image');
  assert.equal(Math.round(item.rect.width), 1440);
});

test('bit order X\'01\' and the recording algorithms Bottom-to-Top and Unpadded RIDIC', () => {
  // A 4 × 2 bilevel image: row 0 = 1000, row 1 = 0001 (RIDIC: X'80', X'10').
  const part = (data, recording, bitOrder = 0) => decodePart({ x: 0, y: 0, width: 4, height: 2, compression: 0x03, recording, bitOrder,
    ideSize: 1, bands: null, space: null, data: Uint8Array.from(data), bandData: new Map(), mask: null }).bilevel.bits;
  assert.deepEqual([...part([0x80, 0x10], 0x01)], [0x80, 0x10]);
  assert.deepEqual([...part([0x01, 0x08], 0x01, 1)], [0x80, 0x10]);
  // Bottom-to-Top: rows from the bottom, each padded to 32 bits.
  assert.deepEqual([...part([0x10, 0, 0, 0, 0x80, 0, 0, 0], 0x03)], [0x80, 0x10]);
  // Unpadded RIDIC: 1000 0001 in one byte.
  assert.deepEqual([...part([0x81], 0x04)], [0x80, 0x10]);
});

test('image sizes given as zero come from the JPEG frame header or the image', async () => {
  const { fillUnknownSizes } = await import('../../src/lib/ioca/ioca.js');
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x30, 0x03);
  const img = { width: 0, height: 0, parts: [{ width: 0, height: 0, compression: 0x83, data: jpeg, bandData: new Map() }] };
  fillUnknownSizes(img);
  assert.deepEqual([img.parts[0].width, img.parts[0].height, img.width, img.height], [48, 32, 48, 32]);
  const g4 = { width: 100, height: 50, parts: [{ width: 100, height: 0, compression: 0x82, data: new Uint8Array(0), bandData: new Map() }] };
  fillUnknownSizes(g4);
  assert.equal(g4.parts[0].height, 50);
});

test('a JPEG image takes its size from the frame header, apart from the IDD space (review finding 6, EC-9401)', async () => {
  const { fillUnknownSizes } = await import('../../src/lib/ioca/ioca.js');
  // Frame header of a 48 × 32 JPEG; the IDD presentation space is 100 × 80.
  const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x30, 0x03);
  for (const [w, h] of [[0, 0], [12, 8], [48, 32]]) {
    // As readIocaImage and renderIoca: an Image Size of zero is first filled from the IDD.
    const img = { width: w || 100, height: h || 80, parts: [{ width: w, height: h, compression: 0x83, data: jpeg, bandData: new Map() }] };
    fillUnknownSizes(img);
    assert.deepEqual([img.width, img.height, img.parts[0].width, img.parts[0].height], [48, 32, 48, 32], `Image Size ${w} × ${h}`);
  }
  // A tile keeps the image size; the tile's own size comes from its JPEG data.
  const tiled = { width: 200, height: 100, parts: [{ width: 64, height: 64, compression: 0x83, data: jpeg, bandData: new Map(), tile: true }] };
  fillUnknownSizes(tiled);
  assert.deepEqual([tiled.width, tiled.height, tiled.parts[0].width, tiled.parts[0].height], [200, 100, 48, 32]);
});

test('replicate and trim repeats the image over the object area, clipped to it', async () => {
  const { replicate } = await import('../../src/lib/ioca/ioca.js');
  const items = replicate({ type: 'image', rect: { x: 100, y: 200, width: 400, height: 300 } }, { x: 100, y: 200, width: 1000, height: 500 });
  assert.equal(items.length, 3 * 2);
  assert.deepEqual(items.map((i) => [i.rect.x, i.rect.y]), [[100, 200], [500, 200], [900, 200], [100, 500], [500, 500], [900, 500]]);
  assert.deepEqual(items[5].clip, { x: 100, y: 200, width: 1000, height: 500 });
});

test('IDE sizes other than 8 bits, subtractive and Gray-coded IDEs (T369)', async () => {
  const { parseIoca, decodePart, unpackIdes } = await import('../../src/lib/ioca/ioca.js');
  // 4 × 1 image, 4 bits per IDE, no IDE Structure: grayscale 0, 5, 10, 15 → 0, 85, 170, 255.
  const seg = (ideSize, structure, data) => Uint8Array.from([0x70, 0x00, 0x91, 0x01, 0xff, 0x94, 0x09, 0x00, 0x09, 0x60, 0x09, 0x60, 0, 4, 0, 1,
    0x95, 0x02, 0x03, 0x01, 0x96, 0x01, ideSize, ...structure, 0xfe, 0x92, 0, data.length, ...data, 0x93, 0x00, 0x71, 0x00]);
  const gray = (part) => [0, 1, 2, 3].map((i) => part.rgba[i * 4]);
  assert.deepEqual(gray(decodePart(parseIoca(seg(4, [], [0x05, 0xaf])).parts[0])), [0, 85, 170, 255]);
  // Subtractive YCbCr with only SIZE1: 0 is white.
  const sub = [0x9b, 0x06, 0x80, 0x12, 0, 0, 0, 4];
  assert.deepEqual(gray(decodePart(parseIoca(seg(4, sub, [0x05, 0xaf])).parts[0])), [255, 170, 85, 0]);
  // 8-bit YCbCr with only SIZE1 is grayscale, not three components.
  assert.deepEqual(gray(decodePart(parseIoca(seg(8, [0x9b, 0x06, 0x00, 0x12, 0, 0, 0, 8], [1, 2, 3, 4])).parts[0])), [1, 2, 3, 4]);
  // Gray code B'0011' is 2, B'1000' is 15.
  assert.deepEqual([...unpackIdes(Uint8Array.of(0x38), 2, 1, 4, [4], true)[0]], [34, 255]);
});
