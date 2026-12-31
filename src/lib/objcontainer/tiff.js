/**
 * Baseline TIFF reader (task T078) for TIFF images in object containers: strips, no compression,
 * PackBits, LZW (with horizontal predictor), CCITT Group 3/4; bilevel, grayscale, RGB and CMYK
 * (TIFF 6.0 Specification, sections 2–8, 9, 10, 11, 13, 14, 16). Reuses the IOCA decoders.
 *
 * The color space comes from PhotometricInterpretation (0/1 grayscale, 2 RGB, 3 palette with
 * its ColorMap, 5 separated = CMYK), not from the number of samples: a fourth sample is black (K) in CMYK but alpha in
 * RGB, and samples beyond the color space's own (ExtraSamples, e.g. alpha) are dropped. CMYK is
 * converted without color management (the embedded ICC profile is not applied).
 */

import { decodeCcitt } from '../ioca/decoders/ccitt.js';
import { decodeLzw } from '../ioca/decoders/lzw.js';
import { decodePackBits } from '../ioca/decoders/packbits.js';
import { inflate } from '../ioca/decoders/inflate.js';
import { toRgba } from '../ioca/color.js';

/**
 * Reads one image of a TIFF file. Multi-page TIFF (AFPC TIFF Subset): the images are the IFDs
 * that are neither reduced-resolution versions (thumbnails) nor transparency masks
 * (NewSubfileType bits 0 and 2, SubfileType 2), ordered by their PageNumber tag; images without
 * it follow in file order.
 * @param {Uint8Array} d TIFF bytes.
 * @param {number} [page] Image to read, starting at 1 (MO:DCA Object Offset X'5A').
 * @param {{alpha?: boolean}} [options] alpha: use an alpha sample (ExtraSamples) as transparency
 *   (AFPC TIFF Subset; other TIFF object types ignore it).
 * @returns {{width: number, height: number, xRes: number, yRes: number, bilevel?: object,
 *   rgba?: Uint8ClampedArray, error: string|null, pages?: number}} Pixels, resolution (dpi) and
 *   the number of images.
 */
