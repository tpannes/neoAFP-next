/**
 * Checks the fonts of copied pages for PDF/A-2b (ISO 19005-2, 6.2.11; after afpkit,
 * crates/afpkit-afp/src/objcontainer/present/archive_fonts.rs): every character that is shown is in the font
 * data and as wide as the page says. The parts of ISO 32000-1 are named with its number.
 */

import { characterMaps, readFontMetrics, tableDirectory } from '../../foca/opentype.js';
import { readCff } from '../../foca/sfnt-outlines.js';
import { STANDARD_ENCODING, glyphNameOf, readType1, runCharString } from '../../foca/type1.js';
import { latin1 } from '../../pdf/syntax.js';
import { notAllowed } from './page-archive.js';

/** Flags of fonts with characters of their own and of the others (ISO 32000-1, 9.8.2). */
const SYMBOLIC = 4;
const NOT_SYMBOLIC = 32;
/** Most that a width may differ from the font data, in thousandths of the font size. */
const TOLERANCE = 1;
/** Highest number of a character in a CID-keyed font (6.1.13). */
const MAX_CID = 65535;
/** Most widths that a font may set. */
const MAX_WIDTHS = 1_000_000;
/** Tables that a TrueType font needs. */
const TABLES = ['glyf', 'loca', 'head', 'hhea', 'hmtx', 'maxp'];

/**
 * Names the characters of a code page (ISO 32000-1, annex D).
 * @param {string} label Name of the code page for TextDecoder.
 * @param {Record<number, string>} own Names that differ.
 * @returns {string[]} Names by code.
 */
function codePageNames(label, own) {
  const names = [];
  for (let code = 32; code < 256; code++) names[code] = own[code] ?? glyphNameOf(new TextDecoder(label).decode(Uint8Array.of(code))) ?? undefined;
  return names;
}

/** Encodings that fonts can name. In WinAnsiEncoding, codes without a character are bullets. */
const ENCODINGS = new Map([
  ['/WinAnsiEncoding', codePageNames('windows-1252', Object.fromEntries([127, 129, 141, 143, 144, 157].map((code) => [code, 'bullet'])))],
  // The code page has the euro where the encoding has the sign for any currency.
  ['/MacRomanEncoding', codePageNames('macintosh', { 219: 'currency' })],
  ['/StandardEncoding', STANDARD_ENCODING],
]);

/** Name of a character → its code in Unicode; if several characters have the name, the first one. */
const UNICODES = new Map();
for (const code of [...Array.from({ length: 0x260 }, (_, i) => i + 32), ...Array.from({ length: 0x400 }, (_, i) => i + 0x2000), 0xfb01, 0xfb02]) {
  const name = glyphNameOf(String.fromCharCode(code));
  if (name && !UNICODES.has(name)) UNICODES.set(name, code);
}

/**
 * Reads a map of characters from TrueType data.
 * @param {Uint8Array} data Font file.
 * @returns {{width: (glyph: number|undefined) => number|undefined, maps: ReturnType<typeof characterMaps>}} Width by
 *   glyph number in thousandths of the font size, and the character maps.
 */
function readTrueType(data) {
  const tables = tableDirectory(data);
  const inside = [...tables.values()].every(({ offset, length }) => offset + length <= data.length);
  if (!inside || TABLES.some((name) => !tables.has(name)) || tables.size !== (data[4] << 8 | data[5])) throw new RangeError('damaged');
  const count = data[tables.get('maxp').offset + 4] << 8 | data[tables.get('maxp').offset + 5];
  const { unitsPerEm, advance } = readFontMetrics(data);
  return { maps: characterMaps(data), width: (glyph) => (glyph > 0 && glyph < count ? (advance(glyph) * 1000) / unitsPerEm : undefined) };
}

/**
 * Reads Compact Font Format, which may be in an OpenType font.
 * @param {Uint8Array} data Font data.
 * @returns {import('../../foca/sfnt-outlines.js').CffFont & {width: (glyph: number|undefined) => number|undefined}} Font, with the
 *   width by glyph number in thousandths of the font size.
 */
