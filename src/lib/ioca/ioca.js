/**
 * IOCA image objects (FR-011, task T067): reads the image segment in the Image Picture Data
 * fields, decompresses it and places the image on the page.
 *
 * The image segment is a sequence of self-defining fields: a 1-byte code and 1-byte length, or
 * X'FE' + code with a 2-byte length (IOCA Reference, "Image Segment"). Codes used here (layouts
 * checked against sample files): X'70'/X'71' begin/end segment, X'91'/X'93' begin/end image
 * content, X'94' image size (unit base, resolution X/Y, size X/Y), X'95' image encoding
 * (compression, recording, bit order), X'96' IDE size (bits per pel), X'98' band image (number
 * of bands, bits per band), X'9B' IDE structure (flags, format: 1 RGB, 2 YCrCb, 4 CMYK,
 * X'12' YCbCr), X'8C'/X'8D' begin/end tile, X'B5' tile position, X'B6' tile size,
 * X'8E'/X'8F' begin/end transparency mask, X'FE92' image data, X'FE9C' band image data (band
 * number, 2 reserved bytes, data), X'FEBB' tile table of contents, X'FECE' image subsampling,
 * X'FEB8' include tile.
 *
 * Compressions: X'03' none, X'01' IBM MMR, X'06' RL4, X'82' G4 MMR, X'80' G3 MH, X'81' G3 MR,
 * X'09' TIFF algorithm 2, X'84' JBIG2 (single-part images, drawn by pdf.js), X'0D' TIFF LZW, X'0E' TIFF LZW with Differencing Predictor (8-bit samples),
 * X'0C' TIFF PackBits, X'83' JPEG (decoded by the browser). Others (ABIC X'08' and
 * X'0A', OS/2 Image Support X'0B', …) are reported as not supported (research R6), and so are
 * nColor images (format X'82'–X'8F'), subsampled IDEs outside JPEG and included tiles.
 */

import { specTable, shortNames } from '../spec-table.js';
import { collectFields, concat } from '../modca/access.js';
import { u, toPageUnits } from '../modca/bytes.js';
import { decodeCcitt } from './decoders/ccitt.js';
import { decodeLzw } from './decoders/lzw.js';
import { decodePackBits } from './decoders/packbits.js';
import { decodeRl4 } from './decoders/rl4.js';
import { toRgba } from './color.js';
import { registerObjectRenderer, readObjectArea } from '../render/page-renderer.js';
import { jbig2Embedded, jbig2PageSize } from '../objcontainer/image-pdf.js';
import { jpegSegments, isFrameMarker } from '../objcontainer/jpeg-markers.js';
import { iocaPixelSpace } from '../resources/color-model.js';
import { NAMED_COLORS, extendedColor } from '../ptoca/ptoca.js';
import { ocaColorSpec, extendedColorSpec, colorSpecField } from '../render/color-spec.js';

const BIM = 0xd3a8fb;
const IDD = 0xd3a6fb;
const IPD = 0xd3eefb;

/** Compression IDs (Image Encoding parameter X'95', COMPRID). */
export const COMPRESSION_TABLE = specTable('IOCA Reference (AFPC-0003-09)', 'Image Encoding Parameter, COMPRID', [
  [0x01, 'IBM MMR', 'IBM MMR-Modified Modified Read'], [0x03, 'none', 'No compression'], [0x06, 'RL4', 'RL4 (Run Length 4)'],
  [0x08, 'ABIC', 'ABIC (Bilevel Q-Coder)'], [0x09, 'TIFF algorithm 2', 'TIFF algorithm 2'],
  [0x0a, 'concatenated ABIC', 'Concatenated ABIC'], [0x0b, 'OS/2 Image Support', 'Color compression used by OS/2 Image Support'],
  [0x0c, 'TIFF PackBits', 'TIFF PackBits'], [0x0d, 'TIFF LZW', 'TIFF LZW'],
  [0x0e, 'TIFF LZW with predictor', 'TIFF LZW with Differencing Predictor'], [0x20, 'solid fill', 'Solid Fill Rectangle'],
  [0x80, 'G3 MH', 'G3 MH-Modified Huffman'], [0x81, 'G3 MR', 'G3 MH-Modified READ'], [0x82, 'G4 MMR', 'G4 MMR-Modified Modified READ'],
  [0x83, 'JPEG', 'JPEG algorithms'], [0x84, 'JBIG2', 'JBIG2'],
]);
/** Compression code → name. */
export const COMPRESSIONS = shortNames(COMPRESSION_TABLE);

/** Self-defining fields of the image segment read here (IOCA "Image Segment"). */
export const SELF_DEFINING_FIELD_TABLE = specTable('IOCA Reference (AFPC-0003-09)', 'Image Segment, self-defining fields', [
  [0x70, '', 'Begin Segment'], [0x71, '', 'End Segment'], [0x8c, '', 'Begin Tile'], [0x8d, '', 'End Tile'],
  [0x8e, '', 'Begin Transparency Mask'], [0x8f, '', 'End Transparency Mask'], [0x91, '', 'Begin Image Content'],
  [0x93, '', 'End Image Content'], [0x94, '', 'Image Size'], [0x95, '', 'Image Encoding'], [0x96, '', 'IDE Size'],
  [0x98, '', 'Band Image'], [0x9b, '', 'IDE Structure'], [0xb5, '', 'Tile Position'], [0xb6, '', 'Tile Size'],
  [0xfe92, '', 'Image Data'], [0xfe9c, '', 'Band Image Data'],
  [0xfeb8, '', 'Include Tile'], [0xfece, '', 'Image Subsampling'],
]);

/** IDE structure formats → color space. */
const FORMATS = { 0x01: 'rgb', 0x02: 'ycrcb', 0x04: 'cmyk', 0x08: 'lab', 0x12: 'ycbcr' };

