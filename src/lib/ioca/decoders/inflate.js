/**
 * Deflate decoder (RFC 1951) with the zlib wrapper (RFC 1950), for TIFF images with Adobe Deflate
 * compression (8, and the older code 32946). Synchronous, so the TIFF reader can stay synchronous
 * (the platform's DecompressionStream is asynchronous). The zlib checksum is not checked.
 */

/** Base lengths and extra bits of length codes 257–285. */
const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
/** Base distances and extra bits of distance codes 0–29. */
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
  8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
/** Order of the code length code lengths in a dynamic block header. */
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/**
 * Builds a canonical Huffman decoding table from code lengths.
 * @param {ArrayLike<number>} lengths Code length of each symbol (0 = unused).
 * @returns {{counts: Uint16Array, symbols: Uint16Array}} Codes per length and symbols in code order.
 */
function huffman(lengths) {
  const counts = new Uint16Array(16);
  for (const l of Array.from(lengths)) counts[l]++;
  counts[0] = 0;
  const offs = new Uint16Array(16);
  for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + counts[i - 1];
  const symbols = new Uint16Array(lengths.length);
  for (let s = 0; s < lengths.length; s++) if (lengths[s]) symbols[offs[lengths[s]]++] = s;
  return { counts, symbols };
}

/** Fixed Huffman tables (block type 1). */
const FIXED = (() => {
  const lit = new Uint8Array(288);
  lit.fill(8, 0, 144); lit.fill(9, 144, 256); lit.fill(7, 256, 280); lit.fill(8, 280, 288);
  return { lit: huffman(lit), dist: huffman(new Uint8Array(30).fill(5)) };
})();

/**
 * Inflates zlib-wrapped (or raw) Deflate data.
 * @param {Uint8Array} data Compressed bytes; a zlib header (CMF/FLG) is recognized and skipped.
 * @param {number} [expected] Expected output size (a hint; decoding stops at the final block).
 * @returns {Uint8Array} Decompressed bytes (as far as the data goes, if it is cut or broken).
 */
export function inflate(data, expected = 0) {
  const pos = (data.length >= 2 && (data[0] & 0x0f) === 8 && ((data[0] << 8) | data[1]) % 31 === 0) ? 2 : 0;
  return run(data, pos, expected, false).bytes;
}

/**
 * Inflates one raw Deflate stream (RFC 1951, no wrapper) that starts at a given offset, and tells
 * where it ends, for formats that put several streams one after another (EXI compression, T399).
 * @param {Uint8Array} data Bytes.
 * @param {number} [start] Offset of the stream.
 * @param {number} [limit] Most decompressed bytes.
 * @returns {{bytes: Uint8Array, end: number}} Decompressed bytes and the offset after the stream.
 * @throws {RangeError} If the stream is cut, broken or too large.
 */
export function inflateRaw(data, start = 0, limit = Infinity) {
  return run(data, start, 0, true, limit);
}

/**
 * Decodes Deflate blocks up to the final block.
 * @param {Uint8Array} data Bytes.
 * @param {number} pos Offset of the first block.
 * @param {number} expected Expected output size (a hint).
 * @param {boolean} strict Throw on cut or broken data instead of keeping what was decoded.
 * @param {number} [limit] Most decompressed bytes.
 * @returns {{bytes: Uint8Array, end: number}} Decompressed bytes and the offset after the last block.
 */
function run(data, pos, expected, strict, limit = Infinity) {
  let bitBuf = 0;
  let bitCnt = 0;
  let out = new Uint8Array(Math.max(expected, 1024));
  let len = 0;
  const need = (n) => {
    if (len + n <= out.length) return;
    if (len + n > limit) throw new RangeError('deflate data is too large');
    const bigger = new Uint8Array(Math.max(out.length * 2, len + n));
    bigger.set(out.subarray(0, len));
    out = bigger;
  };
  const bits = (n) => {
    while (bitCnt < n) {
      if (pos >= data.length) throw new RangeError('deflate data ends early');
      bitBuf |= data[pos++] << bitCnt;
      bitCnt += 8;
    }
    const v = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCnt -= n;
    return v;
  };
  const decode = (h) => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let l = 1; l < 16; l++) {
      code |= bits(1);
      const count = h.counts[l];
      if (code - count < first) return h.symbols[index + (code - first)];
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new RangeError('bad deflate code');
  };
  try {
    let last = 0;
    while (!last) {
      last = bits(1);
      const type = bits(2);
      if (type === 0) {
        bitBuf = 0;
        bitCnt = 0;
        const n = data[pos] | (data[pos + 1] << 8);
        pos += 4;
        if (strict && pos + n > data.length) throw new RangeError('deflate data ends early');
        need(n);
        out.set(data.subarray(pos, pos + n), len);
        len += Math.min(n, data.length - pos);
        pos += n;
        continue;
      }
      let lit = FIXED.lit;
      let dist = FIXED.dist;
      if (type === 2) {
        const hlit = bits(5) + 257;
        const hdist = bits(5) + 1;
        const hclen = bits(4) + 4;
        const cl = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) cl[CL_ORDER[i]] = bits(3);
        const clh = huffman(cl);
        const lengths = new Uint8Array(hlit + hdist);
        for (let i = 0; i < hlit + hdist;) {
          const sym = decode(clh);
          if (sym < 16) lengths[i++] = sym;
          else {
            const [repeat, value] = sym === 16 ? [3 + bits(2), lengths[i - 1] ?? 0] : sym === 17 ? [3 + bits(3), 0] : [11 + bits(7), 0];
            lengths.fill(value, i, i + repeat);
            i += repeat;
          }
        }
        lit = huffman(lengths.subarray(0, hlit));
        dist = huffman(lengths.subarray(hlit));
      } else if (type !== 1) {
        throw new RangeError('bad deflate block type');
      }
      for (;;) {
        const sym = decode(lit);
        if (sym < 256) {
          need(1);
          out[len++] = sym;
        } else if (sym === 256) {
          break;
        } else {
          const k = sym - 257;
          const n = LENGTH_BASE[k] + bits(LENGTH_EXTRA[k]);
          const d = decode(dist);
          const back = DIST_BASE[d] + bits(DIST_EXTRA[d]);
          need(n);
          for (let i = 0; i < n; i++, len++) out[len] = out[len - back];
        }
      }
    }
  } catch (e) {
    // Cut or broken data: keep what was decoded.
    if (strict) throw e;
  }
  return { bytes: out.subarray(0, len), end: pos };
}