function readCompact(data) {
  let table = data;
  if (latin1(data.subarray(0, 4)) === 'OTTO') {
    const { offset, length } = tableDirectory(data).get('CFF ');
    table = data.subarray(offset, offset + length);
  }
  const font = readCff(table);
  if (table[0] !== 1 || !font.sound) throw new RangeError('damaged');
  return { ...font, width: (glyph) => (glyph > 0 && glyph < font.count ? (font.outline(glyph).advance * 1000) / font.unitsPerEm : undefined) };
}

/**
 * Reads the encoding of a Type 1 font.
 * @param {Uint8Array} data Font data.
 * @returns {string[]} Names by code.
 */
function type1Encoding(data) {
  const text = latin1(data.subarray(0, 65536)).split('eexec')[0];
  if (/\/Encoding\s+StandardEncoding\s+def/.test(text)) return STANDARD_ENCODING;
  const names = [];
  for (const [, code, name] of text.matchAll(/\bdup\s+(\d+)\s*\/([^\s/]+)\s+put\b/g)) names[Number(code)] = name;
  return names;
}

/**
 * A font of a copied page.
 */
export class ArchiveFont {
  /**
   * Reads a font and checks its dictionaries.
   * @param {Map<string, any>} font Copied font.
   */
  constructor(font) {
    const subtype = font.get('Subtype');
    if (font.get('Type') !== '/Font' || (subtype !== '/Type3' && !font.has('BaseFont'))) throw notAllowed('fonts without a type or name');
    this.name = String(font.get('BaseFont') ?? '/of drawings').slice(1);
    /** Bytes of a code. */
    this.size = subtype === '/Type0' ? 2 : 1;
    /** Size of the unit of widths, in thousandths of the font size. */
    this.unit = 1;
    /** @type {Map<number, number>} Widths by code. */
    this.widths = new Map();
    /** @type {number|undefined} Width of the other characters. */
    this.defaultWidth = undefined;
    /** @type {((code: number) => number|undefined)|null} Width in the font data; null without data. */
    this.found = null;
    /** Codes that are right. */
    this.checked = new Set();
    if (subtype === '/Type0') {
      this.#readComposite(font);
      return;
    }
    if (subtype === '/TrueType') this.#readSimpleTrueType(font);
    else if (subtype === '/Type1') this.#readNamed(font);
    else if (subtype === '/Type3') this.#readDrawn(font);
    else throw notAllowed('this kind of font');
    this.#readWidths(font);
  }

  /**
   * Checks the characters of a text.
   * @param {string} text Bytes, one character each.
   * @param {boolean} visible False for text that is not drawn.
   * @returns {void}
   */
  show(text, visible) {
    if (text.length % this.size) throw notAllowed(`this text in font ${this.name}`);
    if (!this.found) {
      if (visible && text) throw new RangeError(`font ${this.name} is not embedded`);
      return;
    }
    for (let i = 0; i < text.length; i += this.size) {
      const code = this.size === 1 ? text.charCodeAt(i) : text.charCodeAt(i) * 256 + text.charCodeAt(i + 1);
      if (this.checked.has(code)) continue;
      const found = this.found(code);
      if (found === undefined) throw new RangeError(`character ${code} is missing in font ${this.name}`);
      const width = this.widths.get(code) ?? this.defaultWidth;
      // Not the opposite: a width may be no number.
      if (!(Math.abs(width - found) * this.unit <= TOLERANCE)) throw new RangeError(`character ${code} of font ${this.name} has another width than in the font data`);
      this.checked.add(code);
    }
  }

