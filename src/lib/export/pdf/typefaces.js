/**
 * The fonts behind the glyph runs of a page, as shapes for the PDF: AFP raster and outline fonts,
 * TrueType/OpenType fonts with their linked fonts, and the fonts that replace missing ones.
 *
 * A character is taken from the same font as on the screen. If that font does not have it, it comes from
 * the substitute fonts, and at last as a bitmap that `source.drawChar` draws (in the browser with a font
 * of the system, e.g. for Chinese text without its font).
 */

import { readFontMetrics, isFontFile, embeddingAllowed } from '../../foca/opentype.js';
import { sfntOutlineReader, cffFont } from '../../foca/sfnt-outlines.js';
import { glyphNameOf } from '../../foca/type1.js';

/**
 * @typedef {object} Typeface
 * @property {string} design Key of the design; fonts with the same one share their glyphs.
 * @property {string} name Font name.
 * @property {'outline'|'bitmap'} kind Kind of shapes.
 * @property {number} [unitsPerEm] Units of outlines.
 * @property {number} [emPels] Pels per em of bitmaps.
 * @property {number} [size] Font size in page units, when the glyph run does not give it (raster fonts).
 * @property {(id: string|number) => object|null} shape Shape of a glyph: `{path, advance}` or
 *   `{bitmap, advance}`.
 * @property {(char: string) => string|number|null} [glyphOf] Glyph of a character.
 */