/**
 * Number of colors of an nColor image (IOCA "IDE Structure", FORMAT X'8n' with n = 2–15).
 * @param {number} format FORMAT byte.
 * @returns {number} Number of colors, 0 for every other format.
 */
const nColors = (format) => (format >= 0x82 && format <= 0x8f ? format & 0x0f : 0);

/**
 * Whether an Image Subsampling parameter says that IDEs are subsampled: its Sampling Ratios
 * (X'01', pairs of HSAMPLE and VSAMPLE) name another ratio than 1.
 * @param {Uint8Array} body Parameter data.
 * @returns {boolean} True for subsampled IDEs.
 */
function isSubsampled(body) {
  for (let pos = 0; pos + 2 <= body.length; pos += 2 + body[pos + 1]) {
    if (body[pos] === 0x01 && body.subarray(pos + 2, pos + 2 + body[pos + 1]).some((v) => v > 1)) return true;
  }
  return false;
}

/**
 * Why the IDEs of an image part cannot be read, apart from its compression. JPEG data describes
 * its own subsampling, a Solid Fill Rectangle has no image data.
 * @param {IocaPart} p Part.
 * @returns {string|null} Reason, or null when they can be read.
 */
function unsupportedIdes(p) {
  if (p.compression === 0x20) return null;
  if (p.nColor) return `IOCA nColor image (${p.nColor} colors) not supported`;
  if (p.subsampled && p.compression !== 0x83 && (p.bands || p.ideSize !== 1)) return 'IOCA Image Subsampling not supported';
  return null;
}

/**
 * Splits image segment data into self-defining fields.
 * @param {Uint8Array} d Image segment bytes.
 * @returns {{code: number, body: Uint8Array}[]} Fields; long codes are X'FE00' + second byte.
 */
export function selfDefiningFields(d) {
  const out = [];
  let pos = 0;
  while (pos + 2 <= d.length) {
    if (d[pos] === 0xfe) {
      const len = u(d, pos + 2, 2);
      out.push({ code: 0xfe00 | d[pos + 1], body: d.subarray(pos + 4, pos + 4 + len) });
      pos += 4 + len;
    } else {
      const len = d[pos + 1];
      out.push({ code: d[pos], body: d.subarray(pos + 2, pos + 2 + len) });
      pos += 2 + len;
    }
  }
  return out;
}

/**
 * @typedef {object} IocaPart
 * @property {number} x Position in pels.
 * @property {number} y Position in pels.
 * @property {number} width Width in pels.
 * @property {number} height Height in pels.
 * @property {number} compression Compression code.
 * @property {number} bitOrder 0 = most significant bit first, 1 = least significant bit first.
 * @property {number} recording Recording algorithm (X'01' RIDIC, X'03' Bottom-to-Top, X'04' Unpadded RIDIC).
 * @property {number} ideSize Bits per pel.
 * @property {number[]|null} bands Bits per band (band images), or null.
 * @property {string|null} space Color space for color images.
 * @property {number} [nColor] Number of colors of an nColor image, else 0.
 * @property {boolean} [subsampled] Whether an Image Subsampling parameter applies.
 * @property {Uint8Array} data Image data (non-band).
 * @property {Map<number, Uint8Array[]>} bandData Band number → data parts.
 * @property {IocaPart|null} mask Transparency mask (bilevel).
 */

/**
 * Reads an IOCA image segment into its parts (one for simple images, one per tile otherwise).
 * @param {Uint8Array} segment Concatenated Image Picture Data.
 * @returns {{width: number, height: number, xRes: number, yRes: number, parts: IocaPart[], includedTiles: number}}
 *   Image size, resolution in dpi, parts, and the number of tiles left out because they only
 *   refer to a tile resource (Include Tile, not supported).
 */