export function readTiff(d, page = 1, { alpha = false } = {}) {
  const le = d[0] === 0x49;
  const n16 = (at) => (le ? d[at] | (d[at + 1] << 8) : (d[at] << 8) | d[at + 1]);
  const n32 = (at) => (le ? (d[at] | (d[at + 1] << 8) | (d[at + 2] << 16) | (d[at + 3] << 24)) >>> 0
    : ((d[at] << 24) | (d[at + 1] << 16) | (d[at + 2] << 8) | d[at + 3]) >>> 0);
  const fail = (error) => ({ width: 0, height: 0, xRes: 72, yRes: 72, error });
  if (!((d[0] === 0x49 && d[1] === 0x49) || (d[0] === 0x4d && d[1] === 0x4d)) || n16(2) !== 42) return fail('not a TIFF file');
  const SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8 };
  /**
   * Reads the tags of one IFD.
   * @param {number} ifd Offset of the IFD.
   * @returns {Map<number, number[]>} Tag values.
   */
  const readIfd = (ifd) => {
    const tags = new Map();
    const count = n16(ifd);
    for (let i = 0; i < count; i++) {
      const e = ifd + 2 + i * 12;
      const tag = n16(e);
      const type = n16(e + 2);
      const n = n32(e + 4);
      const size = (SIZES[type] ?? 1) * n;
      const at = size <= 4 ? e + 8 : n32(e + 8);
      const values = [];
      for (let k = 0; k < Math.min(n, 100000); k++) {
        if (type === 3) values.push(n16(at + 2 * k));
        else if (type === 4) values.push(n32(at + 4 * k));
        else if (type === 5) values.push(n32(at + 8 * k) / (n32(at + 8 * k + 4) || 1));
        else values.push(d[at + k]);
      }
      tags.set(tag, values);
    }
    return tags;
  };
  const images = [];
  const seen = new Set();
  for (let ifd = n32(4); ifd && ifd + 2 <= d.length && !seen.has(ifd) && seen.size < 10000; ifd = n32(ifd + 2 + n16(ifd) * 12)) {
    seen.add(ifd);
    const tags = readIfd(ifd);
    const kind = tags.get(254)?.[0] ?? 0;
    if (kind & 0x05 || tags.get(255)?.[0] === 2) continue; // thumbnail or transparency mask
    images.push({ tags, number: tags.get(297)?.[0] ?? null, order: images.length });
  }
  images.sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity) || a.order - b.order);
  if (!images.length) return fail('TIFF without image');
  if (page > images.length) return { ...fail(`TIFF page ${page} not found (${images.length} pages)`), pages: images.length };
  const tags = images[page - 1].tags;
  const result = oriented(readImage(tags), tags.get(274)?.[0] ?? 1);
  return images.length > 1 ? { ...result, pages: images.length } : result;

  /**
   * Decodes the image of one IFD.
   * @param {Map<number, number[]>} tags Tag values.
   * @returns {object} Pixels and resolution, or an error.
   */
  function readImage(tags) {
    const one = (tag, dflt) => tags.get(tag)?.[0] ?? dflt;
    const width = one(256, 0);
    const height = one(257, 0);
    const bits = one(258, 1);
    const compression = one(259, 1);
    const photometric = one(262, 0);
    const spp = one(277, 1);
    const lsbFirst = one(266, 1) === 2;
    const unit = one(296, 2);
    const factor = unit === 3 ? 2.54 : 1;
    const xRes = one(282, 72) * factor;
    const yRes = one(283, 72) * factor;
    const predictor = one(317, 1);
    const t4Options = one(292, 0);
    if (!width || !height) return fail('TIFF without image size');
    const planar = one(284, 1) === 2 && spp > 1;
    // The image comes in blocks: strips over the full width, or tiles (TileWidth/TileLength,
    // TIFF 6.0 §15; edge tiles are padded); with PlanarConfiguration 2 one set per component.
    const tiled = tags.has(322) && tags.has(323);
    const bw = tiled ? one(322, 0) : width;
    const bh = tiled ? one(323, 0) : Math.min(one(278, height), height) || height;
    if (!bw || !bh) return fail('TIFF with tile size 0');
    const across = Math.ceil(width / bw);
    const perPlane = across * Math.ceil(height / bh);
    const offsets = tags.get(tiled ? 324 : 273) ?? [];
    const counts = tags.get(tiled ? 325 : 279) ?? [];
    /**
     * Describes block k of a plane: its data and where it goes.
     * @param {number} k Block number in the plane.
     * @param {number} [plane] Component (planar images).
     * @returns {{x: number, y: number, w: number, h: number, data: Uint8Array}} Block.
     */
    const block = (k, plane = 0) => {
      const i = plane * perPlane + k;
      const x = (k % across) * bw;
      const y = Math.floor(k / across) * bh;
      return { x, y, w: bw, h: tiled ? bh : Math.min(bh, height - y), data: d.subarray(offsets[i] ?? 0, (offsets[i] ?? 0) + (counts[i] ?? 0)) };
    };
    /**
     * Decompresses a block with one of the byte-stream compressions.
     * @param {Uint8Array} data Compressed block.
     * @param {number} size Expected size.
     * @returns {Uint8Array|string} Data, or an error text.
     */
    const bytesOf = (data, size) => {
      if (compression === 1) return data.slice(0, size); // a copy: the predictor changes it in place
      if (compression === 5) return decodeLzw(data, size);
      if (compression === 32773) return decodePackBits(data, size);
      if (compression === 8 || compression === 32946) return inflate(data, size); // Adobe Deflate (zlib)
      return `TIFF compression ${compression} not supported`;
    };
    if (bits === 1 && spp === 1) {
      const rowBytes = Math.ceil(width / 8);
      const out = new Uint8Array(rowBytes * height);
      let error = null;
      const bRow = Math.ceil(bw / 8);
      for (let k = 0; k < perPlane && k < offsets.length; k++) {
        const b = block(k);
        let data;
        if (compression === 3 || compression === 4) {
          const r = decodeCcitt(b.data, b.w, b.h, compression === 4 ? 'G4' : (t4Options & 1 ? 'G3-2D' : 'G3-1D'),
            { lsbFirst, byteAlignRows: (t4Options & 4) !== 0 });
          // The CCITT decoder returns the stored bit values (black codes = 1, as written by libtiff);
          // like uncompressed data they are interpreted by the PhotometricInterpretation below.
          data = r.bits;
          error ||= r.error;
        } else {
          data = bytesOf(b.data, bRow * b.h);
          if (typeof data === 'string') return fail(data);
        }
        // Blocks start at a multiple of 8 pels (tiles are multiples of 16): copy whole bytes.
        const n = Math.min(bRow, rowBytes - (b.x >> 3));
        for (let r = 0; r < b.h && b.y + r < height; r++) out.set(data.subarray(r * bRow, r * bRow + n), (b.y + r) * rowBytes + (b.x >> 3));
      }
      if (photometric === 1) for (let k = 0; k < out.length; k++) out[k] = ~out[k]; // 0 = black → 1 = black
      return { width, height, xRes, yRes, bilevel: { rowBytes, bits: out }, error };
    }
    if (compression === 7 || compression === 6) {
      // JPEG ("new-style", TIFF Technical Note 2): every strip or tile is a JPEG stream; the
      // shared JPEGTables (tag 347) go in front of it. The viewer decodes them as tiles.
      if (compression === 6) return fail('TIFF old-style JPEG (compression 6) not supported');
      if (planar) return fail('TIFF JPEG with separate planes not supported');
      const tables = tags.has(347) ? Uint8Array.from(tags.get(347)) : null;
      const tiles = [];
      for (let k = 0; k < perPlane && k < offsets.length; k++) {
        const b = block(k);
        const data = tables && tables.length > 4 ? concatBytes(tables.subarray(0, tables.length - 2), b.data.subarray(2)) : b.data;
        tiles.push({ x: b.x, y: b.y, width: b.w, height: b.h, encodedBytes: data, mimeType: 'image/jpeg' });
      }
      return { width, height, xRes, yRes, tiles, error: null };
    }
    if (bits !== 8) return fail(`TIFF with ${bits} bits per sample not supported`);
    // YCbCr (not JPEG): data units of h × v luma samples followed by Cb and Cr (TIFF 6.0 §21).
    const ycc = photometric === 6;
    const [sh, sv] = ycc && !planar ? [tags.get(530)?.[0] ?? 2, tags.get(530)?.[1] ?? 2] : [1, 1];
    const subsampled = ycc && (sh > 1 || sv > 1);
    const step = subsampled ? 3 : spp;
    const data = new Uint8Array(width * height * step);
    for (let plane = 0; plane < (planar ? spp : 1); plane++) {
      for (let k = 0; k < perPlane; k++) {
        if (plane * perPlane + k >= offsets.length) break;
        const b = block(k, plane);
        const samples = planar ? 1 : spp;
        const size = subsampled ? Math.ceil(b.w / sh) * Math.ceil(b.h / sv) * (sh * sv + 2) : b.w * b.h * samples;
        const raw = bytesOf(b.data, size);
        if (typeof raw === 'string') return fail(raw);
        const px = subsampled ? upsampleYcc(raw, b.w, b.h, sh, sv) : raw;
        const n = subsampled ? 3 : samples;
        // Horizontal differencing works row by row inside each block (TIFF 6.0 §14).
        if (predictor === 2 && !subsampled) {
          for (let y = 0; y < b.h; y++) {
            for (let x = 1; x < b.w; x++) {
              for (let c = 0; c < n; c++) {
                const at = (y * b.w + x) * n + c;
                px[at] = (px[at] + px[at - n]) & 0xff;
              }
            }
          }
        }
        for (let y = 0; y < b.h && b.y + y < height; y++) {
          for (let x = 0; x < b.w && b.x + x < width; x++) {
            const from = (y * b.w + x) * n;
            const to = ((b.y + y) * width + b.x + x) * step;
            if (planar) data[to + plane] = px[from] ?? 0;
            else for (let c = 0; c < n; c++) data[to + c] = px[from + c] ?? 0;
          }
        }
      }
    }
    if (photometric === 0) for (let k = 0; k < data.length; k++) data[k] = 255 - data[k];
    if (photometric === 3) {
      // Palette: ColorMap holds all red, then all green, then all blue values (16 bits each).
      const map = tags.get(320) ?? [];
      if (map.length < 3 * 256) return fail('TIFF palette without ColorMap');
      const rgb = new Uint8Array(width * height * 3);
      for (let i = 0; i < width * height; i++) {
        const v = data[i * spp];
        rgb[i * 3] = map[v] >> 8;
        rgb[i * 3 + 1] = map[256 + v] >> 8;
        rgb[i * 3 + 2] = map[512 + v] >> 8;
      }
      return { width, height, xRes, yRes, rgba: toRgba({ width, height, space: 'rgb', planes: [rgb], interleaved: true }), error: null };
    }
    // CIELab (8): L 0–255, a and b signed; ICCLab (9): a and b with offset 128 like toRgba.
    if (photometric === 8) for (let i = 0; i < width * height; i++) { data[i * step + 1] ^= 0x80; data[i * step + 2] ^= 0x80; }
    const space = { 0: 'gray', 1: 'gray', 2: 'rgb', 5: 'cmyk', 6: 'ycbcr', 8: 'lab', 9: 'lab' }[photometric] ?? null;
    if (!space) return fail(`TIFF PhotometricInterpretation ${photometric} not supported`);
    const keep = { gray: 1, rgb: 3, ycbcr: 3, lab: 3, cmyk: 4 }[space];
    if (step < keep) return fail(`TIFF with ${spp} samples per pel for ${space.toUpperCase()}`);
    // CIELab values are relative to D65 (TIFF 6.0 Section 23), ICCLab values to D50, the ICC profile
    // connection space (code review on 2.0.6 finding 12).
    const rgba = toRgba({ width, height, space, planes: [step > keep ? firstSamples(data, width * height, step, keep) : data], interleaved: true, labD65: photometric === 8 });
    // Transparency (ExtraSamples 1 associated or 2 unassociated alpha) for the object types that
    // use it: alpha 0 is background, any other value foreground, without blending (AFPC TIFF Subset).
    const extra = tags.get(338)?.[0];
    if (alpha && step > keep && (extra === 1 || extra === 2)) {
      for (let i = 0; i < width * height; i++) rgba[i * 4 + 3] = data[i * step + keep] ? 255 : 0;
    }
    return { width, height, xRes, yRes, rgba, error: null };
  }
}