/** Characters that are not drawn themselves: controls, joiners, direction marks. */
const INVISIBLE = /^[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u;

/**
 * The controls U+0080–U+009F: they appear where the code page of a font is unknown. Some fonts of the
 * system draw them as Windows-1252 does ("€" for U+0080), so they are drawn as on the screen.
 */
const C1 = /^[\u0080-\u009f]$/;

/**
 * Tells whether a character is a blank.
 * @param {string} char Character.
 * @returns {boolean} True for spaces.
 */
const isBlank = (char) => /^[\p{Zs}\t]$/u.test(char);

/**
 * The one character that a text stands for, with its accents.
 * @param {string} text Text of a code.
 * @returns {string|null} Character, or null if there are several; these are drawn by `source.drawChar`.
 */
function singleChar(text) {
  const [char, more] = [...text.normalize('NFC')];
  return more === undefined ? char ?? null : null;
}

/**
 * Finds characters in the character map of a font file. Symbol fonts have theirs from U+F000 on
 * (OpenType "cmap", encoding 3.0); as browsers do, U+0000–U+00FF are looked for there.
 * @param {Map<number, number>} cmap Character map.
 * @returns {(char: string) => number|null} Gives the glyph of a character.
 */
function lookup(cmap) {
  const has = (from, to) => { for (let c = from; c <= to; c++) if (cmap.has(c)) return true; return false; };
  const symbols = !has(0x21, 0x7e) && has(0xf020, 0xf0ff);
  return (text) => {
    const code = singleChar(text)?.codePointAt(0);
    if (code === undefined) return null;
    return cmap.get(code) || (symbols && code <= 0xff && cmap.get(0xf000 + code)) || null;
  };
}

/**
 * Tells whether a character of a TrueType or substitute font is not drawn, as on the screen: browsers
 * hide e.g. soft hyphens even if the font has a shape for them.
 * @param {string} char Character.
 * @returns {boolean} True for controls (without U+0080–U+009F), joiners and the like; false for blanks.
 */
const isHidden = (char) => INVISIBLE.test(char) && !C1.test(char) && !isBlank(char);

/**
 * Makes a typeface from a font file: TrueType/OpenType, or bare CFF, as some of the substitute fonts are.
 * @param {string} design Key of the design.
 * @param {string} name Font name.
 * @param {Uint8Array} bytes Font file.
 * @param {number} [fontIndex] Font in a collection.
 * @returns {Typeface|null} Typeface, or null if the file has no outlines that can be read.
 */
export function typefaceOf(design, name, bytes, fontIndex = 0) {
  try {
    if (isFontFile(bytes)) {
      const reader = sfntOutlineReader(bytes, fontIndex);
      if (!reader) return null;
      const metrics = readFontMetrics(bytes, fontIndex);
      return {
        design, name, kind: 'outline', unitsPerEm: reader.unitsPerEm,
        glyphOf: lookup(metrics.cmap),
        shape: (gid) => ({ path: reader.outline(gid)?.path ?? [], advance: metrics.advance(gid) }),
      };
    }
    const font = cffFont(bytes);
    if (!font) return null;
    return {
      design, name, kind: 'outline', unitsPerEm: font.unitsPerEm, shape: font.outline,
      glyphOf: (text) => { const char = singleChar(text); return char === null ? null : font.glyphs.get(glyphNameOf(char)) ?? null; },
    };
  } catch {
    return null;
  }
}

/**
 * Loads the fonts of pages.
 */
export class Typefaces {
  /**
   * Begins without fonts.
   * @param {import('./pdf-export.js').PdfSource} source Where fonts come from.
   * @param {boolean} [checkRights] Look which fonts may not be embedded (ISO 19005-2, 6.2.11.4.1).
   */
  constructor(source, checkRights = false) {
    this.source = source;
    this.checkRights = checkRights;
    /** @type {Set<string>} Names of the fonts that may not be embedded. */
    this.restricted = new Set();
    /** @type {Set<string>} Names of the TrueType/OpenType fonts that cannot be read and were replaced. */
    this.unreadable = new Set();
    /** @type {Map<string, {face: Typeface, glyphs: Map<string|number, object|null>}>} AFP fonts by reference. */
    this.afp = new Map();
    /** @type {Map<string, Typeface|null>} TrueType/OpenType fonts by reference. */
    this.files = new Map();
    /** @type {Map<string, Typeface|null>} Substitute fonts by family. */
    this.substitutes = new Map();
    /** @type {Map<string, object|null>} "family char" → drawn character. */
    this.drawn = new Map();
  }

  /**
   * Loads what the glyph runs of a page need.
   * @param {object[]} runs Glyph runs.
   * @returns {Promise<void>} Resolves when loaded.
   */
  async prepare(runs) {
    const wanted = new Map();
    for (const { font, ids } of runs) {
      if (font.kind !== 'raster' && font.kind !== 'outline') continue;
      if (!wanted.has(font.ref)) wanted.set(font.ref, { font, ids: new Set() });
      for (const id of ids) wanted.get(font.ref).ids.add(id);
    }
    for (const { font, ids } of wanted.values()) {
      try {
        await this.#loadGlyphs(font, ids);
      } catch {
        // `glyph` reports the font for each run that needs it.
      }
    }
    for (const run of runs) {
      if (run.font.kind !== 'raster' && run.font.kind !== 'outline') await this.#loadChars(run);
    }
  }

  /**
   * Loads glyphs of an AFP font (or of a TrueType font used by glyph numbers).
   * @param {object} font Font descriptor.
   * @param {Set<string|number>} ids Glyphs.
   * @returns {Promise<void>} Resolves when loaded.
   */
  async #loadGlyphs(font, ids) {
    let entry = this.afp.get(font.ref);
    const missing = [...ids].filter((id) => !entry?.glyphs.has(id));
    if (!missing.length) return;
    const got = await this.source.call('getGlyphs', font.ref, missing);
    if (!entry) {
      if (this.checkRights && font.glyphIds) {
        try {
          const { fullName, bytes, fontIndex } = await this.source.call('getFontBytes', font.ref);
          this.#checkRights(fullName, bytes, fontIndex);
        } catch {
          // Nothing is known about its rights; its glyphs were read.
        }
      }
      const glyphs = new Map();
      const shape = (id) => glyphs.get(id) ?? null;
      const design = got.design ?? font.ref;
      let face;
      if (font.kind === 'raster') {
        // The em of a raster font is not needed to place its glyphs; viewers mark text by it. The
        // design keeps the first value.
        const known = [...this.afp.values()].find((e) => e.face.design === design);
        const tallest = got.glyphs.reduce((m, g) => Math.max(m, g.height), 0);
        const emPels = known?.face.emPels ?? Math.max(8, Math.round(tallest * 1.2));
        face = { design, name: font.name, kind: 'bitmap', emPels, size: (emPels * 1440) / (got.resolution || 240), shape };
      } else {
        face = { design, name: font.name, kind: 'outline', unitsPerEm: got.unitsPerEm ?? 1000, shape };
      }
      this.afp.set(font.ref, entry = { face, glyphs });
    }
    for (const id of missing) entry.glyphs.set(id, null);
    for (const g of got.glyphs) {
      entry.glyphs.set(g.id, font.kind === 'raster' ? { bitmap: g, advance: g.advance ?? g.a + g.width } : { path: g.path, advance: g.advance ?? 0 });
    }
  }

  /**
   * Remembers a font that may not be embedded.
   * @param {string} name Font name.
   * @param {Uint8Array} bytes Font file.
   * @param {number} [fontIndex] Font in a collection.
   * @returns {void}
   */
  #checkRights(name, bytes, fontIndex) {
    if (this.checkRights && !embeddingAllowed(bytes, fontIndex)) this.restricted.add(name);
  }

  /**
   * Loads the fonts of a run that is drawn by characters, and draws the characters that none has.
   * @param {object} run Glyph run.
   * @returns {Promise<void>} Resolves when loaded.
   */
  async #loadChars(run) {
    const { font } = run;
    if (font.kind === 'truetype') {
      for (const ref of [font.ref, ...(font.linked ?? [])]) {
        if (this.files.has(ref)) continue;
        this.files.set(ref, null);
        try {
          const { bytes, fullName, design, fontIndex } = await this.source.call('getFontBytes', ref);
          this.#checkRights(fullName, bytes, fontIndex);
          const known = [...this.files.values()].find((f) => f?.design === design);
          this.files.set(ref, known ?? typefaceOf(design, fullName, bytes, fontIndex));
        } catch {
          // Its characters come from the substitute fonts.
        }
        if (ref === font.ref && !this.files.get(ref)) this.unreadable.add(font.name ?? ref);
      }
    }
    const family = font.family ?? 'sans-serif';
    for (const char of new Set(run.chars ?? run.text)) {
      if (!char || isBlank(char) || isHidden(char) || this.#fromFiles(font, char)) continue;
      await this.#loadSubstitute(family);
      if (this.#fromSubstitutes(family, char)) continue;
      await this.#loadSubstitute('sans-serif');
      const key = `${family} ${char}`;
      if (this.#fromSubstitutes(family, char) || this.drawn.has(key)) continue;
      this.drawn.set(key, await this.source.drawChar?.(char, family) ?? null);
    }
    // For the width of blanks, and for the layout of substitute text.
    if (font.kind === 'substitute') await this.#loadSubstitute(family);
  }

  /**
   * Loads a substitute font once.
   * @param {string} family 'serif', 'sans-serif' or 'monospace'.
   * @returns {Promise<void>} Resolves when loaded.
   */
  async #loadSubstitute(family) {
    if (this.substitutes.has(family)) return;
    this.substitutes.set(family, null);
    const found = await this.source.substituteFont?.(family);
    if (found) this.substitutes.set(family, typefaceOf(`substitute ${family}`, found.name, found.bytes));
  }

  /**
   * Finds a character in the TrueType/OpenType font of a run or its linked fonts.
   * @param {object} font Font descriptor.
   * @param {string} char Character.
   * @returns {{face: Typeface, id: number, shape: object}|null} Glyph.
   */
  #fromFiles(font, char) {
    if (font.kind !== 'truetype') return null;
    for (const ref of [font.ref, ...(font.linked ?? [])]) {
      const found = glyphIn(this.files.get(ref), char);
      if (found) return found;
    }
    return null;
  }

  /**
   * Finds a character in the substitute fonts.
   * @param {string} family Family.
   * @param {string} char Character.
   * @returns {{face: Typeface, id: string|number, shape: object}|null} Glyph.
   */
  #fromSubstitutes(family, char) {
    return glyphIn(this.substitutes.get(family), char) ?? glyphIn(this.substitutes.get('sans-serif'), char);
  }

  /**
   * Gives the glyph of one character of a run; `prepare` was called for the run.
   * @param {object} run Glyph run.
   * @param {number} i Position in the run.
   * @returns {{face: Typeface, id: string|number, shape: object, char: string}|null} Glyph; null when nothing
   *   is drawn. `lost` instead of a face: the character cannot be drawn at all.
   */
  glyph(run, i) {
    const { font } = run;
    const char = (run.chars ?? [...run.text])[i] ?? '';
    if (font.kind === 'raster' || font.kind === 'outline') {
      const face = this.afp.get(font.ref)?.face;
      if (!face) throw new Error(`the font ${font.name ?? ''} cannot be read`);
      const shape = face.shape(run.ids[i]);
      if (shape) return { face, id: run.ids[i], shape, char };
      // Fonts often have no shape for the blank; it is still part of the text.
      return isBlank(char) ? this.#blank(face, char, run, i) : null;
    }
    if (!char || isHidden(char)) return null;
    const family = font.family ?? 'sans-serif';
    const found = this.#fromFiles(font, char) ?? this.#fromSubstitutes(family, char);
    if (found) return { ...found, char };
    if (isBlank(char)) {
      const face = [font.ref, ...(font.linked ?? [])].map((ref) => this.files.get(ref)).find(Boolean) ?? this.substitutes.get(family);
      return face ? this.#blank(face, char, run, i) : null;
    }
    const drawn = this.drawn.get(`${family} ${char}`);
    if (!drawn && INVISIBLE.test(char)) return null;
    if (!drawn) return { lost: true, char };
    const face = { design: `drawn ${family}`, name: family, kind: 'bitmap', emPels: drawn.emPels };
    return { face, id: char, shape: { bitmap: drawn, advance: drawn.advance }, char };
  }

  /**
   * A blank in a font without a shape for it, as wide as the run has it.
   * @param {Typeface} face Font.
   * @param {string} char Character.
   * @param {object} run Glyph run.
   * @param {number} i Position in the run.
   * @returns {{face: Typeface, id: string, shape: object, char: string}} Glyph.
   */
  #blank(face, char, run, i) {
    const size = face.size ?? run.font.size ?? 200;
    const share = i + 1 < run.dx.length ? Math.max(0, run.dx[i + 1] - run.dx[i]) / size : 0.25;
    const advance = share * (face.kind === 'bitmap' ? face.emPels : face.unitsPerEm);
    return { face, id: 'blank', shape: face.kind === 'bitmap' ? { bitmap: null, advance } : { path: [], advance }, char };
  }
}

/**
 * Finds a character in a typeface.
 * @param {Typeface|null|undefined} face Typeface.
 * @param {string} char Character.
 * @returns {{face: Typeface, id: string|number, shape: object}|null} Glyph.
 */
function glyphIn(face, char) {
  const id = face?.glyphOf(char) ?? null;
  const shape = id === null ? null : face.shape(id);
  return shape ? { face, id, shape } : null;
}