export function parseIoca(segment) {
  const image = { width: 0, height: 0, xRes: 0, yRes: 0, parts: [], includedTiles: 0 };
  const defaults = { compression: 0x03, recording: 0x01, bitOrder: 0, ideSize: 1, bands: null, space: null, structure: null, nColor: 0, subsampled: false };
  const newPart = (base) => ({ x: 0, y: 0, width: image.width, height: image.height, ...base, data: [], bandData: new Map(), mask: null });
  let current = null;
  let mask = null;
  let state = { ...defaults };
  for (const { code, body } of selfDefiningFields(segment)) {
    const target = mask ?? current;
    switch (code) {
      case 0x94: {
        const size = { base: body[0], xRes: u(body, 1, 2), yRes: u(body, 3, 2), width: u(body, 5, 2), height: u(body, 7, 2) };
        if (mask) Object.assign(mask, { width: size.width, height: size.height });
        else {
          image.width = size.width;
          image.height = size.height;
          // UNITBASE X'02' (logical) gives only the ratio of the two resolutions: undefined (0).
          image.xRes = size.base === 0 ? size.xRes / 10 : size.base === 1 ? size.xRes / 10 * 2.54 : 0;
          image.yRes = size.base === 0 ? size.yRes / 10 : size.base === 1 ? size.yRes / 10 * 2.54 : 0;
        }
        break;
      }
      case 0x95: {
        const enc = { compression: body[0], recording: body[1] ?? 0x01, bitOrder: body[2] ?? 0 };
        if (target) Object.assign(target, enc);
        else Object.assign(state, enc);
        break;
      }
      case 0x96: if (target) target.ideSize = body[0]; else state.ideSize = body[0]; break;
      case 0x98: { const bands = [...body.subarray(1, 1 + body[0])]; if (target) target.bands = bands; else state.bands = bands; break; }
      case 0x9b: { // IDE Structure: FLAGS (ASFLAG, GRAYCODE), FORMAT, 3 reserved, SIZE1–n
        const st = { space: FORMATS[body[1]] ?? null, nColor: nColors(body[1]), structure: { subtractive: (body[0] & 0x80) !== 0, grayCode: (body[0] & 0x40) !== 0, sizes: [...body.subarray(5)] } };
        Object.assign(target ?? state, st);
        break;
      }
      case 0xfece: (target ?? state).subsampled = isSubsampled(body); break;
      case 0x8c: current = newPart({ ...state, tile: true }); break;
      case 0xfeb8: if (current) current.included = true; break;
      case 0x8d:
        if (current?.included) image.includedTiles++;
        else if (current) image.parts.push(current);
        current = null;
        break;
      case 0xb5: if (current) { current.x = u(body, 0, 4); current.y = u(body, 4, 4); } break;
      case 0xb6: if (current) { current.width = u(body, 0, 4); current.height = u(body, 4, 4); current.relres = body.length > 8 && body[8] === 2 ? 2 : 1; } break;
      case 0xb7: if (current) current.setColor = tileSetColor(body); break;
      case 0x8e: mask = { ...newPart({ compression: 0x03, recording: 0x01, bitOrder: 0, ideSize: 1, bands: null, space: null }) }; break;
      case 0x8f: if (current) current.mask = mask; else image.mask = mask; mask = null; break;
      case 0xfe92: {
        if (mask) mask.data.push(body);
        else {
          if (!current) current = newPart(state);
          current.data.push(body);
        }
        break;
      }
      case 0xfe9c: {
        if (!current) current = newPart(state);
        const band = body[0];
        if (!current.bandData.has(band)) current.bandData.set(band, []);
        current.bandData.get(band).push(body.subarray(3));
        break;
      }
      case 0x93: if (current && !image.parts.includes(current)) image.parts.push(current); current = null; break;
      default: break;
    }
  }
  if (current && !image.parts.includes(current)) image.parts.push(current);
  for (const p of image.parts) {
    p.data = concat(p.data);
    if (p.mask) p.mask.data = concat(p.mask.data);
    if (!p.width) p.width = image.width;
    if (!p.height) p.height = image.height;
  }
  if (image.mask) {
    image.mask.data = concat(image.mask.data);
    // An untiled image's mask comes before its first Image Data, when the part does not exist
    // yet (IOCA "Transparency Masks"): it belongs to the image's only part.
    if (image.parts.length === 1 && !image.parts[0].mask) image.parts[0].mask = image.mask;
  }
  return image;
}

/**
 * Undoes the TIFF horizontal differencing predictor (TIFF 6.0, section 14; IOCA X'0E'): in each
 * row, every 8-bit sample is stored as the difference to the same component of the pixel on its
 * left, modulo 256.
 * @param {Uint8Array} data Decompressed rows (changed in place).
 * @param {number} width Pixels per row.
 * @param {number} height Rows.
 * @param {number} samples Samples (bytes) per pixel.
 * @returns {Uint8Array} The same array.
 */
export function undoPredictor(data, width, height, samples) {
  const rowLength = width * samples;
  for (let y = 0; y < height; y++) {
    const row = y * rowLength;
    for (let i = samples; i < rowLength && row + i < data.length; i++) data[row + i] = (data[row + i] + data[row + i - samples]) & 0xff;
  }
  return data;
}

/** Byte values with their bit order reversed. */
const REVERSED = Uint8Array.from({ length: 256 }, (_, b) => {
  let r = 0;
  for (let i = 0; i < 8; i++) r |= ((b >> i) & 1) << (7 - i);
  return r;
});

/**
 * Applies the Image Encoding bit order: with BITORDR X'01' each data byte (compressed or not)
 * holds its bits right to left (IOCA "Image Encoding").
 * @param {Uint8Array} data Image data.
 * @param {number} bitOrder BITORDR.
 * @returns {Uint8Array} Data with the most significant bit first.
 */
export function inBitOrder(data, bitOrder) {
  if (bitOrder !== 1) return data;
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = REVERSED[data[i]];
  return out;
}

/**
 * Bytes a recording algorithm needs for an image (IOCA "Recording Algorithms"): RIDIC pads each
 * row to a byte, Bottom-to-Top to 32 bits, Unpadded RIDIC not at all.
 * @param {number} rowBits Bits per row.
 * @param {number} height Rows.
 * @param {number} recording RECID.
 * @returns {number} Bytes of the recorded image.
 */
export function recordedSize(rowBits, height, recording) {
  if (recording === 0x03) return Math.ceil(rowBits / 32) * 4 * height;
  if (recording === 0x04) return Math.ceil((rowBits * height) / 8);
  return Math.ceil(rowBits / 8) * height;
}

/**
 * Splits rows of IDEs of any size into one 8-bit plane per component (IOCA "IDE Size", "IDE
 * Structure"): component m has SIZEm bits and its maximum 2^SIZEm − 1 becomes 255. With Gray
 * coding the whole IDE is Gray-coded and is turned back into binary first.
 * @param {Uint8Array} data RIDIC rows, each padded to a byte.
 * @param {number} width Pels per row.
 * @param {number} height Rows.
 * @param {number} ideSize Bits per IDE.
 * @param {number[]} sizes Bits of each component, in order (their sum at most ideSize).
 * @param {boolean} grayCode Whether the IDEs are Gray-coded.
 * @returns {Uint8Array[]} Planes.
 */
