/**
 * Images of a PDF file (ISO 32000-1, 8.9), without loss and in their own resolution:
 *
 * - bilevel images as image masks, painted in the image color; their 0 pels stay transparent;
 * - JPEG data that the page shows as it is, JPEG 2000 and JBIG2 data: taken over unchanged;
 * - other pixels compressed with a row predictor, with a soft mask where they are transparent.
 *
 * Pages of embedded PDFs are copied as they are where that is possible (embedded-pages.js). What the
 * library cannot decode itself (PNG, GIF, SVG, JPEG with adjustments, tiles, the other PDF pages) comes
 * as pixels from `source.pixelsOf`.
 */

import { jpegSegments, isFrameMarker } from '../../objcontainer/jpeg-markers.js';
import { isJp2File } from '../../objcontainer/image-pdf.js';
import { packedRows } from './fonts.js';
import { jpxFitsArchive, usableProfile } from './archive.js';
import { EmbeddedPages } from './embedded-pages.js';

/**
 * @typedef {object} PdfImage
 * @property {number} ref Object number of the image.
 * @property {string|null} color Color an image mask is painted in ("#rrggbb"); null for other images.
 * @property {number[]} [size] Width and height of a form in points: the original page of an embedded PDF.
 * @property {string} [reason] Why a page of an embedded PDF became an image.
 */

/**
 * Reads the EXIF orientation of a JPEG (TIFF tag 274 in the first directory).
 * @param {Uint8Array} d Data of an APP1 segment.
 * @returns {number} Orientation 1–8; 1 also when there is none.
 */
function exifOrientation(d) {
  if (String.fromCharCode(...d.subarray(0, 4)) !== 'Exif' || d.length < 14) return 1;
  const view = new DataView(d.buffer, d.byteOffset + 6, d.length - 6);
  const little = view.getUint16(0) === 0x4949;
  try {
    const at = view.getUint32(4, little);
    for (let i = 0, n = view.getUint16(at, little); i < n; i++) {
      if (view.getUint16(at + 2 + 12 * i, little) === 274) return view.getUint16(at + 10 + 12 * i, little);
    }
  } catch {
    // A damaged directory gives no orientation.
  }
  return 1;
}

/**
 * Tells how a JPEG can go into the PDF unchanged (DCTDecode, 7.4.8): gray or three colors with 8 bits,
 * complete, not turned, and clearly YCbCr or RGB, because programs guess differently otherwise.
 * @param {Uint8Array} d JPEG data.
 * @returns {{width: number, height: number, components: 1|3, profile: Uint8Array|null}|null} Size,
 *   number of colors and ICC profile, or null if it has to be decoded.
 */
export function plainJpeg(d) {
  let frame = null;
  let named = false;
  const profile = [];
  for (const { marker, data } of jpegSegments(d)) {
    const tag = String.fromCharCode(...data.subarray(0, 11));
    if (isFrameMarker(marker)) {
      // Baseline, extended and progressive (SOF0–SOF2)
      if (marker > 0xc2 || data[0] !== 8 || data.length < 6) return null;
      frame = { height: (data[1] << 8) | data[2], width: (data[3] << 8) | data[4], components: data[5] };
    } else if (marker === 0xe0 && tag.startsWith('JFIF')) named = true;
    else if (marker === 0xee && tag.startsWith('Adobe')) named = true;
    else if (marker === 0xe1 && exifOrientation(data) !== 1) return null;
    else if (marker === 0xe2 && tag === 'ICC_PROFILE') {
      // The parts are numbered from 1 (ICC.1, annex B.4); without a number the profile is damaged.
      if (!(data[12] > 0)) return null;
      profile[data[12] - 1] = data.subarray(14);
    }
  }
  if (!frame?.width || !frame.height || !(frame.components === 1 || (frame.components === 3 && named))) return null;
  let complete = false;
  for (let i = d.length - 2; i >= Math.max(0, d.length - 1024) && !complete; i--) complete = d[i] === 0xff && d[i + 1] === 0xd9;
  if (!complete) return null;
  let icc = null;
  if (profile.length) {
    if (Array.from(profile).some((p) => !p)) return null;
    icc = new Uint8Array(profile.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of profile) { icc.set(p, at); at += p.length; }
    if (!usableProfile(icc, frame.components)) return null;
  }
  return { ...frame, profile: icc };
}

