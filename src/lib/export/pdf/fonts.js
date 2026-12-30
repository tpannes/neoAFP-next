/**
 * Fonts of a PDF file (ISO 32000-1, 9.6 to 9.10): every font of the file holds only the glyphs that its
 * pages use, and is written at the end (after afpkit, crates/afpkit-pdf/src/font).
 *
 * - Outlines: a TrueType file as Type 0 font with two-byte codes, which are the glyph numbers.
 * - Bitmaps (AFP raster fonts): Type 3 fonts, each glyph an image mask in the resolution of the font.
 *
 * A glyph gets one code per character it stands for, so that searched and copied text is right also
 * where two characters look the same (ToUnicode, 9.10.3).
 */

import { ascii, num, nums, subsetName } from './syntax.js';
import { TrueTypeFont } from './truetype.js';

/** Most glyphs of a font of outlines, with the one for missing characters. */
const MOST_OUTLINES = 65535;
/** Most glyphs of a font of bitmaps; the code 0 is not used. */
const MOST_BITMAPS = 255;
/** Most characters of a section of a ToUnicode table (Adobe Technical Note #5014). */
const MOST_ENTRIES = 100;

/**
 * @typedef {object} PlacedGlyph
 * @property {number} font Object number of the font.
 * @property {string} code Code as hexadecimal digits.
 * @property {number} width Advance in thousandths of the font size.
 */

/**
 * Text that a glyph can be searched by: without the values that mark the end or the byte order of a text
 * (ISO 19005-2, 6.2.11.7.2), and without U+FFFD, which stands for an unknown character.
 * @param {string|null|undefined} text Characters of the glyph.
 * @returns {string} Text, perhaps empty.
 */
export function searchable(text) {
  return (text ?? '').replace(/[\0\ufeff\ufffe\ufffd]/g, '');
}

/**
 * Writes the ToUnicode table of a font whose codes begin with 1.
 * @param {string[]} texts Text of each code.
 * @param {number} size Bytes per code.
 * @returns {string|null} CMap, or null if no text is known.
 */