export function unpackIdes(data, width, height, ideSize, sizes, grayCode) {
  const rowBits = Math.ceil(width * ideSize / 8) * 8;
  const planes = sizes.map(() => new Uint8Array(width * height));
  const read = (bit, len) => {
    let v = 0;
    for (let k = 0; k < len; k++) v = v * 2 + ((data[(bit + k) >> 3] >> (7 - ((bit + k) & 7))) & 1);
    return v;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * rowBits + x * ideSize;
      const i = y * width + x;
      if (grayCode) {
        let v = read(at, ideSize);
        for (let shift = v >>> 1; shift; shift >>>= 1) v ^= shift;
        let left = ideSize;
        sizes.forEach((sz, c) => {
          left -= sz;
          if (sz) planes[c][i] = Math.round(((Math.floor(v / 2 ** left) % 2 ** sz) * 255) / (2 ** sz - 1));
        });
        continue;
      }
      let bit = at;
      sizes.forEach((sz, c) => {
        if (sz) planes[c][i] = Math.round((read(bit, sz) * 255) / (2 ** sz - 1));
        bit += sz;
      });
    }
  }
  return planes;
}

/**
 * Applies ASFLAG subtractive (IOCA "IDE Structure"): the minimum value is full intensity, so the
 * values are inverted, for all components of gray, RGB and CMYK and for Y of YCbCr / YCrCb.
 * @param {Uint8Array[]} planes Planes or one interleaved array (8 bits per component).
 * @param {boolean} interleaved Whether planes[0] holds all components.
 * @param {string} space Color space.
 * @param {number} comps Components per pel.
 * @returns {Uint8Array[]} Inverted planes (new arrays).
 */
export function subtractive(planes, interleaved, space, comps) {
  if (space === 'lab') return planes;
  const onlyY = space === 'ycbcr' || space === 'ycrcb';
  if (!interleaved) return planes.map((pl, c) => (onlyY && c > 0 ? pl : pl.map((v) => 255 - v)));
  return [planes[0].map((v, i) => (onlyY && i % comps > 0 ? v : 255 - v))];
}

/**
 * Turns recorded rows into RIDIC rows (top to bottom, each padded to a byte).
 * @param {Uint8Array} data Decompressed recorded image.
 * @param {number} rowBits Bits per row.
 * @param {number} height Rows.
 * @param {number} recording RECID (X'03' Bottom-to-Top, X'04' Unpadded RIDIC; others unchanged).
 * @returns {Uint8Array} RIDIC rows.
 */
export function toRidic(data, rowBits, height, recording) {
  const rowBytes = Math.ceil(rowBits / 8);
  if (recording === 0x03) {
    const stride = Math.ceil(rowBits / 32) * 4;
    const out = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y++) out.set(data.subarray((height - 1 - y) * stride, (height - 1 - y) * stride + rowBytes), y * rowBytes);
    return out;
  }
  if (recording === 0x04 && rowBits % 8) {
    const out = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < rowBits; x++) {
        const bit = y * rowBits + x;
        if ((data[bit >> 3] >> (7 - (bit & 7))) & 1) out[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
    return out;
  }
  return data;
}

/**
 * Reads the Tile Set Color parameter X'B7' (IOCA "Tile Set Color"): CSPACE, 3 reserved bytes,
 * SIZE1–4, color value.
 * @param {Uint8Array} body Parameter data.
 * @returns {{color: string, spec: object|null}|null} Color as #rrggbb and as given.
 */
export function tileSetColor(body) {
  // To the Color Specification layout: reserved, ColSpce, 4 reserved, ColSize1–4, value.
  const d = new Uint8Array(body.length + 2);
  d[1] = body[0];
  d.set(body.subarray(4), 6);
  const color = extendedColor(d);
  return color ? { color, spec: extendedColorSpec(d) } : null;
}

/**
 * Reads the bilevel image color from the IDD's self-defining fields (IOCA Appendix D): Set
 * Bilevel Image Color X'F6' (area, reserved, named color) and Set Extended Bilevel Image Color
 * X'F4' (the Color Specification layout); the last one counts.
 * @param {Uint8Array|undefined} idd IDD data.
 * @returns {{color: string, spec: object|null}|null} Color, or null when none is given.
 */
export function iddBilevelColor(idd) {
  let found = null;
  // The fields as selfDefiningFields reads them: long X'FE' codes have a two-byte length (code
  // review on 2.0.5 F-15).
  for (const { code, body } of idd ? selfDefiningFields(idd.subarray(9)) : []) {
    if (code === 0xf6 && body.length >= 4) {
      const v = u(body, 2, 2);
      if (NAMED_COLORS[v]) found = { color: NAMED_COLORS[v], spec: ocaColorSpec(v) };
    } else if (code === 0xf4 && body.length >= 11) {
      const color = extendedColor(body);
      if (color) found = { color, spec: extendedColorSpec(body) };
    }
  }
  return found;
}

/**
 * Decompresses bilevel data.
 * @param {Uint8Array} data Compressed data.
 * @param {number} width Width.
 * @param {number} height Height.
 * @param {number} compression Compression code.
 * @param {number} [recording] Recording algorithm (RECID).
 * @returns {{bits: Uint8Array, rowBytes: number, error: string|null}} Bitmap (1 = black).
 */
