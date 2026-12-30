/**
 * Draws pages for the comparison into pixels, at a fixed resolution that does not depend on the
 * zoom (FR-020), with the renderer the viewer uses.
 */

/** Page units per inch. */
const UNITS = 1440;
/** Pixels at most; larger pages are refused (the pair is then shown as failed). */
const MAX_PIXELS = 6e7;
/** Change of a color channel up to which a browser's own changes can be told from real ones. */
const MAX_NOISE = 4;

/** Result of readbackNoise, measured once. */
let noise = null;

/**
 * Creates a canvas that need not be on the page.
 * @returns {OffscreenCanvas|HTMLCanvasElement} Canvas.
 */
function newCanvas() {
  return typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
}

/**
 * Measures how far the browser changes pixels when a page reads them back. Browsers do so against
 * fingerprinting: Brave always, others in private windows or with strict settings; mostly it is
 * one step of a color channel in a few hundred pixels. Stripes of several colors are drawn,
 * because a canvas of one color may be left alone.
 * @returns {number} Largest change of a color channel (0 = the pixels come back as drawn).
 */
function measureNoise() {
  const size = 256;
  const canvas = newCanvas();
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const colors = [[255, 255, 255], [0, 0, 0], [16, 128, 200], [240, 90, 30]];
  for (let x = 0; x < size; x++) {
    ctx.fillStyle = `rgb(${colors[x % colors.length].join(' ')})`;
    ctx.fillRect(x, 0, 1, size);
  }
  const { data } = ctx.getImageData(0, 0, size, size);
  let most = 0;
  for (let i = 0; i < data.length; i += 4) {
    const color = colors[((i / 4) % size) % colors.length];
    for (let n = 0; n < 3; n++) most = Math.max(most, Math.abs(data[i + n] - color[n]));
  }
  return most;
}

/**
 * Steps of a color channel by which two equal pixels can differ after the browser changed them:
 * up to its largest change in each of the two pages, in opposite directions.
 * @returns {number} Steps (0 in browsers that change nothing).
 */
export function readbackNoise() {
  noise ??= measureNoise();
  return 2 * noise;
}

/**
 * Draws a page.
 * @param {import('../render/canvas-renderer.js').CanvasRenderer} renderer Renderer.
 * @param {{widthUnits: number, heightUnits: number, items: object[]}} model Render model.
 * @param {number} dpi Resolution.
 * @returns {Promise<{width: number, height: number, pixels: Uint8ClampedArray}>} The page (RGBA).
 * @throws {Error} When the page is too large, or the browser does not give its real pixels.
 */
export async function rasterPage(renderer, model, dpi) {
  const scale = dpi / UNITS;
  if (model.widthUnits * scale * model.heightUnits * scale > MAX_PIXELS) throw new RangeError('page too large to compare');
  // With "resist fingerprinting" Firefox returns made-up pixels: no result is better than a wrong one.
  if (readbackNoise() > 2 * MAX_NOISE) throw new Error('the browser does not let the page read its pixels');
  const canvas = newCanvas();
  // Asked for first, so that the browser keeps the canvas where its pixels can be read quickly.
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  await renderer.draw(canvas, model, { scale });
  const { width, height, data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width, height, pixels: data };
}