export function toUnicode(texts, size) {
  const hex = (n, digits) => n.toString(16).toUpperCase().padStart(digits, '0');
  const known = texts.map((text, i) => [i + 1, text]).filter(([, text]) => text);
  if (!known.length) return null;
  const digits = 2 * size;
  let out = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n'
    + '/CIDSystemInfo <</Registry(Adobe)/Ordering(UCS)/Supplement 0>> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n'
    + `1 begincodespacerange\n<${hex(0, digits)}><${'F'.repeat(digits)}>\nendcodespacerange\n`;
  for (let i = 0; i < known.length; i += MOST_ENTRIES) {
    const part = known.slice(i, i + MOST_ENTRIES);
    out += `${part.length} beginbfchar\n`;
    for (const [code, text] of part) {
      out += `<${hex(code, digits)}><${Array.from({ length: text.length }, (_, k) => hex(text.charCodeAt(k), 4)).join('')}>\n`;
    }
    out += 'endbfchar\n';
  }
  return `${out}endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
}

/** A font of outlines that gets glyphs. */
class OutlineFont {
  /**
   * Begins a font.
   * @param {import('./file.js').PdfFile} file File.
   * @param {{name: string, unitsPerEm: number}} face Source font.
   */
  constructor(file, face) {
    this.file = file;
    this.number = file.reserve();
    this.name = face.name;
    this.font = new TrueTypeFont(face.unitsPerEm);
    this.widths = [];
    this.texts = [];
  }

  /**
   * Adds a glyph.
   * @param {{path: any[][], advance: number}} shape Outline and advance in units of the source font.
   * @param {string} text Its characters.
   * @returns {PlacedGlyph} Glyph.
   */
  add(shape, text) {
    const { gid, width } = this.font.add(shape.path, shape.advance);
    this.widths.push(width);
    this.texts.push(text);
    return { font: this.number, code: gid.toString(16).padStart(4, '0'), width };
  }

  /**
   * Tells whether there is no room for another glyph.
   * @returns {boolean} True if full.
   */
  get full() {
    return this.widths.length + 1 >= MOST_OUTLINES;
  }

  /**
   * Writes the font: program, descriptor (9.8), descendant font (9.7.4), ToUnicode table, Type 0 font.
   * @returns {void}
   */
  write() {
    const { file, font } = this;
    const name = subsetName(this.number, this.name);
    const data = font.bytes();
    const program = file.stream(`/Length1 ${data.length}`, data);
    const share = (v) => num((v * 1000) / font.units, 0);
    const [ascent, descent] = font.heights;
    // Symbolic (4): the codes belong to no standard encoding.
    const descriptor = file.object(`<</Type/FontDescriptor/FontName/${name}/Flags 4/FontBBox[${font.bounds.map(share).join(' ')}]/ItalicAngle 0`
      + `/Ascent ${share(ascent)}/Descent ${share(descent)}/CapHeight ${share(ascent)}/StemV 80/FontFile2 ${program} 0 R>>`);
    const descendant = file.object(`<</Type/Font/Subtype/CIDFontType2/BaseFont/${name}/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>`
      + `/FontDescriptor ${descriptor} 0 R/DW 0/W[1[${nums(this.widths)}]]/CIDToGIDMap/Identity>>`);
    const table = toUnicode(this.texts, 2);
    const meaning = table ? `/ToUnicode ${file.stream('', table)} 0 R` : '';
    file.object(`<</Type/Font/Subtype/Type0/BaseFont/${name}/Encoding/Identity-H/DescendantFonts[${descendant} 0 R]${meaning}>>`, this.number);
  }
}

/** A font of bitmaps that gets glyphs (Type 3, 9.6.5). */
class BitmapFont {
  /**
   * Begins a font.
   * @param {import('./file.js').PdfFile} file File.
   * @param {{emPels: number}} face Source font: pels per em.
   */
  constructor(file, face) {
    this.file = file;
    this.number = file.reserve();
    this.pel = 1000 / face.emPels;
    this.widths = [];
    this.texts = [];
    this.procedures = [];
    this.bounds = [0, 0, 0, 0];
  }

  /**
   * Adds a glyph; its procedure is written at once.
   * @param {{bitmap: {width: number, height: number, rowBytes: number, bits: Uint8Array, a: number,
   *   baseOffset: number}|null, advance: number}} shape Dots, left edge and height above the baseline
   *   in pels (null: blank), and advance in pels.
   * @param {string} text Its characters.
   * @returns {PlacedGlyph} Glyph.
   */
  add({ bitmap, advance }, text) {
    const width = Number(num(Math.max(0, advance) * this.pel));
    let procedure = `${num(width)} 0 0 0 0 0 d1\n`;
    if (bitmap && bitmap.width > 0 && bitmap.height > 0) {
      const box = [bitmap.a, bitmap.baseOffset - bitmap.height, bitmap.a + bitmap.width, bitmap.baseOffset].map((v) => v * this.pel);
      this.bounds = [Math.min(this.bounds[0], box[0]), Math.min(this.bounds[1], box[1]), Math.max(this.bounds[2], box[2]), Math.max(this.bounds[3], box[3])];
      const head = ascii(`${num(width)} 0 ${nums([Math.floor(box[0]), Math.floor(box[1]), Math.ceil(box[2]), Math.ceil(box[3])])} d1\n`
        + `${num(box[2] - box[0], 3)} 0 0 ${num(box[3] - box[1], 3)} ${num(box[0], 3)} ${num(box[1], 3)} cm\n`
        // An inline image (8.9.7): the bits of the dots are set.
        + `BI/W ${bitmap.width}/H ${bitmap.height}/BPC 1/IM true/D[1 0]\nID `);
      const rows = packedRows(bitmap);
      const tail = ascii('\nEI');
      procedure = new Uint8Array(head.length + rows.length + tail.length);
      procedure.set(head);
      procedure.set(rows, head.length);
      procedure.set(tail, head.length + rows.length);
    }
    this.procedures.push(this.file.shared('', procedure));
    this.widths.push(width);
    this.texts.push(text);
    return { font: this.number, code: this.widths.length.toString(16).padStart(2, '0'), width };
  }

  /**
   * Tells whether there is no room for another glyph.
   * @returns {boolean} True if full.
   */
  get full() {
    return this.widths.length >= MOST_BITMAPS;
  }

  /**
   * Writes the font.
   * @returns {void}
   */
  write() {
    const { file, bounds: b, procedures } = this;
    const table = toUnicode(this.texts, 1);
    const meaning = table ? `/ToUnicode ${file.stream('', table)} 0 R` : '';
    const names = procedures.map((_, i) => `/g${i + 1}`);
    file.object(`<</Type/Font/Subtype/Type3/FontBBox[${nums([Math.floor(b[0]), Math.floor(b[1]), Math.ceil(b[2]), Math.ceil(b[3])])}]`
      + `/FontMatrix[.001 0 0 .001 0 0]/Resources<<>>/FirstChar 1/LastChar ${procedures.length}/Widths[${nums(this.widths)}]`
      + `/Encoding<</Type/Encoding/Differences[1${names.join('')}]>>/CharProcs<<${procedures.map((p, i) => `${names[i]} ${p} 0 R`).join('')}>>${meaning}>>`, this.number);
  }
}

/**
 * Rows of a bitmap without superfluous bytes, as PDF images have them (8.9.3).
 * @param {{width: number, height: number, rowBytes: number, bits: Uint8Array}} bitmap Bitmap.
 * @returns {Uint8Array} Rows; what the data lacks is blank.
 */
export function packedRows({ width, height, rowBytes, bits }) {
  const need = Math.ceil(width / 8);
  if (rowBytes === need && bits.length === need * height) return bits;
  const out = new Uint8Array(need * height);
  for (let y = 0; y < height; y++) out.set(bits.subarray(y * rowBytes, y * rowBytes + Math.min(need, rowBytes)), y * need);
  return out;
}

/**
 * The fonts of a file.
 */
export class PdfFonts {
  /**
   * Begins without fonts.
   * @param {import('./file.js').PdfFile} file File.
   */
  constructor(file) {
    this.file = file;
    /** @type {Map<string, {current: OutlineFont|BitmapFont|null, glyphs: Map<string, PlacedGlyph>}>} By design. */
    this.series = new Map();
  }

  /**
   * Gives the code of a glyph, adding it when it is used for the first time.
   * @param {import('./typefaces.js').Typeface} face Source font.
   * @param {string|number} id Glyph in that font.
   * @param {{path?: any[][], bitmap?: object|null, advance: number}} shape Its shape.
   * @param {string} char Characters it stands for.
   * @returns {PlacedGlyph} Glyph.
   */
  glyph(face, id, shape, char) {
    let series = this.series.get(face.design);
    if (!series) this.series.set(face.design, series = { current: null, glyphs: new Map() });
    const text = searchable(char);
    const key = `${id}\n${text}`;
    let placed = series.glyphs.get(key);
    if (!placed) {
      series.current ??= face.kind === 'bitmap' ? new BitmapFont(this.file, face) : new OutlineFont(this.file, face);
      placed = series.current.add(shape, text);
      series.glyphs.set(key, placed);
      if (series.current.full) {
        series.current.write();
        series.current = null;
      }
    }
    return placed;
  }

  /**
   * Writes the fonts that are not complete yet.
   * @returns {void}
   */
  finish() {
    for (const series of this.series.values()) series.current?.write();
    this.series.clear();
  }
}