function bilevel(data, width, height, compression, recording = 0x01) {
  const rowBytes = Math.ceil(width / 8);
  const size = recordedSize(width, height, recording);
  if (compression === 0x03) return { bits: toRidic(data.subarray(0, size), width, height, recording), rowBytes, error: data.length < size ? 'image data too short' : null };
  if (compression === 0x82 || compression === 0x80 || compression === 0x81 || compression === 0x01) {
    const scheme = { 0x82: 'G4', 0x80: 'G3-1D', 0x81: 'G3-2D', 0x01: 'IBM-MMR' }[compression];
    const r = decodeCcitt(data, width, height, scheme);
    return { bits: r.bits, rowBytes, error: r.error };
  }
  if (compression === 0x09) {
    // TIFF algorithm 2: G3 MH, each row starting on a byte boundary, without end-of-line codes.
    const r = decodeCcitt(data, width, height, 'G3-1D', { byteAlignRows: true });
    return { bits: r.bits, rowBytes, error: r.error };
  }
  if (compression === 0x06) return decodeRl4(data, width, height);
  if (compression === 0x0d) return { bits: toRidic(decodeLzw(data, size), width, height, recording), rowBytes, error: null };
  if (compression === 0x0c) return { bits: toRidic(decodePackBits(data, size), width, height, recording), rowBytes, error: null };
  if (compression === 0x0e) {
    // The predictor works on samples of 8 bits or more (TIFF 6.0, section 14), not on 1-bit images.
    return { bits: null, rowBytes, error: 'TIFF LZW with Differencing Predictor is not defined for bilevel images' };
  }
  return { bits: null, rowBytes, error: `compression ${COMPRESSIONS[compression] ?? `X'${compression.toString(16)}'`} not supported` };
}

/**
 * Decodes one image part into displayable pixels.
 * @param {IocaPart} p Part.
 * @param {{samples?: boolean}} [options] samples: also keep the decoded pixel values in their own
 *   color space (`samples`: {space, planes, interleaved}; for the color picker, not for drawing).
 * @returns {{x: number, y: number, width: number, height: number, bilevel?: object, rgba?: Uint8ClampedArray,
 *   encodedBytes?: Uint8Array, encodedPlanes?: Uint8Array[], space?: string, mimeType?: string,
 *   mask?: object, error: string|null}} Pixels (encodedPlanes: one encoded image per color band).
 */
