/**
 * Glyph images: kept in main memory for the comparison only. On the screen, such images come out
 * paler when they are scaled down.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GlyphCache } from '../../src/viewer/render/glyph-cache.js';

test('glyph images are kept in main memory only for canvases whose pixels are read', async (t) => {
  const settings = [];
  const before = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class {
    getContext(type, options) {
      settings.push(Boolean(options?.willReadFrequently));
      return { createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} };
    }
  };
  t.after(() => { globalThis.OffscreenCanvas = before; });
  const glyph = { id: 'A', width: 8, height: 1, rowBytes: 1, bits: Uint8Array.of(0xf0) };
  const cache = new GlyphCache({ request: async () => ({ resolution: 240, glyphs: [glyph] }) });
  await cache.load('font', ['A']);
  const screen = cache.get('font', 'A', '#000000');
  const read = cache.get('font', 'A', '#000000', true);
  assert.deepEqual(settings, [false, true]);
  assert.notEqual(screen.image, read.image);
  assert.equal(cache.get('font', 'A', '#000000').image, screen.image, 'made once');
});