/**
 * Prepares rows of samples for compression: each byte as difference to the one above (PNG
 * predictor "Up", 7.4.4.4).
 * @param {Uint8Array} samples Samples.
 * @param {number} rowBytes Bytes per row.
 * @returns {Uint8Array} Rows, each after its predictor number.
 */
export function predicted(samples, rowBytes) {
  const rows = samples.length / rowBytes;
  const out = new Uint8Array(samples.length + rows);
  for (let y = 0; y < rows; y++) {
    const to = y * (rowBytes + 1);
    const from = y * rowBytes;
    out[to] = 2;
    for (let x = 0; x < rowBytes; x++) out[to + 1 + x] = samples[from + x] - (y ? samples[from - rowBytes + x] : 0);
  }
  return out;
}

/**
 * The images of a file.
 */
export class PdfImages {
  /**
   * Begins without images.
   * @param {import('./file.js').PdfFile} file File.
   * @param {import('./pdf-export.js').PdfSource} source Where images come from.
   */
  constructor(file, source) {
    this.file = file;
    this.source = source;
    this.pages = new EmbeddedPages(file, source);
    /** @type {Map<string, Promise<PdfImage|null>>} Images that were asked for, also those that failed. */
    this.known = new Map();
  }

  /**
   * Gives the image of a render item, writing it when it is new.
   * @param {object} item Item of type 'image' or 'pdf'.
   * @returns {Promise<PdfImage|null>} Image, or null if it cannot be shown.
   */
  async image(item) {
    if (item.inline) return this.#pixels(item.inline, item, item.inline.color ?? null);
    // What is drawn for the export depends on its size on the page, and on whether it gets white paper.
    const drawn = item.rect ? `${Math.round(item.rect.width)}x${Math.round(item.rect.height)}` : '';
    const size = item.svgSize ? `${item.svgSize.width}x${item.svgSize.height}|${drawn}` : '';
    const key = item.type === 'pdf' ? `${item.objectRef}|${item.pageNumber ?? 1}|${item.box}|${drawn}|${Boolean(item.transparent)}`
      : `${item.imageRef}|${item.imageColor ?? ''}|${item.grayTint ?? ''}|${size}`;
    if (!this.known.has(key)) {
      this.known.set(key, item.type === 'pdf' ? this.#document(item)
        : (async () => this.#pixels(await this.source.call('getImagePixels', item.imageRef), item))());
    }
    return this.known.get(key);
  }

  /**
   * An image that is a page of a document for the viewer: original JPEG 2000 and JBIG2 data, or the page
   * of an embedded PDF, as it is or drawn.
   * @param {object} item Item of type 'pdf'.
   * @returns {Promise<PdfImage|null>} Image.
   */
  async #document(item) {
    const own = await this.source.call('getEncodedImage', item.objectRef);
    // JPXDecode takes JP2 files, which name their colors (7.4.9); a bare codestream is decoded.
    const fits = own?.filter !== 'JPXDecode' || (this.file.archive ? jpxFitsArchive : isJp2File)(own.data);
    if (!own) {
      const page = await this.pages.form(item);
      if (!page.reason) return { ref: page.ref, color: null, size: page.size };
      const drawn = await this.#decoded(item);
      return drawn && { ...drawn, reason: page.reason };
    }
    if (!fits) return this.#decoded(item);
    const kind = own.imageMask ? '/ImageMask true/BitsPerComponent 1' : '';
    const ref = this.file.shared(`/Type/XObject/Subtype/Image/Width ${own.width}/Height ${own.height}${kind}/Filter/${own.filter}`, own.data);
    return { ref, color: own.imageMask ? '#000000' : null };
  }

  /**
   * An image given by getImagePixels.
   * @param {object} px Pixels.
   * @param {object} item Its item.
   * @param {string|null} [color] Color of a bilevel image that the item does not give.
   * @returns {Promise<PdfImage|null>} Image.
   */
  async #pixels(px, item, color = null) {
    const tint = item.grayTint ?? null;
    let plain = px;
    let own = null;
    if (px.tiles) {
      // One tile that is the whole image is like an image without tiles.
      const t = px.tiles.length === 1 && (px.orientation ?? 1) === 1 ? px.tiles[0] : null;
      if (!t || t.x || t.y || (t.relres ?? 1) !== 1 || t.mask || t.solid || t.encodedPlanes || t.width !== px.width || t.height !== px.height) return this.#decoded(item);
      plain = t;
      own = t.color ?? null;
    }
    const { width, height } = plain;
    if (plain.bilevel && !tint) {
      if (!width || !height) return null;
      const rgb = Array.isArray(px.color) ? `#${px.color.map((c) => c.toString(16).padStart(2, '0')).join('')}` : null;
      const data = packedRows({ width, height, ...plain.bilevel });
      return { ref: this.file.shared(`/Type/XObject/Subtype/Image/Width ${width}/Height ${height}/ImageMask true/BitsPerComponent 1/Decode[1 0]`, data),
        color: own ?? item.imageColor ?? color ?? rgb ?? '#000000' };
    }
    if (plain.rgba && !tint) return width && height ? { ref: this.#samples(plain), color: null } : null;
    const bytes = plain.encodedBytes ?? plain.jpegBytes;
    const jpeg = bytes && (plain.mimeType ?? 'image/jpeg') === 'image/jpeg' && !tint ? plainJpeg(bytes) : null;
    if (jpeg && (!px.tiles || (jpeg.width === width && jpeg.height === height))) {
      let space = jpeg.components === 1 ? '/DeviceGray' : '/DeviceRGB';
      if (jpeg.profile) space = `[/ICCBased ${this.file.shared(`/N ${jpeg.components}/Alternate${space}`, jpeg.profile)} 0 R]`;
      return { ref: this.file.shared(`/Type/XObject/Subtype/Image/Width ${jpeg.width}/Height ${jpeg.height}/BitsPerComponent 8/ColorSpace${space}/Filter/DCTDecode`, bytes), color: null };
    }
    return this.#decoded(item);
  }

  /**
   * An image that `source` decodes.
   * @param {object} item Item.
   * @returns {Promise<PdfImage|null>} Image.
   */
  async #decoded(item) {
    const px = await this.source.pixelsOf?.(item);
    return px?.width && px.height ? { ref: this.#samples(px), color: null } : null;
  }

  /**
   * Writes pixels: gray or RGB with 8 bits, and their transparency as soft mask (11.6.5.3).
   * @param {{width: number, height: number, rgba: Uint8Array|Uint8ClampedArray}} px Pixels.
   * @returns {number} Object number.
   */
  #samples({ width, height, rgba }) {
    const n = width * height;
    let gray = true;
    let opaque = true;
    for (let i = 0; i < n * 4 && (gray || opaque); i += 4) {
      if (rgba[i + 3] !== 255) opaque = false;
      if (rgba[i + 3] && (rgba[i] !== rgba[i + 1] || rgba[i] !== rgba[i + 2])) gray = false;
    }
    const colors = gray ? 1 : 3;
    const samples = new Uint8Array(n * colors);
    const alpha = opaque ? null : new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < colors; c++) samples[i * colors + c] = rgba[i * 4 + c];
      if (alpha) alpha[i] = rgba[i * 4 + 3];
    }
    const mask = alpha ? `/SMask ${this.#plane(width, height, 1, alpha, '')} 0 R` : '';
    return this.#plane(width, height, colors, samples, mask);
  }

  /**
   * Writes samples as an image.
   * @param {number} width Width in pixels.
   * @param {number} height Height in pixels.
   * @param {1|3} colors Samples per pixel.
   * @param {Uint8Array} samples Samples.
   * @param {string} more Further dictionary entries.
   * @returns {number} Object number.
   */
  #plane(width, height, colors, samples, more) {
    // The filter is named by the file writer; short data stays without it, so without predictor, too.
    const packed = samples.length >= 1024;
    const parameters = packed ? `/DecodeParms<</Predictor 12/Colors ${colors}/Columns ${width}>>` : '';
    return this.file.shared(`/Type/XObject/Subtype/Image/Width ${width}/Height ${height}/BitsPerComponent 8/ColorSpace/Device${colors === 1 ? 'Gray' : 'RGB'}${parameters}${more}`,
      packed ? predicted(samples, width * colors) : samples);
  }
}