export function decodePart(p, { samples = false } = {}) {
  const out = { x: p.x, y: p.y, width: p.width, height: p.height, relres: p.relres ?? 1, error: null };
  if (p.mask) {
    // The mask has the resolution of the presentation space (RELRES does not apply to it).
    const mw = p.mask.width || p.width * (p.relres ?? 1);
    const mh = p.mask.height || p.height * (p.relres ?? 1);
    const m = bilevel(inBitOrder(p.mask.data, p.mask.bitOrder ?? 0), mw, mh, p.mask.compression, p.mask.recording ?? 0x01);
    if (m.bits) out.mask = { width: mw, height: mh, rowBytes: m.rowBytes, bits: m.bits };
    if (m.error) out.error = `transparency mask: ${m.error}`;
  }
  if (p.setColor) out.color = p.setColor.color;
  if (p.compression === 0x20) {
    // Solid Fill Rectangle: the whole tile in the Tile Set Color (or the image's bilevel color).
    out.solid = true;
    return out;
  }
  const unread = unsupportedIdes(p);
  if (unread) {
    out.error = unread;
    return out;
  }
  if (p.compression === 0x83) {
    // Band images may hold one complete JPEG per band (e.g. CMYK as four grayscale JPEGs); the viewer decodes them one by one and combines the color planes.
    const bands = [...p.bandData.keys()].sort((a, b) => a - b).map((k) => concat(p.bandData.get(k)));
    if (bands.length > 1 && bands.every((b) => b[0] === 0xff && b[1] === 0xd8)) {
      out.encodedPlanes = bands;
      out.space = p.space ?? (bands.length === 4 ? 'cmyk' : 'rgb');
      out.mimeType = 'image/jpeg';
      return out;
    }
    const parts = p.bandData.size ? [...p.bandData.values()].flat() : [p.data];
    out.encodedBytes = concat(parts);
    out.mimeType = 'image/jpeg';
    return out;
  }
  if (p.ideSize === 1 && !p.bands) {
    const b = bilevel(inBitOrder(p.data, p.bitOrder), p.width, p.height, p.compression, p.recording);
    out.error = b.error ?? out.error;
    if (b.bits) out.bilevel = { rowBytes: b.rowBytes, bits: b.bits };
    return out;
  }
  const n = p.width * p.height;
  if (p.bands && p.bands.length > 1 && p.bands.every((b) => b === 1)) {
    // Bands of one bit each (e.g. CMYK with one bit per component, FS42/FS45/FS48): every band
    // is a bilevel image with its own compression (IBM MMR, G4, none …); a set bit is the full
    // intensity of that component.
    const planes = [];
    for (const k of [...p.bandData.keys()].sort((a, b) => a - b)) {
      const b = bilevel(inBitOrder(concat(p.bandData.get(k)), p.bitOrder), p.width, p.height, p.compression, p.recording);
      if (!b.bits) {
        out.error = b.error;
        return out;
      }
      if (b.error) out.error = b.error;
      const plane = new Uint8Array(n);
      for (let y = 0; y < p.height; y++) {
        for (let x = 0; x < p.width; x++) if ((b.bits[y * b.rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1) plane[y * p.width + x] = 255;
      }
      planes.push(plane);
    }
    const own = p.space ?? (planes.length === 4 ? 'cmyk' : 'rgb');
    out.rgba = toRgba({ width: p.width, height: p.height, space: own, planes, interleaved: false });
    if (samples) out.samples = { space: own, planes, interleaved: false };
    return out;
  }
  // Byte-stream compressions work on the recorded image; RECID and BITORDR apply here as well.
  const decompress = (raw, rowBits, samples) => {
    const out = decompressRecorded(inBitOrder(raw, p.bitOrder), recordedSize(rowBits, p.height, p.recording), samples);
    return out && toRidic(out, rowBits, p.height, p.recording);
  };
  const decompressRecorded = (data, size, samples) => {
    if (p.compression === 0x03) return data;
    if (p.compression === 0x0d) return decodeLzw(data, size);
    if (p.compression === 0x0e) return undoPredictor(decodeLzw(data, size), p.width, p.height, samples);
    if (p.compression === 0x0c) return decodePackBits(data, size);
    return null;
  };
  // Without an IDE Structure the format is YCbCr with only Y given: grayscale (IOCA "IDE Structure");
  // 24 and 32 bits are taken as RGB and CMYK.
  // YCbCr or YCrCb with only SIZE1 is grayscale as well.
  const onlyY = (p.space === 'ycbcr' || p.space === 'ycrcb') && p.structure && !p.structure.sizes.slice(1).some(Boolean);
  const space = onlyY ? 'gray' : p.space ?? (p.ideSize === 32 ? 'cmyk' : p.ideSize === 24 ? 'rgb' : 'gray');
  const comps = { gray: 1, cmyk: 4 }[space] ?? 3;
  const sizes = p.structure?.sizes.filter((v, i) => v || i < comps).slice(0, comps) ?? [];
  let planes;
  let interleaved = false;
  if (p.bands) {
    // One plane per band, each with its own number of bits per IDE.
    const keys = [...p.bandData.keys()].sort((a, b) => a - b);
    planes = keys.map((k, i) => {
      const bits = p.bands[i] ?? 8;
      const raw = decompress(concat(p.bandData.get(k)), p.width * bits, 1);
      return raw && (bits === 8 ? raw : unpackIdes(raw, p.width, p.height, bits, [bits], false)[0]);
    });
  } else {
    const raw = decompress(p.data, p.width * p.ideSize, Math.ceil(p.ideSize / 8));
    const plain = p.ideSize % 8 === 0 && !p.structure?.grayCode && (sizes.length === 0 || sizes.every((v) => v === 8));
    if (!raw || plain) {
      planes = [raw];
      interleaved = true;
    } else {
      // IDEs of other sizes (e.g. 4-bit grayscale, FS11/FS14): each component scaled to 0–255.
      const compSizes = sizes.length ? sizes : Array(comps).fill(p.ideSize / comps);
      planes = unpackIdes(raw, p.width, p.height, p.ideSize, compSizes, p.structure?.grayCode ?? false);
    }
  }
  if (planes.some((pl) => !pl)) {
    out.error = `compression ${COMPRESSIONS[p.compression] ?? `X'${p.compression.toString(16)}'`} not supported for color images`;
    return out;
  }
  if (p.structure?.subtractive) planes = subtractive(planes, interleaved, space, p.bands ? planes.length : comps);
  const own = p.bands && p.bands.length === 1 ? 'gray' : space;
  out.rgba = toRgba({ width: p.width, height: p.height, space: own, planes, interleaved });
  if (samples) out.samples = { space: own, planes, interleaved };
  return out;
}

/**
 * Reads and decodes an IOCA image object.
 * @param {object} file File record.
 * @param {number} row Row of Begin Image Object.
 * @param {{samples?: boolean}} [options] samples: keep the pixel values of color parts (decodePart).
 * @returns {Promise<{width: number, height: number, xRes: number, yRes: number, parts: object[],
 *   errors: string[]}>} Decoded image.
 */
export async function readIocaImage(file, row, options = {}) {
  const fields = await collectFields(file, row, new Set([IDD, IPD]));
  const idd = fields.find((f) => f.id === IDD)?.data;
  const image = parseIoca(concat(fields.filter((f) => f.id === IPD).map((f) => f.data)));
  if (idd) {
    // The IDD resolution writes the image into the Image Presentation Space; the Image Size
    // resolution is not used for that (IOCA Appendix D, MO:DCA IDD, Examples 1–3).
    image.xRes = 1440 / toPageUnits(idd[0], u(idd, 1, 2)) || image.xRes;
    image.yRes = 1440 / toPageUnits(idd[0], u(idd, 3, 2)) || image.yRes;
    image.width ||= u(idd, 5, 2);
    image.height ||= u(idd, 7, 2);
  }
  image.xRes ||= 240;
  image.yRes ||= 240;
  fillUnknownSizes(image);
  const parts = image.parts.map((p) => decodePart(p, options));
  return { width: image.width, height: image.height, xRes: image.xRes, yRes: image.yRes, parts, errors: [...new Set(parts.map((p) => p.error).filter(Boolean))] };
}

/**
 * Fills in image sizes given as zero (IOCA "Image Size", Table 28): JPEG data carries its size
 * in the frame header, and that size is used even when the Image Size parameter gives another
 * one (EC-9401: "the size detected from the image data is used"); for an untiled JPEG image it
 * is also the image size, not the IDD presentation space filled in before. For IBM MMR, G3 and
 * G4 an unknown height is taken from the image (the IDD size, filled in before), the decoder
 * stops at the end of the data.
 * @param {{width: number, height: number, parts: object[]}} image Parsed image (changed in place).
 * @returns {void}
 */
export function fillUnknownSizes(image) {
  const untiled = image.parts.length === 1 && !image.parts[0].tile;
  for (const p of image.parts) {
    if (p.compression === 0x83) {
      const sof = jpegFrameSize(p.bandData.size ? concat([...p.bandData.values()].flat()) : p.data);
      if (sof?.width && sof?.height) {
        p.width = sof.width;
        p.height = sof.height;
        if (untiled) Object.assign(image, { width: sof.width, height: sof.height });
      }
    }
    p.width ||= image.width;
    p.height ||= image.height;
  }
  if (image.parts.length === 1) {
    image.width ||= image.parts[0].width;
    image.height ||= image.parts[0].height;
  }
}

/**
 * Reads the size from a JPEG frame header (SOF marker).
 * @param {Uint8Array} d JPEG data.
 * @returns {{width: number, height: number}|null} Size, or null without a frame header.
 */
function jpegFrameSize(d) {
  const frame = jpegSegments(d).find((s) => isFrameMarker(s.marker) && s.data.length >= 5);
  return frame ? { width: u(frame.data, 3, 2), height: u(frame.data, 1, 2) } : null;
}

/**
 * Reads the JBIG2 data of an IOCA image (compression X'84', T311) as an embedded stream with its
 * size: an image of one part only (tiled JBIG2 images are not supported), size from the image or,
 * when IOCA gives none, from the JBIG2 page information.
 * @param {object} file File record.
 * @param {number} row Row of Begin Image Object.
 * @returns {Promise<{data: Uint8Array, width: number, height: number}|{error: string}>} Data, or
 *   why it cannot be shown.
 */
export async function readJbig2Image(file, row) {
  const fields = await collectFields(file, row, new Set([IDD, IPD]));
  const image = parseIoca(concat(fields.filter((f) => f.id === IPD).map((f) => f.data)));
  if (image.parts.length !== 1 || image.parts[0].compression !== 0x84) return { error: 'IOCA compression JBIG2 in tiled images not supported' };
  const part = image.parts[0];
  const data = jbig2Embedded(part.data);
  if (!data) return { error: 'JBIG2 file in random-access organization not supported' };
  const page = part.width && part.height ? null : jbig2PageSize(data);
  const width = part.width || page?.width || 0;
  const height = part.height || page?.height || 0;
  if (!width || !height) return { error: 'JBIG2 image without a size' };
  return { data, width, height };
}

/**
 * Mapping options of the object area (MO:DCA Reference AFPC-0004-11, Mapping Option triplet
 * X'04': X'00' position, X'10' position and trim, X'20' scale to fit, X'30' center and trim,
 * X'60' scale to fill; X'41', X'42' and X'50' replicate and trim are handled in renderIoca).
 */
const MAPPING = { position: 0x00, positionAndTrim: 0x10, scaleToFit: 0x20, centerAndTrim: 0x30, scaleToFill: 0x60 };

/**
 * Computes where an image is drawn inside its object area.
 * @param {{x: number, y: number, width: number|null, height: number|null, contentX: number,
 *   contentY: number, mappingOption: number|null}} area Object area (page units).
 * @param {number} w Image width in page units.
 * @param {number} h Image height in page units.
 * @returns {{rect: object, clip: object|null}} Destination rectangle and clip rectangle.
 */
export function placeInArea(area, w, h) {
  const aw = area.width ?? w;
  const ah = area.height ?? h;
  const clipRect = { x: area.x, y: area.y, width: aw, height: ah };
  // No Map Image Object: the architected default is scale to fit (MO:DCA, MIO semantics).
  switch (area.mappingOption ?? MAPPING.scaleToFit) {
    case MAPPING.scaleToFit: {
      const s = Math.min(aw / w, ah / h);
      return { rect: { x: area.x + (aw - w * s) / 2, y: area.y + (ah - h * s) / 2, width: w * s, height: h * s }, clip: null };
    }
    case MAPPING.scaleToFill:
      return { rect: { x: area.x, y: area.y, width: aw, height: ah }, clip: null };
    case MAPPING.centerAndTrim:
      return { rect: { x: area.x + (aw - w) / 2, y: area.y + (ah - h) / 2, width: w, height: h }, clip: clipRect };
    case 0x50: // replicate and trim: the first copy at the area origin (see replicate in renderIoca)
      return { rect: { x: area.x, y: area.y, width: w, height: h }, clip: clipRect };
    case MAPPING.positionAndTrim:
      return { rect: { x: area.x + area.contentX, y: area.y + area.contentY, width: w, height: h }, clip: clipRect };
    default:
      return { rect: { x: area.x + area.contentX, y: area.y + area.contentY, width: w, height: h }, clip: null };
  }
}

/**
 * Resolution of the presentation device for mappings that depend on it: the viewer takes the
 * document's resolution (from its page descriptor), 240 dpi when it names none (maintainer
 * decision 2026-11-28, review T359/T384).
 * @param {{resolution?: number|null}} r Render context.
 * @returns {number} Pels per inch.
 */
export function deviceResolution(r) {
  return r?.resolution || 240;
}

/**
 * Renders an IOCA image object as an image item.
 * @param {object} r Render context.
 * @param {object} file File record.
 * @param {number} row Row of Begin Image Object.
 * @param {object} env Environment of the including page.
 * @param {{x: number, y: number}} origin Origin in page units.
 * @param {object|null} [areaOverride] Object area from an Include Object field.
 * @returns {Promise<object[]>} Image item, or placeholder if the image cannot be decoded.
 */
async function renderIoca(r, file, row, env, origin, areaOverride = null) {
  const fields = await collectFields(file, row, new Set([IDD, IPD]));
  const image = parseIoca(concat(fields.filter((f) => f.id === IPD).map((f) => f.data)));
  const idd = fields.find((f) => f.id === IDD)?.data;
  // The IDD gives the Image Presentation Space: its resolution writes the image into it and its
  // size is what the mapping option maps into the object area; the image starts at its origin
  // (IOCA Appendix D, MO:DCA IDD). Without an IDD, the Image Size parameter is used.
  if (idd) {
    image.width ||= u(idd, 5, 2);
    image.height ||= u(idd, 7, 2);
  }
  fillUnknownSizes(image);
  const xRes = (idd ? 1440 / toPageUnits(idd[0], u(idd, 1, 2)) : 0) || image.xRes || 240;
  const yRes = (idd ? 1440 / toPageUnits(idd[0], u(idd, 3, 2)) : 0) || image.yRes || 240;
  const width = image.width || (idd ? u(idd, 5, 2) : 0);
  const height = image.height || (idd ? u(idd, 7, 2) : 0);
  const ipsWidth = (idd ? u(idd, 5, 2) : 0) || width;
  const ipsHeight = (idd ? u(idd, 7, 2) : 0) || height;
  const area = (await readObjectArea(file, row, env, areaOverride)) ?? { x: 0, y: 0, width: null, height: null, contentX: 0, contentY: 0, rotation: 0, mappingOption: null };
  const unsupported = [...new Set(image.parts.map((p) => p.compression))]
    .filter((c) => ![0x03, 0x01, 0x06, 0x82, 0x80, 0x81, 0x09, 0x0d, 0x0e, 0x0c, 0x83, 0x84, 0x20].includes(c));
  // Drawn as something else they would show wrong colors: a placeholder instead.
  unsupported.push(...new Set(image.parts.map(unsupportedIdes).filter(Boolean)));
  const report = (reason) => r.report({ severity: 'warning', code: 'unsupportedObject', fileId: file.id, offset: file.index.offset[row], params: { file: file.path, reason } });
  if (image.includedTiles) {
    // The other tiles are drawn; an image of included tiles only has nothing to draw.
    const reason = `IOCA Include Tile not supported (${image.includedTiles} of ${image.includedTiles + image.parts.length} tiles)`;
    if (image.parts.length) report(reason);
    else unsupported.push(reason);
  }
  let place;
  if (area.mappingOption === 0x41 || area.mappingOption === 0x42) {
    // IM migration mappings (MO:DCA "Coexistence Parameters"): each image point on one device pel
    // (X'42': on two by two), at the object area origin, trimmed to the object area. The device
    // resolution is the document's (maintainer decision 2026-11-28; 240 when not known).
    const pel = (1440 / deviceResolution(r)) * (area.mappingOption === 0x42 ? 2 : 1);
    const x = origin.x + area.x;
    const y = origin.y + area.y;
    place = { rect: { x, y, width: width * pel, height: height * pel },
      clip: area.width && area.height ? { x, y, width: area.width, height: area.height } : null };
  } else {
    const ips = placeInArea({ ...area, x: origin.x + area.x, y: origin.y + area.y }, ipsWidth * 1440 / xRes, ipsHeight * 1440 / yRes);
    const kx = ips.rect.width / (ipsWidth * 1440 / xRes || 1);
    const ky = ips.rect.height / (ipsHeight * 1440 / yRes || 1);
    place = { rect: { x: ips.rect.x, y: ips.rect.y, width: width * 1440 / xRes * kx, height: height * 1440 / yRes * ky }, clip: ips.clip };
  }
  if (!unsupported.length && image.parts.some((p) => p.compression === 0x84)) {
    // JBIG2 (T311): drawn by pdf.js from a one-page PDF with the image as a mask, so its 0 pels
    // stay transparent (workspace getEmbeddedObjectBytes builds it).
    const jbig2 = await readJbig2Image(file, row);
    if (jbig2.error) unsupported.push(jbig2.error);
    else {
      return [{ type: 'pdf', rect: place.rect, clip: place.clip, rotation: area.rotation ?? 0, pageNumber: 1, transparent: true,
        objectRef: `${file.id}:${row}`, sourceField: row, fileId: file.id }];
    }
  }
  if (unsupported.length) {
    const reason = typeof unsupported[0] === 'string' ? unsupported[0]
      : `IOCA compression ${unsupported.map((c) => COMPRESSIONS[c] ?? `X'${c.toString(16)}'`).join(', ')} not supported`;
    report(reason);
    return [{ type: 'placeholder', rect: place.rect, reason, sourceField: row, fileId: file.id }];
  }
  // Color of the significant points of a bilevel image: the Include Object's Color
  // Specification overrides the IDD's (MO:DCA IOB X'4E'); a tile's own Tile Set Color wins over both.
  const bilevel = image.parts.length && image.parts.every((p) => (p.ideSize ?? 1) === 1 && !p.bands);
  const color = bilevel ? (area.defaultColor ?? env.defaultColor ?? iddBilevelColor(idd)) : null;
  const item = { type: 'image', rect: place.rect, clip: place.clip, rotation: area.rotation, imageRef: `${file.id}:${row}`,
    colorSpace: image.parts[0]?.space ?? (image.parts[0]?.ideSize === 1 ? 'bilevel' : 'color'), pixelSpace: iocaPixelSpace(image.parts[0]),
    ...(color ? { imageColor: color.color, ...colorSpecField(color.spec) } : {}),
    sourceField: row, fileId: file.id };
  if (area.mappingOption === 0x50 && area.width && area.height) return replicate(item, { ...area, x: origin.x + area.x, y: origin.y + area.y });
  return [item];
}

/**
 * Replicate and trim (mapping option X'50', MO:DCA "Coexistence Parameters"): the presentation
 * space keeps its size, starts at the object area origin (the content offset is ignored) and is
 * repeated in X and Y until the area is filled; what falls outside the area is trimmed.
 * @param {object} item Image item placed at the object area origin.
 * @param {{x: number, y: number, width: number, height: number, rotation?: number}} area Object area (page units).
 * @returns {object[]} One item per copy, each clipped to the area (the area turns with them).
 */
export function replicate(item, area) {
  const { width, height } = item.rect;
  if (!(width > 0 && height > 0)) return [item];
  const clip = { x: area.x, y: area.y, width: area.width, height: area.height };
  const out = [];
  for (let y = 0; y < area.height && out.length < 10000; y += height) {
    for (let x = 0; x < area.width && out.length < 10000; x += width) {
      out.push({ ...item, rect: { x: area.x + x, y: area.y + y, width, height }, clip, ...(x || y ? { replica: true } : {}) });
    }
  }
  return out;
}

registerObjectRenderer(BIM, renderIoca);

export { BIM as BEGIN_IMAGE_OBJECT };
