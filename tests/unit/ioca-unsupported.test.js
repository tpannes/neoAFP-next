/**
 * IOCA parts neoAFP does not support are reported, not drawn wrongly without a message (T459): nColor
 * images, Image Subsampling (except in JPEG) and Include Tile.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIoca, decodePart } from '../../src/lib/ioca/ioca.js';
import { createWorkspace, createBufferSource } from '../../src/lib/index.js';
import { bytes, field, uint, ebcdic, group, ID } from '../helpers/afp-builder.js';

const SIZE = [0x94, 0x09, 0x00, 0x09, 0x60, 0x09, 0x60, 0, 4, 0, 1];
const encoding = (c) => [0x95, 0x02, c, 0x01];
const ideSize = (n) => [0x96, 0x01, n];
const structure = (format, ...sizes) => [0x9b, 5 + sizes.length, 0x00, format, 0, 0, 0, ...sizes];
const data = (n, v = 0x55) => [0xfe, 0x92, 0x00, n, ...new Array(n).fill(v)];
const subsampling = (...ratios) => [0xfe, 0xce, 0x00, 2 + ratios.length, 0x01, ratios.length, ...ratios];
const segment = (...parts) => Uint8Array.from([0x70, 0x00, 0x91, 0x01, 0xff, ...SIZE, ...parts.flat(), 0x93, 0x00, 0x71, 0x00]);
const tile = (x, ...parts) => [0x8c, 0x00, 0xb5, 0x08, 0, 0, 0, x, 0, 0, 0, 0, ...parts.flat(), 0x8d, 0x00];
const tileSize = [0xb6, 0x08, 0, 0, 0, 2, 0, 0, 0, 1];
const includeTile = [0xfe, 0xb8, 0x00, 0x04, 0, 0, 0, 1];

/**
 * Renders a page with one IOCA image.
 * @param {Uint8Array} seg Image segment.
 * @returns {Promise<{items: object[], reasons: string[]}>} Page items and reported reasons.
 */
async function render(seg) {
  const idd = field('D3A6FB', bytes(0x00, uint(2400, 2), uint(2400, 2), uint(4, 2), uint(1, 2)));
  const image = group('D3A8FB', 'IMG00001', group('D3A8C7', 'OEG00001', idd), field('D3EEFB', seg));
  const aeg = group(ID.BAG, 'AEG1', field(ID.PGD, bytes(0x00, 0x00, uint(14400, 2), uint(14400, 2), uint(12240, 3), uint(15840, 3), uint(0, 3))));
  const doc = bytes(field(ID.BDT, ebcdic('TESTDOC', 8)), group(ID.BPG, 'PAGE0001', aeg, image), field(ID.EDT, ebcdic('TESTDOC', 8)));
  const ws = createWorkspace();
  const [f] = await ws.addFiles([createBufferSource(doc, 'test.afp')], 'file');
  const { items } = await ws.getRenderModel(f.id, 1);
  const reasons = ws.getDiagnostics().filter((d) => d.code === 'unsupportedObject').map((d) => d.params.reason);
  return { items: items.filter((i) => i.type === 'image' || i.type === 'placeholder'), reasons };
}

test('an nColor image is a placeholder with a warning, whatever its number of colors', async () => {
  for (const n of [2, 3, 4, 6, 15]) {
    const seg = segment(encoding(0x03), ideSize(n * 8), structure(0x80 | n, ...new Array(n).fill(8)), data(n * 4));
    const { items, reasons } = await render(seg);
    assert.deepEqual(items.map((i) => i.type), ['placeholder'], `${n} colors`);
    assert.deepEqual(reasons, [`IOCA nColor image (${n} colors) not supported`]);
    const part = decodePart(parseIoca(seg).parts[0]);
    assert.ok(part.error && !part.rgba);
  }
});

test('RGB and CMYK images are drawn without a warning', async () => {
  for (const [format, n] of [[0x01, 3], [0x04, 4]]) {
    const { items, reasons } = await render(segment(encoding(0x03), ideSize(n * 8), structure(format, ...new Array(n).fill(8)), data(n * 4)));
    assert.deepEqual([items.map((i) => i.type), reasons], [['image'], []]);
  }
});

test('subsampled IDEs are a placeholder with a warning', async () => {
  const { items, reasons } = await render(segment(encoding(0x03), ideSize(24), subsampling(2, 1, 1, 1, 1, 1), structure(0x12, 8, 8, 8), data(8)));
  assert.deepEqual([items.map((i) => i.type), reasons], [['placeholder'], ['IOCA Image Subsampling not supported']]);
});

test('Image Subsampling without effect, in JPEG and for bilevel images gives no warning', async () => {
  const cases = {
    'all ratios 1': segment(encoding(0x03), ideSize(24), subsampling(1, 1, 1, 1, 1, 1), structure(0x12, 8, 8, 8), data(12)),
    'no ratios': segment(encoding(0x03), ideSize(24), [0xfe, 0xce, 0, 0], structure(0x12, 8, 8, 8), data(12)),
    JPEG: segment(encoding(0x83), ideSize(24), subsampling(2, 1, 1, 1, 1, 1), structure(0x12, 8, 8, 8), data(8)),
    bilevel: segment(encoding(0x03), ideSize(1), subsampling(2, 1), data(1)),
  };
  for (const [name, seg] of Object.entries(cases)) {
    const { items, reasons } = await render(seg);
    assert.deepEqual([items.map((i) => i.type), reasons], [['image'], []], name);
  }
});

test('an included tile is reported, the other tiles are drawn', async () => {
  const seg = segment(tile(0, includeTile), tile(2, tileSize, encoding(0x03), ideSize(1), data(1)));
  assert.deepEqual(parseIoca(seg).parts.map((p) => p.x), [2]);
  const { items, reasons } = await render(seg);
  assert.deepEqual([items.map((i) => i.type), reasons], [['image'], ['IOCA Include Tile not supported (1 of 2 tiles)']]);
});

test('an image of included tiles only is a placeholder', async () => {
  const { items, reasons } = await render(segment(tile(0, includeTile), tile(2, includeTile)));
  assert.deepEqual([items.map((i) => i.type), reasons], [['placeholder'], ['IOCA Include Tile not supported (2 of 2 tiles)']]);
});

test('nColor or subsampling in one tile does not carry over to the next', () => {
  const parts = parseIoca(segment(
    tile(0, tileSize, encoding(0x03), ideSize(48), structure(0x86, 8, 8, 8, 8, 8, 8), subsampling(2, 1), data(12)),
    tile(2, tileSize, encoding(0x03), ideSize(24), structure(0x01, 8, 8, 8), data(6)),
  )).parts;
  assert.deepEqual(parts.map((p) => [p.nColor, p.subsampled]), [[6, true], [0, false]]);
  assert.equal(decodePart(parts[1]).error, null);
});
