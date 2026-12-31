/**
 * Unpacks the data of PDF streams (ISO 32000-1, 7.4). Damaged data is refused, not repaired. Filters of
 * images are left to others.
 */

import { inflateRaw } from '../ioca/decoders/inflate.js';
import { decodeLzw } from '../ioca/decoders/lzw.js';
import { isSpace } from './syntax.js';

/** Most unpacked bytes of data whose end is searched. */
const MAX_SEARCHED = 128 * 1024 * 1024;

/** Short names of filters, which only images between operators have (table 94). */
export const SHORT_FILTERS = new Map([['/AHx', '/ASCIIHexDecode'], ['/A85', '/ASCII85Decode'], ['/Fl', '/FlateDecode'],
  ['/RL', '/RunLengthDecode'], ['/CCF', '/CCITTFaxDecode'], ['/DCT', '/DCTDecode'], ['/LZW', '/LZWDecode']]);
/** Filters that only images have. */
export const IMAGE_FILTERS = new Set(['/CCITTFaxDecode', '/JBIG2Decode', '/DCTDecode', '/JPXDecode']);

/**
 * Makes the error for data that cannot be unpacked.
 * @returns {RangeError} Error.
 */
const damaged = () => new RangeError('it has data that cannot be read');
/**
 * Makes the error for data that would take too much memory.
 * @returns {RangeError} Error.
 */
export const tooLarge = () => new RangeError('it is too large');

/**
 * Inflates zlib data (FlateDecode, 7.4.4) with the decoder of the platform, which checks it.
 * @param {Uint8Array} data Data.
 * @param {number} limit Most bytes of the result.
 * @param {boolean} keep False: only look whether the data is right.
 * @returns {Promise<Uint8Array>} Result; empty without `keep`.
 */
async function inflate(data, limit, keep) {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    let part;
    try {
      part = await reader.read();
    } catch {
      throw damaged();
    }
    if (part.done) break;
    size += part.value.length;
    if (size > limit) {
      reader.cancel().catch(() => {});
      throw tooLarge();
    }
    if (keep) parts.push(part.value);
  }
  const out = new Uint8Array(keep ? size : 0);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/**
 * Inflates zlib data. Some programs count bytes behind it to the data; they are left out.
 * @param {Uint8Array} data Data.
 * @param {number} limit Most bytes of the result.
 * @param {boolean} keep False: only look whether the data is right.
 * @returns {Promise<{bytes: Uint8Array, packed: Uint8Array}>} Result, and the data without what does not belong to it.
 */
async function inflateData(data, limit, keep) {
  try {
    return { bytes: await inflate(data, limit, keep), packed: data };
  } catch (error) {
    if (error.message !== damaged().message) throw error;
  }
  let end;
  try {
    // Two bytes of the zlib header, and four of the checksum behind the data.
    end = inflateRaw(data, 2, Math.min(limit, MAX_SEARCHED)).end + 4;
  } catch {
    throw damaged();
  }
  if (end >= data.length) throw damaged();
  const packed = data.subarray(0, end);
  return { bytes: await inflate(packed, limit, keep), packed };
}

/**
 * Decodes LZW data (7.4.4).
 * @param {Uint8Array} data Data.
 * @param {number} limit Most bytes of the result.
 * @param {boolean} early Codes get longer one code early.
 * @returns {Uint8Array} Bytes.
 */
function unpackedLzw(data, limit, early) {
  try {
    return decodeLzw(data, 0, { limit, early });
  } catch {
    throw damaged();
  }
}

/**
 * Decodes hexadecimal digits (7.4.2) or base 85 (7.4.3).
 * @param {Uint8Array} data Data up to "~>" or ">".
 * @param {number} base 16 or 85.
 * @returns {Uint8Array} Bytes.
 */
function decodeText(data, base) {
  const out = [];
  const size = base === 16 ? 2 : 5;
  let group = [];
  const flush = () => {
    const missing = size - group.length;
    if (base === 16) out.push(group[0] * 16 + (group[1] ?? 0));
    else {
      if (missing === 4) throw damaged();
      const value = [...group, ...Array(missing).fill(84)].reduce((sum, digit) => sum * 85 + digit, 0);
      if (value > 0xffffffff) throw damaged();
      for (let i = 0; i < 4 - missing; i++) out.push(Math.floor(value / 2 ** (24 - 8 * i)) & 255);
    }
    group = [];
  };
  for (const c of data) {
    if (isSpace(c)) continue;
    if (c === (base === 16 ? 0x3e : 0x7e)) {
      if (group.length) flush();
      return Uint8Array.from(out);
    }
    if (base === 85 && c === 0x7a && !group.length) { out.push(0, 0, 0, 0); continue; }
    const digit = base === 85 ? c - 33 : parseInt(String.fromCharCode(c), 16);
    if (!(digit >= 0 && digit < base)) throw damaged();
    group.push(digit);
    if (group.length === size) flush();
  }
  throw damaged();
}

