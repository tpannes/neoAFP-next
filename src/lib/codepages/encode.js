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

import { loadCodePage, decode, isSingleByte, mbcsTable, unpackPairs } from './index.js';

/** Canonical encodings of the multi-byte IBM code pages, built on first use. */
const encodeMaps = new Map();

/** Mixed single/double-byte EBCDIC code pages (shift-out/shift-in). */
export const MIXED_EBCDIC = new Set(['ebcdic-930', 'ebcdic-939', 'ebcdic-1390', 'ebcdic-1399', 'ebcdic-935', 'ebcdic-1388']);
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

/** GB18030 four-byte sequences of BMP characters (char → bytes), built on first use. */
let gbFour = null;

/**
 * The GB18030 four-byte sequence of a character (test report finding 16). Characters beyond the
 * BMP follow a linear rule from X'90308130' (GB 18030-2005, 4.2); the BMP characters without a
 * one- or two-byte code are the 39,420 sequences X'81308130'–X'8431A439', read once from the
 * decoder.
 * @param {string} c One character.
 * @returns {number[]|null} Four bytes, or null if the character has none.
 */
function gb18030FourBytes(c) {
  const bytesOf = (p) => [0x81 + Math.floor(p / 12600), 0x30 + (Math.floor(p / 1260) % 10), 0x81 + (Math.floor(p / 10) % 126), 0x30 + (p % 10)];
  const cp = c.codePointAt(0);
  if (cp >= 0x10000) {
    // Pointer 189,000 is X'90308130' (= 0x10000).
    const p = 189000 + cp - 0x10000;
    return bytesOf(p);
  }
  if (!gbFour) {
    gbFour = new Map();
    const seq = new Uint8Array(4);
    for (let p = 0; p < 39420; p++) {
      seq.set(bytesOf(p));
      const ch = decode('gb18030', seq);
      if ([...ch].length === 1 && ch !== '\ufffd' && !gbFour.has(ch)) gbFour.set(ch, [...seq]);
    }
  }
  return gbFour.get(c) ?? null;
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
  t = { one: new Map(), two: new Map(), multi: new Map() };
  if (!DOUBLE_EBCDIC.has(id)) {
    for (let b = 0; b < 256; b++) {
      if (MIXED_EBCDIC.has(id) && (b === 0x0e || b === 0x0f)) continue;
      // Lead bytes of two-byte characters; in Shift-JIS X'A1'–X'DF' are half-width katakana of
      // their own (WHATWG Encoding, Shift_JIS; test report 4 finding 9).
      if (MULTI_ASCII.has(id) && b >= 0x81 && !(id === 'shift-jis' && b >= 0xa1 && b <= 0xdf)) continue;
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
        // A two-byte character that stands for two code points (CCSID 1390/1399: kana with a
        // combining mark; test report 8 finding 17, code review F-14).
        // Only EBCDIC double-byte characters: in ASCII-based code pages two single bytes decode
        // to two characters too (code review on 2.0.5 F-11).
        else if ((MIXED_EBCDIC.has(id) || DOUBLE_EBCDIC.has(id)) && [...c].length === 2 && !c.includes('�') && !t.multi.has(c)) t.multi.set(c, (hi << 8) | lo);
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
  // A lone surrogate is no character: it cannot be written in any encoding (test report
  // finding 13; UTF-16 would write it unchanged and read it back the same).
  const lone = /\p{Cs}/u.exec(text);
  if (lone) throw new NotEncodableError(id, lone[0]);
  let bytes;
  if (id === 'utf-8') {
    bytes = new TextEncoder().encode(text);
  } else if (id === 'utf-16be' || id === 'utf-16le' || id === 'ucs-2be') {
    // UCS-2 has no surrogate pairs: characters beyond U+FFFF cannot be written (report 6 f. 1).
    if (id === 'ucs-2be') {
      const wide = [...text].find((c) => c.codePointAt(0) > 0xffff);
      if (wide) throw new NotEncodableError(id, wide);
    }
    bytes = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      bytes[2 * i + (id !== 'utf-16le' ? 0 : 1)] = c >> 8;
      bytes[2 * i + (id !== 'utf-16le' ? 1 : 0)] = c & 0xff;
    }
  } else if (mbcsTable(id)) {
    // IBM-942/943: the canonical bytes of the IBM converter (another sequence may decode to the
    // same character, test report 8 findings 01 and 06).
    if (!encodeMaps.has(id)) encodeMaps.set(id, new Map(unpackPairs(mbcsTable(id).encodePacked).map(([c, v]) => [String.fromCharCode(c), v])));
    const map = encodeMaps.get(id);
    const out = [];
    for (const c of text) {
      const v = map.get(c);
      if (v === undefined) throw new NotEncodableError(id, c);
      if (v > 0xff) out.push(v >> 8, v & 0xff); else out.push(v);
    }
    bytes = Uint8Array.from(out);
  } else {
    const t = reverseTable(id);
    const out = [];
    let double = false;
    const chars = [...text];
    for (let k = 0; k < chars.length; k++) {
      const c = chars[k];
      // Two code points that one two-byte character stands for come first (longest match).
      const pairText = k + 1 < chars.length ? c + chars[k + 1] : null;
      if (pairText && t.multi.has(pairText)) {
        if (MIXED_EBCDIC.has(id) && !double) { out.push(0x0e); double = true; }
        const v = t.multi.get(pairText);
        out.push(v >> 8, v & 0xff);
        k++;
      } else if (t.one.has(c)) {
        if (double) { out.push(0x0f); double = false; }
        out.push(t.one.get(c));
      } else if (t.two.has(c)) {
        if (MIXED_EBCDIC.has(id) && !double) { out.push(0x0e); double = true; }
        const v = t.two.get(c);
        out.push(v >> 8, v & 0xff);
      } else if (id === 'gb18030' && gb18030FourBytes(c)) {
        out.push(...gb18030FourBytes(c));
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
