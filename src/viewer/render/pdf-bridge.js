/**
 * pdf.js bridge (task T087, research R7): draws PDF documents embedded in AFP object containers.
 *
 * pdf.js (vendored in vendor/pdfjs/, the only third-party code) is loaded only when a page with a
 * PDF is shown. PDFs are opened from bytes only; character maps, standard fonts, WebAssembly
 * decoders and ICC profiles come from the vendored folders, so no request leaves the site
 * (FR-004). JavaScript inside PDFs is not evaluated (`isEvalSupported: false`).
 */

import { registerItemRenderer } from './canvas-renderer.js';
import { DrawableCache } from './drawable-cache.js';

const VENDOR = new URL('../../../vendor/pdfjs/', import.meta.url);

/** @type {Promise<object>|null} The pdf.js module once loaded. */
let pdfjs = null;
/** objectRef → Promise of a PDF document. */
const documents = new Map();
/** "objectRef|page|box|width|transparent|read" → rendered canvas. */
const pages = new DrawableCache();

/**
 * Loads pdf.js on first use.
 * @returns {Promise<object>} The pdf.js module.
 */
function loadPdfJs() {
  if (!pdfjs) {
    pdfjs = import(new URL('pdf.mjs', VENDOR).href).then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = new URL('pdf.worker.mjs', VENDOR).href;
      return mod;
    });
  }
  return pdfjs;
}

/**
 * Opens an embedded PDF once.
 * @param {import('../worker-client.js').WorkerClient} client Worker client.
 * @param {string} objectRef Object container reference.
 * @returns {Promise<object>} pdf.js document.
 */
function openDocument(client, objectRef) {
  if (!documents.has(objectRef)) {
    const opened = (async () => {
      const lib = await loadPdfJs();
      const { bytes } = await client.request({ method: 'getEmbeddedObjectBytes', args: [objectRef], priority: 'high' });
      return lib.getDocument({
        data: bytes,
        isEvalSupported: false,
        enableScripting: false,
        cMapUrl: new URL('cmaps/', VENDOR).href,
        cMapPacked: true,
        standardFontDataUrl: new URL('standard_fonts/', VENDOR).href,
        wasmUrl: new URL('wasm/', VENDOR).href,
        iccUrl: new URL('iccs/', VENDOR).href,
      }).promise;
    })();
    documents.set(objectRef, opened);
    // Not kept when it fails: the next use tries again.
    opened.catch(() => documents.delete(objectRef));
  }
  return documents.get(objectRef);
}

/**
 * Renders what is shown of a PDF page into a canvas of about the given pixel width.
 * @param {import('../worker-client.js').WorkerClient} client Worker client.
 * @param {object} item Item of type 'pdf': reference of the object, page (1-based), box of the page that is
 *   shown (pdf.js takes the crop box), transparent background (also image masks: JBIG2, T311).
 * @param {number} pixelWidth Target width in device pixels.
 * @param {boolean} [read] The pixels are read afterwards (AFP compare): the same page must always
 *   give the same pixels. While pdf.js is still reading a page, edges differ slightly from one
 *   time to the next; drawn again from the complete page they are the same.
 * @returns {Promise<HTMLCanvasElement>} Rendered page.
 */
export function renderPage(client, { objectRef, pageNumber = 1, box = null, transparent = false }, pixelWidth, read = false) {
  const bucket = Math.max(64, Math.ceil(pixelWidth / 128) * 128); // reuse renders of similar size
  const key = `${objectRef}|${pageNumber}|${box}|${bucket}|${transparent}|${read}`;
  return pages.get(key, async () => {
    const doc = await openDocument(client, objectRef);
    const page = await doc.getPage(Math.min(Math.max(1, pageNumber), doc.numPages));
    const base = page.getViewport({ scale: 1 });
    const [x0, y0, x1, y1] = box ? base.convertToViewportRectangle(box) : [0, 0, base.width, base.height];
    const scale = bucket / Math.abs(x1 - x0);
    const viewport = page.getViewport({ scale, offsetX: -Math.min(x0, x1) * scale, offsetY: -Math.min(y0, y1) * scale });
    const canvas = document.createElement('canvas');
    canvas.width = bucket;
    canvas.height = Math.max(1, Math.round(Math.abs(y1 - y0) * scale));
    const canvasContext = canvas.getContext('2d', { willReadFrequently: read });
    const draw = () => page.render({ canvas, canvasContext, viewport, ...(transparent ? { background: 'rgba(0,0,0,0)' } : {}) }).promise;
    await draw();
    if (read) {
      canvasContext.clearRect(0, 0, canvas.width, canvas.height);
      await draw();
    }
    return canvas;
  });
}

registerItemRenderer('pdf', async (ctx, item, renderer) => {
  const { x, y, width, height } = item.rect;
  const scale = ctx.getTransform().a; // device pixels per page unit
  let canvas;
  try {
    canvas = await renderPage(renderer.client, item, width * scale, Boolean(ctx.getContextAttributes?.().willReadFrequently));
  } catch {
    ctx.save();
    ctx.strokeStyle = '#b91c1c';
    ctx.lineWidth = 10;
    ctx.strokeRect(x, y, width, height);
    ctx.restore();
    return;
  }
  ctx.save();
  if (item.clip) {
    ctx.beginPath();
    ctx.rect(item.clip.x, item.clip.y, item.clip.width, item.clip.height);
    ctx.clip();
  }
  ctx.translate(x, y);
  if (item.rotation) ctx.rotate((item.rotation * Math.PI) / 180);
  ctx.drawImage(canvas, 0, 0, width, height);
  ctx.restore();
});