/**
 * Keeps the first samples of each pel (drops extra samples such as alpha).
 * @param {Uint8Array} data Interleaved samples.
 * @param {number} n Number of pels.
 * @param {number} spp Samples per pel in `data`.
 * @param {number} keep Samples per pel to keep.
 * @returns {Uint8Array} Interleaved samples, `keep` per pel.
 */
function firstSamples(data, n, spp, keep) {
  const out = new Uint8Array(n * keep);
  for (let i = 0; i < n; i++) out.set(data.subarray(i * spp, i * spp + keep), i * keep);
  return out;
}

/**
 * Joins byte arrays.
 * @param {...Uint8Array} parts Parts.
 * @returns {Uint8Array} Joined bytes.
 */
function concatBytes(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/**
 * Expands subsampled YCbCr data units (h × v luma samples, then Cb and Cr) to three samples per pel.
 * @param {Uint8Array} raw Data units, row of units after row of units.
 * @param {number} width Width in pels.
 * @param {number} height Height in pels.
 * @param {number} h Horizontal subsampling (1, 2 or 4).
 * @param {number} v Vertical subsampling (1, 2 or 4).
 * @returns {Uint8Array} Y, Cb, Cr per pel.
 */
function upsampleYcc(raw, width, height, h, v) {
  const out = new Uint8Array(width * height * 3);
  const across = Math.ceil(width / h);
  const unit = h * v + 2;
  for (let uy = 0; uy < Math.ceil(height / v); uy++) {
    for (let ux = 0; ux < across; ux++) {
      const at = (uy * across + ux) * unit;
      const cb = raw[at + h * v] ?? 128;
      const cr = raw[at + h * v + 1] ?? 128;
      for (let j = 0; j < v; j++) {
        for (let i = 0; i < h; i++) {
          const x = ux * h + i;
          const y = uy * v + j;
          if (x >= width || y >= height) continue;
          const p = (y * width + x) * 3;
          out[p] = raw[at + j * h + i] ?? 0;
          out[p + 1] = cb;
          out[p + 2] = cr;
        }
      }
    }
  }
  return out;
}

/**
 * Applies the Orientation tag (274) to decoded pixels: 1 top-left (as stored), 2 mirrored, 3
 * turned 180°, 4 flipped, 5–8 with rows and columns swapped (TIFF 6.0 §8). JPEG tiles keep their
 * pixels; the result names the orientation and the turned size for the viewer.
 * @param {object} img Result of readImage.
 * @param {number} orientation Tag value.
 * @returns {object} Result with turned pixels.
 */
function oriented(img, orientation) {
  if (orientation <= 1 || orientation > 8 || (!img.rgba && !img.bilevel && !img.tiles)) return img;
  const { width: w, height: h } = img;
  const swap = orientation >= 5;
  // JPEG tiles are decoded by the viewer: it composes them in the stored size and turns the result.
  if (img.tiles) return { ...img, width: swap ? h : w, height: swap ? w : h, orientation, ...(swap ? { xRes: img.yRes, yRes: img.xRes } : {}) };
  const [ow, oh] = swap ? [h, w] : [w, h];
  // Stored pel (x, y) → shown pel: the stored rows run as the tag says (0th row, 0th column).
  const to = (x, y) => {
    switch (orientation) {
      case 2: return [w - 1 - x, y];
      case 3: return [w - 1 - x, h - 1 - y];
      case 4: return [x, h - 1 - y];
      case 5: return [y, x];
      case 6: return [h - 1 - y, x];
      case 7: return [h - 1 - y, w - 1 - x];
      default: return [y, w - 1 - x]; // 8
    }
  };
  const out = { ...img, width: ow, height: oh, ...(swap ? { xRes: img.yRes, yRes: img.xRes } : {}) };
  if (img.rgba) {
    const rgba = new Uint8ClampedArray(ow * oh * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const [nx, ny] = to(x, y);
        rgba.set(img.rgba.subarray((y * w + x) * 4, (y * w + x) * 4 + 4), (ny * ow + nx) * 4);
      }
    }
    out.rgba = rgba;
  } else {
    const { bits, rowBytes } = img.bilevel;
    const nb = Math.ceil(ow / 8);
    const nbits = new Uint8Array(nb * oh);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!((bits[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1)) continue;
        const [nx, ny] = to(x, y);
        nbits[ny * nb + (nx >> 3)] |= 0x80 >> (nx & 7);
      }
    }
    out.bilevel = { rowBytes: nb, bits: nbits };
  }
  return out;
}
