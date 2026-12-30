/**
 * What the PDF export needs from the browser (PdfSource, src/lib/export/pdf/pdf-export.js): the
 * substitute fonts, characters drawn with fonts of the system, and pixels of images that only the
 * browser or pdf.js can decode.
 */

import { decodedImage } from '../render/image-renderer.js';
import { renderPage } from '../render/pdf-bridge.js';

/** Resolution of drawn vector images and pages of embedded PDFs (dots per inch). */
const DRAWN_DPI = 300;
/** Most pixels of a drawn image: browsers refuse much larger canvases. */
const MOST_PIXELS = 1e8;
/** Size of characters drawn as bitmaps, in pels per em (as a font of 10 points at 1440 dpi). */
const EM_PELS = 200;

/** Substitute fonts: the ones delivered with pdf.js, which may be embedded. */
const FONT_FILES = { serif: 'FoxitSerif.pfb', 'sans-serif': 'LiberationSans-Regular.ttf', monospace: 'FoxitFixed.pfb' };
const FONT_FOLDER = new URL('../../../vendor/pdfjs/standard_fonts/', import.meta.url);

/**
 * Loads a substitute font.
 * @param {string} family 'serif', 'sans-serif' or 'monospace'.
 * @returns {Promise<{name: string, bytes: Uint8Array}|null>} Font file, or null if it cannot be loaded.
 */
async function substituteFont(family) {
  const file = FONT_FILES[family] ?? FONT_FILES['sans-serif'];
  try {
    const answer = await fetch(new URL(file, FONT_FOLDER));
    return answer.ok ? { name: file.replace(/\.\w+$/, ''), bytes: new Uint8Array(await answer.arrayBuffer()) } : null;
  } catch {
    return null;
  }
}

/**
 * Draws a character with a font of the system as 1-bit bitmap.
 * @param {string} char Character.
 * @param {string} family Generic font family.
 * @returns {object|null} Bitmap with its place relative to the baseline, or null if nothing is drawn.
 */
function drawChar(char, family) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const font = `${EM_PELS}px ${family}`;
  ctx.font = font;
  const m = ctx.measureText(char);
  const a = Math.floor(-m.actualBoundingBoxLeft);
  const top = Math.ceil(m.actualBoundingBoxAscent);
  const width = Math.ceil(m.actualBoundingBoxRight) - a;
  const height = Math.ceil(m.actualBoundingBoxDescent) + top;
  if (!(width > 0) || !(height > 0)) return null;
  canvas.width = width;
  canvas.height = height;
  ctx.font = font;
  ctx.fillText(char, -a, top);
  const { data } = ctx.getImageData(0, 0, width, height);
  const rowBytes = Math.ceil(width / 8);
  const bits = new Uint8Array(rowBytes * height);
  for (let i = 0; i < width * height; i++) {
    const x = i % width;
    if (data[i * 4 + 3] >= 128) bits[((i - x) / width) * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
  }
  return { width, height, rowBytes, bits, a, baseOffset: top, advance: m.width, emPels: EM_PELS };
}

/**
 * Reads the pixels of an image.
 * @param {CanvasImageSource} image Image.
 * @param {number} width Width in pixels.
 * @param {number} height Height in pixels.
 * @returns {{width: number, height: number, rgba: Uint8ClampedArray}} Pixels.
 */
function pixels(image, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, width, height);
  return { width, height, rgba: ctx.getImageData(0, 0, width, height).data };
}

/**
 * Creates the source for an export.
 * @param {import('../worker-client.js').WorkerClient} client Worker client.
 * @returns {import('../../lib/export/pdf/pdf-export.js').PdfSource} Source.
 */
export function pdfSource(client) {
  return {
    call: (method, ...args) => client.call(method, ...args),
    substituteFont,
    drawChar,
    pixelsOf: async (item) => {
      const [w, h] = [item.rect.width, item.rect.height].map((v) => Math.max(1, Math.round((v * DRAWN_DPI) / 1440)));
      const shrink = Math.min(1, Math.sqrt(MOST_PIXELS / (w * h)));
      if (item.type === 'pdf') {
        const page = await renderPage(client, item.objectRef, item.pageNumber ?? 1, w * shrink, item.transparent, true);
        return pixels(page, page.width, page.height);
      }
      const image = await decodedImage(client, item);
      if (!image) return null;
      // Only SVG comes as image element; it is drawn as large as it is printed.
      if (image instanceof HTMLImageElement) return pixels(image, Math.max(1, Math.round(w * shrink)), Math.max(1, Math.round(h * shrink)));
      return pixels(image, image.width, image.height);
    },
  };
}
