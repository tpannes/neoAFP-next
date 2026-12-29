/**
 * Draws image items (IM images, IOCA images, embedded JPEG/PNG/GIF/TIFF): asks the parser worker
 * once per image for its pixels — 1-bit rows (bilevel), RGBA, or JPEG/PNG/GIF bytes that the
 * browser decodes with createImageBitmap (FR-013) — and caches the result as a drawable image.
 */

import { registerItemRenderer } from './canvas-renderer.js';
import { DrawableCache } from './drawable-cache.js';
import { toRgba } from '../../lib/ioca/color.js';
import { withSvgSize } from '../../lib/objcontainer/svg.js';

/** imageRef and colors → drawable image (or null if it cannot be shown). */
const cache = new DrawableCache();

/**
 * Creates a canvas of a given size (OffscreenCanvas where available).
 * @param {number} width Width.
 * @param {number} height Height.
 * @returns {OffscreenCanvas|HTMLCanvasElement} Canvas.
 */
function makeCanvas(width, height) {
  return typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height)
    : Object.assign(document.createElement('canvas'), { width, height });
}

/**
 * AFPC PNG Subset: every point with an alpha value of 1–255 is foreground and fully opaque, only
 * alpha 0 is transparent (Presentation Object Subsets for AFP, "Transparency"; MO:DCA registry
 * "AFPC PNG Subset"). The browser would blend partly transparent points instead.
 * @param {ImageBitmap} bitmap Decoded PNG.
 * @returns {CanvasImageSource} Image with alpha 0 or 255 only.
 */
function opaqueAlpha(bitmap) {
  const canvas = makeCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0);
  const img = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  const d = img.data;
  let changed = false;
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] !== 0 && d[i] !== 255) { d[i] = 255; changed = true; }
  }
  if (!changed) return bitmap;
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Reads "#rrggbb" as [r, g, b].
 * @param {string|null|undefined} hex Color.
 * @returns {[number, number, number]|null} Components, or null.
 */
function rgbOf(hex) {
  return typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex) ? [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) : null;
}

/**
 * Draws a grayscale image in a color (MO:DCA Color Specification on an Include Object or CDD,
 * "grayscale: … the color that is to be grayscaled"): 0 % (white) stays color of medium, 100 %
 * (black) becomes the color, in between proportionally.
 * @param {CanvasImageSource & {width: number, height: number}} image Grayscale image.
 * @param {string} hex Color.
 * @returns {CanvasImageSource} Tinted image.
 */
