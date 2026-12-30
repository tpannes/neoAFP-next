/**
 * Draws pages for the comparison into pixels, at a fixed resolution that does not depend on the
 * zoom (FR-020), with the renderer the viewer uses.
 */

/** Page units per inch. */
const UNITS = 1440;
/** Pixels at most; larger pages are refused (the pair is then shown as failed). */
const MAX_PIXELS = 6e7;

/**
 * Draws a page.
 * @param {import('../render/canvas-renderer.js').CanvasRenderer} renderer Renderer.
 * @param {{widthUnits: number, heightUnits: number, items: object[]}} model Render model.
 * @param {number} dpi Resolution.
 * @returns {Promise<{width: number, height: number, pixels: Uint8ClampedArray}>} The page (RGBA).
 */
export async function rasterPage(renderer, model, dpi) {
  const scale = dpi / UNITS;
  if (model.widthUnits * scale * model.heightUnits * scale > MAX_PIXELS) throw new RangeError('page too large to compare');
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
  // Asked for first, so that the browser keeps the canvas where its pixels can be read quickly.
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  await renderer.draw(canvas, model, { scale });
  const { width, height, data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width, height, pixels: data };
}