/**
 * Decodes run lengths (7.4.5).
 * @param {Uint8Array} data Data.
 * @param {number} limit Most bytes of the result.
 * @returns {{bytes: Uint8Array, packed: Uint8Array}} Bytes, and the data up to its mark for the end.
 */
function decodeRuns(data, limit) {
  const parts = [];
  let size = 0;
  let at = 0;
  for (;;) {
    const n = data[at++];
    if (n === 128) break;
    const part = n < 128 ? data.subarray(at, at + n + 1) : new Uint8Array(257 - n).fill(data[at]);
    if (n === undefined || (n < 128 ? part.length !== n + 1 : at >= data.length)) throw damaged();
    at += n < 128 ? n + 1 : 1;
    size += part.length;
    if (size > limit) throw tooLarge();
    parts.push(part);
  }
  const out = new Uint8Array(size);
  let to = 0;
  for (const p of parts) { out.set(p, to); to += p.length; }
  return { bytes: out, packed: data.subarray(0, at) };
}

/**
 * Takes the PNG predictors back (7.4.4.4; ISO/IEC 15948, 9).
 * @param {Uint8Array} data Rows, each after the number of its predictor.
 * @param {number} pixelBytes Bytes of a pixel, at least 1.
 * @param {number} rowBytes Bytes of a row.
 * @returns {Uint8Array} Rows.
 */
function unpredicted(data, pixelBytes, rowBytes) {
  if (data.length % (rowBytes + 1)) throw damaged();
  const rows = data.length / (rowBytes + 1);
  const out = new Uint8Array(rows * rowBytes);
  for (let y = 0; y < rows; y++) {
    const kind = data[y * (rowBytes + 1)];
    if (kind > 4) throw damaged();
    const from = y * (rowBytes + 1) + 1;
    const to = y * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const left = x >= pixelBytes ? out[to + x - pixelBytes] : 0;
      const up = y ? out[to + x - rowBytes] : 0;
      const corner = y && x >= pixelBytes ? out[to + x - rowBytes - pixelBytes] : 0;
      let base = [0, left, up, (left + up) >> 1][kind];
      if (kind === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        base = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[to + x] = data[from + x] + base;
    }
  }
  return out;
}

/**
 * Undoes one filter.
 * @param {string} name Name of the filter.
 * @param {Map<string, any>|null} parameters Its parameters, without references.
 * @param {Uint8Array} data Data.
 * @param {number} limit Most bytes of the result.
 * @returns {Promise<Uint8Array>} Result.
 */
export async function undo(name, parameters, data, limit) {
  if (name === '/ASCIIHexDecode' || name === '/ASCII85Decode') return decodeText(data, name === '/ASCIIHexDecode' ? 16 : 85);
  if (name === '/RunLengthDecode') return decodeRuns(data, limit).bytes;
  if (name !== '/FlateDecode' && name !== '/LZWDecode') throw new RangeError(`it has data with the filter ${name.slice(1)}`);
  const out = name === '/FlateDecode' ? (await inflateData(data, limit, true)).bytes : unpackedLzw(data, limit, parameters?.get('EarlyChange') !== 0);
  const predictor = parameters?.get('Predictor') ?? 1;
  if (predictor === 1) return out;
  if (!(predictor >= 10 && predictor <= 15)) throw damaged();
  const bits = (parameters.get('Colors') ?? 1) * (parameters.get('BitsPerComponent') ?? 8);
  const rowBytes = Math.ceil((bits * (parameters.get('Columns') ?? 1)) / 8);
  if (!(bits > 0) || !(rowBytes > 0 && rowBytes < 1e6)) throw damaged();
  return unpredicted(out, Math.max(1, bits >> 3), rowBytes);
}

/**
 * Looks whether packed data that is taken over as it is can be unpacked.
 * @param {string} name Name of its first filter.
 * @param {Uint8Array} data Data.
 * @param {number} limit Most bytes of the unpacked data.
 * @returns {Promise<Uint8Array>} The data without what does not belong to it.
 */
export async function verified(name, data, limit) {
  if (name === '/RunLengthDecode') return decodeRuns(data, limit).packed;
  return name === '/FlateDecode' ? (await inflateData(data, limit, false)).packed : data;
}
