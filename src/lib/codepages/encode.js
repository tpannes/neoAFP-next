/**
 * Encoding text into a code page: the reverse of decode() in index.js, for the editor (feature
 * 002-afp-editor, research E6) when it writes TLE values and NOP texts.
 *
 * The reverse tables are built from the decoders themselves, so every character a code page can
 * show is written with the bytes that decode to it: single-byte code pages by decoding each of
 * the 256 bytes, two-byte characters by decoding every byte pair once. Every result is checked by
 * decoding it again; text that does not come back unchanged cannot be represented.
 *
 * Mixed EBCDIC code pages (Japanese, Chinese) switch to two-byte characters with shift-out X'0E'
 * and back with shift-in X'0F' (as the decoder reads them).
 */

import { loadCodePage, decode, isSingleByte } from './index.js';

/** Mixed single/double-byte EBCDIC code pages (shift-out/shift-in). */
const MIXED_EBCDIC = new Set(['ebcdic-930', 'ebcdic-939', 'ebcdic-1390', 'ebcdic-1399', 'ebcdic-935', 'ebcdic-1388']);
/** Pure double-byte EBCDIC code pages. */
const DOUBLE_EBCDIC = new Set(['ebcdic-300']);
/** ASCII-based code pages with two-byte characters (lead byte ≥ X'81'). */
const MULTI_ASCII = new Set(['shift-jis', 'gbk', 'gb18030']);

/** Built reverse tables by code page id: {one: Map<char, byte>, two: Map<char, number>}. */
const tables = new Map();

/** Error thrown for text a code page cannot represent (code `notEncodable`). */
export class NotEncodableError extends Error {
  /**
   * @param {string} codePage Code page id.
   * @param {string} char First character that cannot be written.
   */
  constructor(codePage, char) {
    super(`"${char}" cannot be written in ${codePage}`);
    this.code = 'notEncodable';
    this.codePage = codePage;
    this.char = char;
  }
}

/**
 * Builds (once) the reverse table of a code page.
 * @param {string} id Code page id (loaded).
 * @returns {{one: Map<string, number>, two: Map<string, number>}} Character → byte, character →
 *   byte pair (16-bit number).
 */
function reverseTable(id) {
  let t = tables.get(id);
  if (t) return t;
  t = { one: new Map(), two: new Map() };
  if (!DOUBLE_EBCDIC.has(id)) {
    for (let b = 0; b < 256; b++) {
      if (MIXED_EBCDIC.has(id) && (b === 0x0e || b === 0x0f)) continue;
      if (MULTI_ASCII.has(id) && b >= 0x81) continue;
      const c = decode(id, Uint8Array.of(b));
      if ([...c].length === 1 && c !== '�' && !t.one.has(c)) t.one.set(c, b);
    }
  }
  if (!isSingleByte(id)) {
    const pair = new Uint8Array(4);
    for (let hi = 0x40; hi < 0x100; hi++) {
      for (let lo = 0x40; lo < 0x100; lo++) {
        let c;
        if (MIXED_EBCDIC.has(id)) {
          pair.set([0x0e, hi, lo, 0x0f]);
          c = decode(id, pair);
        } else {
          c = decode(id, Uint8Array.of(hi, lo));
        }
        if ([...c].length === 1 && c !== '�' && !t.one.has(c) && !t.two.has(c)) t.two.set(c, (hi << 8) | lo);
      }
    }
  }
  tables.set(id, t);
  return t;
}

/**
 * Encodes text in a code page.
 * @param {string} id Code page id (see listCodePages in index.js).
 * @param {string} text Text.
 * @returns {Promise<Uint8Array>} Bytes that decode to exactly the text.
 * @throws {NotEncodableError} If a character has no representation in the code page.
 */
export async function encodeText(id, text) {
  await loadCodePage(id);
  let bytes;
  if (id === 'utf-8') {
    bytes = new TextEncoder().encode(text);
  } else if (id === 'utf-16be' || id === 'utf-16le') {
    bytes = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      bytes[2 * i + (id === 'utf-16be' ? 0 : 1)] = c >> 8;
      bytes[2 * i + (id === 'utf-16be' ? 1 : 0)] = c & 0xff;
    }
  } else {
    const t = reverseTable(id);
    const out = [];
    let double = false;
    for (const c of text) {
      if (t.one.has(c)) {
        if (double) { out.push(0x0f); double = false; }
        out.push(t.one.get(c));
      } else if (t.two.has(c)) {
        if (MIXED_EBCDIC.has(id) && !double) { out.push(0x0e); double = true; }
        const v = t.two.get(c);
        out.push(v >> 8, v & 0xff);
      } else {
        throw new NotEncodableError(id, c);
      }
    }
    if (double) out.push(0x0f);
    bytes = Uint8Array.from(out);
  }
  // Every encoding is checked by decoding it again (e.g. lone surrogates in UTF-8).
  const back = decode(id, bytes);
  if (back !== text) {
    const at = [...text].findIndex((c, k) => [...back][k] !== c);
    throw new NotEncodableError(id, [...text][Math.max(0, at)] ?? '');
  }
  return bytes;
}