function tinted(image, hex) {
  const [cr, cg, cb] = rgbOf(hex) ?? [0, 0, 0];
  const canvas = makeCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const img = ctx.getImageData(0, 0, image.width, image.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const w = d[i] / 255; // gray level: 1 = white
    d[i] = cr + (255 - cr) * w;
    d[i + 1] = cg + (255 - cg) * w;
    d[i + 2] = cb + (255 - cb) * w;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Loads an SVG object as an image of its presentation space. As an image the browser runs no
 * scripts and loads no external resources, as the AFPC SVG Subset requires.
 * @param {Uint8Array} bytes SVG text (UTF-8).
 * @param {{width: number, height: number}|null} size Presentation space in CSS pixels.
 * @returns {Promise<HTMLImageElement|null>} Image, or null if it cannot be shown.
 */
async function svgImage(bytes, size) {
  if (typeof Image === 'undefined') return null;
  let text = new TextDecoder().decode(bytes);
  if (size) text = withSvgSize(text, size.width, size.height);
  const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Turns pixel data from the worker into a drawable image.
 * @param {object} px Pixels from getImagePixels.
 * @param {{color?: string|null, tint?: string|null, svgSize?: {width: number, height: number}|null}} [options]
 *   color: color of the significant points of a bilevel image (IDD or Include Object); tint: color
 *   that a grayscale image is drawn in (Include Object or CDD Color Specification: black → the
 *   color, white → paper); svgSize: presentation space of an SVG object in CSS pixels.
 * @returns {Promise<CanvasImageSource|null>} Image.
 */
async function toDrawable(px, { color = null, tint = null, svgSize = null } = {}) {
  if (px.tiles) return composeTiles(px, color);
  if (px.mimeType === 'image/svg+xml') return svgImage(px.encodedBytes, svgSize);
  if (px.encodedBytes || px.jpegBytes) {
    const bytes = px.encodedBytes ?? px.jpegBytes;
    const bitmap = await createImageBitmap(new Blob([bytes], { type: px.mimeType ?? 'image/jpeg' }));
    const image = px.mimeType === 'image/png' ? opaqueAlpha(bitmap) : bitmap;
    return tint ? tinted(image, tint) : image;
  }
  if (px.rgba && tint) {
    const canvas = makeCanvas(px.width, px.height);
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(px.width, px.height);
    img.data.set(px.rgba);
    ctx.putImageData(img, 0, 0);
    return tinted(canvas, tint);
  }
  if (!px.width || !px.height) return null;
  const canvas = makeCanvas(px.width, px.height);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(px.width, px.height);
  if (px.rgba) {
    img.data.set(px.rgba);
  } else if (px.bilevel) {
    const { bits, rowBytes } = px.bilevel;
    const [r, g, b] = rgbOf(color) ?? px.color ?? [0, 0, 0];
    for (let y = 0; y < px.height; y++) {
      for (let x = 0; x < px.width; x++) {
        if ((bits[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1) {
          const p = (y * px.width + x) * 4;
          img.data[p] = r;
          img.data[p + 1] = g;
          img.data[p + 2] = b;
          img.data[p + 3] = 255;
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Draws a 1-bit bitmap into RGBA image data (1 = color, 0 = transparent).
 * @param {ImageData} img Target.
 * @param {{rowBytes: number, bits: Uint8Array}} bm Bitmap.
 * @param {number} width Width.
 * @param {number} height Height.
 * @param {[number, number, number]} color Color of 1 bits.
 * @returns {void}
 */
function paintBits(img, bm, width, height, color) {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if ((bm.bits[y * bm.rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1) {
        const p = (y * width + x) * 4;
        img.data[p] = color[0];
        img.data[p + 1] = color[1];
        img.data[p + 2] = color[2];
        img.data[p + 3] = 255;
      }
    }
  }
}

/**
 * Decodes one encoded image per color band (e.g. CMYK as four grayscale JPEGs) and combines them.
 * @param {{width: number, height: number, encodedPlanes: Uint8Array[], space: string,
 *   mimeType?: string}} t Tile.
 * @returns {Promise<Uint8ClampedArray>} RGBA pixels.
 */
async function combinePlanes(t) {
  const planes = [];
  for (const bytes of t.encodedPlanes) {
    const bitmap = await createImageBitmap(new Blob([bytes], { type: t.mimeType ?? 'image/jpeg' }));
    const canvas = makeCanvas(t.width, t.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, t.width, t.height);
    const rgba = ctx.getImageData(0, 0, t.width, t.height).data;
    const plane = new Uint8Array(t.width * t.height);
    for (let i = 0; i < plane.length; i++) plane[i] = rgba[i * 4];
    planes.push(plane);
  }
  return toRgba({ width: t.width, height: t.height, space: t.space, planes, interleaved: false });
}

/**
 * Builds one image from IOCA tiles (RGBA, bilevel, JPEG or one JPEG per color band), applying
 * transparency masks.
 * @param {{width: number, height: number, tiles: object[]}} px Image from getImagePixels.
 * @param {string|null} [color] Color of bilevel points (a tile's Tile Set Color wins).
 * @returns {Promise<CanvasImageSource|null>} Composed image.
 */
async function composeTiles(px, color = null) {
  if (!px.width || !px.height) return null;
  // TIFF Orientation (JPEG tiles): compose in the stored size, then turn (lib tiff.js oriented).
  const o = px.orientation ?? 1;
  const swap = o >= 5;
  const canvas = makeCanvas(swap ? px.height : px.width, swap ? px.width : px.height);
  const ctx = canvas.getContext('2d');
  for (const t of px.tiles) {
    if (!t.width || !t.height) continue;
    // A tile with RELRES 2 has half the resolution of the presentation space: it covers twice
    // its size in image points (IOCA "Tile Size").
    const r = t.relres ?? 1;
    const w = t.width * r;
    const h = t.height * r;
    const tile = makeCanvas(w, h);
    const tctx = tile.getContext('2d');
    if (t.encodedPlanes || t.encodedBytes) {
      let source;
      try {
        if (t.encodedPlanes) {
          source = makeCanvas(t.width, t.height);
          const sctx = source.getContext('2d');
          const img = sctx.createImageData(t.width, t.height);
          img.data.set(await combinePlanes(t));
          sctx.putImageData(img, 0, 0);
        } else {
          source = await createImageBitmap(new Blob([t.encodedBytes], { type: t.mimeType ?? 'image/jpeg' }));
        }
      } catch {
        continue;
      }
      // JPEG tile data is padded on the left and top to the next 8-pixel boundary of the tile
      // resolution (XOFFSET, YOFFSET mod 8 × RELRES in presentation space points) and on the
      // right and bottom; the padding is discarded (IOCA "Tile Size", note 6).
      const padX = t.encodedBytes ? (t.x ?? 0) % (8 * r) : 0;
      const padY = t.encodedBytes ? (t.y ?? 0) % (8 * r) : 0;
      tctx.drawImage(source, -padX, -padY, source.width * r, source.height * r);
    } else if (t.solid) {
      // Solid Fill Rectangle: the whole tile in its Tile Set Color, else the bilevel color.
      tctx.fillStyle = t.color ?? color ?? '#000000';
      tctx.fillRect(0, 0, w, h);
    } else {
      const source = makeCanvas(t.width, t.height);
      const sctx = source.getContext('2d');
      const img = sctx.createImageData(t.width, t.height);
      if (t.rgba) img.data.set(t.rgba.subarray(0, img.data.length));
      else if (t.bilevel) paintBits(img, t.bilevel, t.width, t.height, rgbOf(t.color) ?? rgbOf(color) ?? [0, 0, 0]);
      sctx.putImageData(img, 0, 0);
      tctx.drawImage(source, 0, 0, w, h);
    }
    if (t.mask) {
      const img = tctx.getImageData(0, 0, w, h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const on = y < t.mask.height && x < t.mask.width && (t.mask.bits[y * t.mask.rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1;
          if (!on) img.data[(y * w + x) * 4 + 3] = 0;
        }
      }
      tctx.putImageData(img, 0, 0);
    }
    ctx.drawImage(tile, t.x, t.y);
  }
  return o > 1 ? turned(canvas, o) : canvas;
}

/**
 * Turns an image as the TIFF Orientation tag says (2 mirrored, 3 turned 180°, 4 flipped, 5–8 with
 * rows and columns swapped; TIFF 6.0 §8).
 * @param {CanvasImageSource & {width: number, height: number}} src Image as stored.
 * @param {number} o Orientation 2–8.
 * @returns {OffscreenCanvas|HTMLCanvasElement} Turned image.
 */
function turned(src, o) {
  const w = src.width;
  const h = src.height;
  const swap = o >= 5;
  const out = makeCanvas(swap ? h : w, swap ? w : h);
  const ctx = out.getContext('2d');
  // Maps a stored pel (x, y) to the shown one, as in tiff.js: [a c e; b d f].
  const m = { 2: [-1, 0, 0, 1, w, 0], 3: [-1, 0, 0, -1, w, h], 4: [1, 0, 0, -1, 0, h], 5: [0, 1, 1, 0, 0, 0],
    6: [0, 1, -1, 0, h, 0], 7: [0, -1, -1, 0, h, w], 8: [0, -1, 1, 0, 0, w] }[o];
  ctx.setTransform(...m);
  ctx.drawImage(src, 0, 0);
  return out;
}

/**
 * Decodes the image of an image item, in the colors that the item asks for (PDF export).
 * @param {import('../worker-client.js').WorkerClient} client Worker client.
 * @param {object} item Image item.
 * @returns {Promise<CanvasImageSource|null>} Image, or null if it cannot be shown.
 */
export async function decodedImage(client, item) {
  const px = item.inline ?? await client.call('getImagePixels', item.imageRef);
  return toDrawable(px, { color: item.imageColor ?? null, tint: item.grayTint ?? null, svgSize: item.svgSize ?? null });
}

/** Images whose pixels come inside the render model (e.g. GOCA images), cached per item. */
const inlineCache = new WeakMap();

registerItemRenderer('image', async (ctx, item, renderer) => {
  if (item.inline) {
    if (!inlineCache.has(item.inline)) {
      const color = item.inline.color ?? '#000000';
      const rgb = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
      inlineCache.set(item.inline, toDrawable({ ...item.inline, color: rgb }));
    }
    const image = await inlineCache.get(item.inline);
    if (image) {
      ctx.save();
      // Turned with a rotated overlay or page (render/transform.js): about the rectangle origin.
      ctx.translate(item.rect.x, item.rect.y);
      if (item.rotation) ctx.rotate((item.rotation * Math.PI) / 180);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high'; // downscaled 1-bit scans stay sharp instead of grainy
      ctx.drawImage(image, 0, 0, item.rect.width, item.rect.height);
      ctx.restore();
    }
    return;
  }
  // The same image can be included with different colors (Include Object Color Specification).
  const key = `${item.imageRef}|${item.imageColor ?? ''}|${item.grayTint ?? ''}|${item.svgSize ? `${item.svgSize.width}x${item.svgSize.height}` : ''}`;
  const image = await cache.get(key, () => renderer.client.request({ method: 'getImagePixels', args: [item.imageRef], priority: 'high' })
    .then((px) => toDrawable(px, { color: item.imageColor ?? null, tint: item.grayTint ?? null, svgSize: item.svgSize ?? null })).catch(() => null));
  if (!image) return;
  const { x, y, width, height } = item.rect;
  ctx.save();
  if (item.clip) {
    ctx.beginPath();
    ctx.rect(item.clip.x, item.clip.y, item.clip.width, item.clip.height);
    ctx.clip();
  }
  ctx.translate(x, y);
  if (item.rotation) ctx.rotate((item.rotation * Math.PI) / 180);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high'; // downscaled 1-bit scans stay sharp instead of grainy
  ctx.drawImage(image, 0, 0, width, height);
  ctx.restore();
});

/**
 * Forgets cached images (after files were closed or resources added).
 * @returns {void}
 */
export function clearImageCache() {
  cache.clear();
}