  /**
   * Reads the font data, which the descriptor names.
   * @param {Map<string, any>} font Font.
   * @param {Record<string, (data: Uint8Array) => any>} readers Reader by the kind of data: name of the entry, or the format in
   *   FontFile3.
   * @returns {any} What the reader gives; null without data.
   */
  #program(font, readers) {
    const descriptor = font.get('FontDescriptor');
    const entries = descriptor?.dict ?? descriptor;
    const keys = ['FontFile', 'FontFile2', 'FontFile3'].filter((key) => entries?.has(key));
    if (!keys.length) return null;
    const file = entries.get(keys[0]);
    const read = readers[keys[0] === 'FontFile3' ? file.dict.get('Subtype') : keys[0]];
    if (keys.length > 1 || !read) throw notAllowed('font data of another kind');
    try {
      return read(file.data);
    } catch {
      throw new RangeError(`the data of font ${this.name} cannot be read`);
    }
  }

  /**
   * Reads the widths of a simple font (6.2.11.2).
   * @param {Map<string, any>} font Font.
   * @returns {void}
   */
  #readWidths(font) {
    const [first, last, widths] = ['FirstChar', 'LastChar', 'Widths'].map((key) => font.get(key));
    if (!(first >= 0 && last <= 255 && widths?.length === last - first + 1)) throw notAllowed('fonts with another number of widths');
    widths.forEach((width, i) => this.widths.set(first + i, width));
  }

  /**
   * Reads the names that an encoding gives to codes in addition to its base.
   * @param {Map<string, any>} encoding Encoding.
   * @returns {string[]} Names by code.
   */
  #differences(encoding) {
    const names = [];
    let code = 0;
    for (const item of encoding.get('Differences') ?? []) {
      if (typeof item === 'string') names[code++] = item.slice(1);
      else if (Number.isInteger(item) && item >= 0 && item < 256) code = item;
      else throw notAllowed('a damaged encoding');
    }
    return names;
  }

  /**
   * Reads the encoding of a simple font.
   * @param {Map<string, any>} font Font.
   * @returns {{base: string[]|null, own: string[]}} Names by code: of the encoding it names, and its own.
   */
  #encoding(font) {
    const encoding = font.get('Encoding');
    const entries = encoding?.dict ?? encoding;
    const name = entries instanceof Map ? entries.get('BaseEncoding') : entries;
    if (name !== undefined && !ENCODINGS.has(name)) throw notAllowed('this encoding of a font');
    return { base: ENCODINGS.get(name) ?? null, own: entries instanceof Map ? this.#differences(entries) : [] };
  }

  /**
   * Reads a simple TrueType font (6.2.11.6).
   * @param {Map<string, any>} font Font.
   * @returns {void}
   */
  #readSimpleTrueType(font) {
    const descriptor = font.get('FontDescriptor');
    const flags = (descriptor?.dict ?? descriptor)?.get('Flags') ?? 0;
    const symbols = (flags & SYMBOLIC) !== 0;
    if (descriptor && symbols === ((flags & NOT_SYMBOLIC) !== 0)) throw notAllowed('these flags of a TrueType font');
    if (symbols && font.has('Encoding')) throw notAllowed('an encoding for a font of symbols');
    const { base, own } = this.#encoding(font);
    if (!symbols && (!base || base === STANDARD_ENCODING || own.some((name) => !UNICODES.has(name)))) throw notAllowed('this encoding of a TrueType font');
    const program = this.#program(font, { FontFile2: readTrueType });
    if (!program) return;
    const { maps, width } = program;
    const map = (platform, encoding) => maps.find((m) => m.platform === platform && m.encoding === encoding)?.map;
    if (symbols) {
      const windows = map(3, 0);
      if (!windows && maps.length !== 1) throw notAllowed('this font of symbols');
      // The codes of symbols may begin at X'F000'.
      this.found = (code) => width(windows ? windows.get(code) ?? windows.get(0xf000 + code) : map(1, 0)?.get(code));
      return;
    }
    const [windows, mac] = [map(3, 1), map(1, 0)];
    if (!(windows || (mac && !own.length))) throw notAllowed('this character map of a TrueType font');
    this.found = (code) => {
      const name = own[code] ?? base[code];
      return width(windows ? windows.get(UNICODES.get(name)) : mac.get(ENCODINGS.get('/MacRomanEncoding').indexOf(name)));
    };
  }

  /**
   * Reads a simple font whose characters have names: Type 1 or CFF.
   * @param {Map<string, any>} font Font.
   * @returns {void}
   */
  #readNamed(font) {
    const compact = (data) => {
      const cff = readCompact(data);
      if (cff.keyed) throw new RangeError('damaged');
      return { width: (name) => cff.width(cff.glyphs.get(name)), encoding: cff.encoding() };
    };
    const type1 = (data) => {
      const { charStrings, subrs, lenIV, fontMatrix } = readType1(data);
      const more = { subrs, lenIV, glyph: (name) => charStrings.get(name) ?? null };
      return { width: (name) => (charStrings.has(name) ? runCharString(charStrings.get(name), more).advance * fontMatrix[0] * 1000 : undefined), encoding: type1Encoding(data) };
    };
    const program = this.#program(font, { FontFile: type1, '/Type1C': compact, '/OpenType': compact });
    const { base, own } = this.#encoding(font);
    if (!program) return;
    this.found = (code) => {
      const name = own[code] ?? (base ?? program.encoding)[code];
      return name === undefined || name === '.notdef' ? undefined : program.width(name);
    };
  }

  /**
   * Reads a font whose characters are drawings (ISO 32000-1, 9.6.5).
   * @param {Map<string, any>} font Font.
   * @returns {void}
   */
  #readDrawn(font) {
    const { own } = this.#encoding(font);
    const scale = font.get('FontMatrix')?.[0];
    if (typeof scale !== 'number') throw notAllowed('fonts without a scale');
    this.unit = Math.max(1, Math.abs(scale) * 1000);
    this.found = (code) => {
      const drawing = own[code] === '.notdef' ? null : font.get('CharProcs').get(own[code]);
      // The copy has one operator in each line; the first one sets the width.
      const width = drawing && /^(\S+) [^\n]*d[01](\n|$)/.exec(latin1(drawing.data.subarray(0, 256)));
      return width ? Number(width[1]) : undefined;
    };
  }

  /**
   * Reads a font whose characters have numbers (ISO 32000-1, 9.7).
   * @param {Map<string, any>} font Font.
   * @returns {void}
   */
  #readComposite(font) {
    const value = font.get('DescendantFonts')?.[0];
    const descendant = value?.dict ?? value;
    if (!(descendant instanceof Map) || descendant.get('Type') !== '/Font' || !descendant.has('BaseFont') || !descendant.has('CIDSystemInfo')) throw notAllowed('damaged fonts');
    // Other encodings, in the file or known by name, are rare.
    if (!['/Identity-H', '/Identity-V'].includes(font.get('Encoding'))) throw new RangeError('the encoding of a font in it is not checked for PDF/A');
    this.#readCidWidths(descendant);
    if (descendant.get('Subtype') === '/CIDFontType0') {
      const program = this.#program(descendant, { '/CIDFontType0C': readCompact, '/OpenType': readCompact });
      if (program) this.found = (cid) => program.width(program.keyed ? program.glyphs.get(cid) : cid);
      return;
    }
    if (descendant.get('Subtype') !== '/CIDFontType2') throw notAllowed('this kind of font');
    const program = this.#program(descendant, { FontFile2: readTrueType });
    if (!program) return;
    const table = descendant.get('CIDToGIDMap');
    if (table !== '/Identity' && !table?.data) throw notAllowed('fonts without a table of glyphs');
    this.found = (cid) => program.width(table.data ? table.data[2 * cid] << 8 | table.data[2 * cid + 1] : cid);
  }

  /**
   * Reads the widths of a font whose characters have numbers (ISO 32000-1, 9.7.4.3).
   * @param {Map<string, any>} font Font.
   * @returns {void}
   */
  #readCidWidths(font) {
    this.defaultWidth = font.get('DW') ?? 1000;
    const list = font.get('W') ?? [];
    let count = 0;
    for (let i = 0; i < list.length;) {
      const [first, second] = [list[i], list[i + 1]];
      const widths = Array.isArray(second) ? second : null;
      const last = widths ? first + widths.length - 1 : Math.min(second, MAX_CID);
      if (!(first >= 0) || !(last >= first - 1) || (!widths && i + 2 >= list.length)) throw notAllowed('damaged widths');
      count += last - first + 1;
      if (count > MAX_WIDTHS) throw notAllowed('so many widths');
      for (let cid = first; cid <= last; cid++) this.widths.set(cid, widths ? widths[cid - first] : list[i + 2]);
      i += widths ? 2 : 3;
    }
  }
}
