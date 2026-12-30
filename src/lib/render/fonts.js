/**
 * Font manager: turns the font mappings of a page (Map Coded Font, Map Data Resource) into
 * fonts the text interpreter can use, loading AFP fonts and TrueType/OpenType fonts through the
 * resource catalog and falling back to substitute fonts when something is missing (FR-012,
 * FR-021).
 *
 * Every resolved font gets a reference (`ref`) that the viewer uses to ask for glyph bitmaps
 * (raster fonts) or font bytes (TrueType/OpenType).
 */

import { readCodedFont, specifiedSize } from '../foca/coded-font.js';
import { readCodePage } from '../foca/code-page.js';
import { readFontCharacterSet, metricsFor, glyphBitmap } from '../foca/font-character-set.js';
import { gcgidToUnicode, learnFromCodePage, substituteFamily } from '../foca/gcgid-unicode.js';
import { readFontMetrics } from '../foca/opentype.js';
import { sfntOutlineReader } from '../foca/sfnt-outlines.js';
import { loadCodePage, decode, codePageIdFromCcsid, isSingleByte } from '../codepages/index.js';
import { collectFields, concat } from '../modca/access.js';

/** Default size for substitute fonts when nothing else is known: 10 point in 1/1440 inch. */
const DEFAULT_SIZE = 200;

/**
 * @typedef {object} FontSpec
 * @property {string} [codedFont] Coded font name.
 * @property {string} [characterSet] Font character set name.
 * @property {string} [codePage] Code page name.
 * @property {number} [rotation] Character rotation in degrees.
 * @property {number|null} [height] Font size in 1/1440 inch (outline fonts).
 * @property {number} [width] Horizontal font size in 1/1440 inch (MCF X'5D' or X'1F' FtWidth):
 *   outline characters are stretched by width / height (anamorphic scaling).
 * @property {{name: string, height: number|null}} [dataObject] TrueType/OpenType font reference.
 */

/**
 * Loads and caches fonts for one document.
 */
export class FontManager {
  /**
   * Creates a font manager.
   * @param {object} options Options.
   * @param {import('../resources/resolver.js').ResourceCatalog} options.catalog Resource catalog.
   * @param {(fileId: string) => object} options.getFile Returns a file record.
   * @param {Map<string, Promise<object>>} options.resourceCache Shared cache of parsed resources.
   * @param {Map<string, object>} options.handles Shared registry of font handles by ref.
   * @param {string} options.documentFileId Requesting document.
   * @param {number|null} options.resolution Document resolution for resource selection.
   * @param {(d: object) => void} options.report Records a diagnostic.
   */
  constructor(options) {
    Object.assign(this, options);
    /** @type {Map<string, Promise<object>>} spec key → handle */
    this.bySpec = new Map();
    this.reported = new Set();
  }

  /**
   * Loads a parsed resource once (shared across documents).
   * @param {object} entry Resource catalog entry.
   * @param {(file: object, row: number) => Promise<object>} reader Parser.
   * @returns {Promise<object>} Parsed resource.
   */
  #cached(entry, reader) {
    if (!this.resourceCache.has(entry.id)) this.resourceCache.set(entry.id, reader(this.getFile(entry.fileId), entry.beginRow));
    return this.resourceCache.get(entry.id);
  }

  /**
   * Looks up and parses a named AFP resource.
   * @param {string} type Resource type.
   * @param {string} name Resource name.
   * @param {(file: object, row: number) => Promise<object>} reader Parser.
   * @returns {Promise<object|null>} Parsed resource, or null if missing.
   */
  async #load(type, name, reader) {
    if (!name) return null;
    const entry = await this.catalog.lookup(type, name, { documentFileId: this.documentFileId, resolution: this.resolution });
    return entry ? this.#cached(entry, reader) : null;
  }

  /**
   * Reports a missing font once per name.
   * @param {string} name Font name.
   * @param {string} kind What is missing.
   * @param {{type: string, name: string}[]} list Collects it for the font's descriptor.
   * @returns {void}
   */
  #missing(name, kind, list) {
    list.push({ type: kind, name });
    const key = `${kind}:${name}`;
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.report({ severity: 'warning', code: 'missingResource', fileId: this.documentFileId, params: { name, type: kind } });
    this.report({ severity: 'warning', code: 'fontSubstituted', fileId: this.documentFileId, params: { name } });
  }

  /**
   * Reports once that a coded font was replaced by its X0 variant.
   * @param {string} name Requested coded font, e.g. "X1NEOAF1".
   * @param {string} alias Coded font used instead, e.g. "X0NEOAF1".
   * @returns {void}
   */
  #redirected(name, alias) {
    const key = `redirect:${name}`;
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.report({ severity: 'info', code: 'fontSubstituted', messageKey: 'diagnostic.fontRedirected',
      fileId: this.documentFileId, params: { name, substitute: alias } });
  }

  /**
   * Returns the font for a mapping.
   * @param {FontSpec} spec Font mapping.
   * @returns {Promise<import('../ptoca/ptoca.js').TextFont & {ref: string, descriptor: object}>} Font.
   */
  resolve(spec) {
    const key = JSON.stringify(spec);
    if (!this.bySpec.has(key)) this.bySpec.set(key, this.#create(spec));
    return this.bySpec.get(key);
  }

  /**
   * Creates a font handle.
   * @param {FontSpec} spec Font mapping.
   * @returns {Promise<object>} Font handle.
   */
  async #create(spec) {
    const missing = [];
    const handle = await this.#build(spec, missing);
    // Which font resources were missing, on the descriptor that every glyph run carries: the
    // Resource-Explorer's preview lists them (FR-054), also after the warning was logged once.
    if (missing.length) handle.descriptor.missing = missing;
    return handle;
  }

  /**
   * Builds a font handle (see #create).
   * @param {FontSpec} spec Font mapping.
   * @param {{type: string, name: string}[]} missing Collects the missing font resources.
   * @returns {Promise<object>} Font handle.
   */
  async #build(spec, missing) {
    if (spec.dataObject) return this.#trueType(spec, missing);
    let { characterSet, codePage } = spec;
    let size = spec.height ?? null;
    let width = spec.height ? (spec.width ?? null) : null;
    let adjust = null;
    const label = spec.codedFont || characterSet || '?';
    if (spec.codedFont) {
      let cf = await this.#load('codedFont', spec.codedFont, readCodedFont);
      const alias = redirectedCodedFont(spec.codedFont);
      if (!cf && alias) {
        cf = await this.#load('codedFont', alias, readCodedFont);
        if (cf) this.#redirected(spec.codedFont, alias);
      }
      // A double-byte raster coded font has one CFI group per section (X'41'–X'FE', the first
      // byte of each character code), each with its own character set and code page (FOCA CFI).
      const sections = !characterSet && !codePage ? (cf?.parts ?? []).filter((p) => p.section >= 0x41 && p.section <= 0xfe) : [];
      if (sections.length > 1) return this.#sectioned(spec, sections, missing);
      if (cf?.parts[0]) {
        characterSet ||= cf.parts[0].fcsName;
        codePage ||= cf.parts[0].cpName;
        // The Metric Adjustment triplet applies only when the CFI's specified size is used (FOCA X'79').
        if (!size && specifiedSize(cf.parts[0].verticalSize)) adjust = cf.metricAdjustment ?? null;
        if (!size && specifiedSize(cf.parts[0].verticalSize)) {
          // CFI size, 1/20 pt = 1/1440 in, and its horizontal scale factor (FOCA; 0 = uniform).
          size = specifiedSize(cf.parts[0].verticalSize);
          width = spec.width ?? (cf.parts[0].horizontalScale || null);
        }
      } else if (!cf) {
        this.#missing(spec.codedFont, 'codedFont', missing);
      }
    }
    const cp = await this.#load('codePage', codePage, readCodePage);
    if (cp) await learnFromCodePage(cp);
    const fcs = await this.#load('fontCharacterSet', characterSet, readFontCharacterSet);
    if (!cp && codePage) this.#missing(codePage, 'codePage', missing);
    if (!fcs && characterSet) this.#missing(characterSet, 'fontCharacterSet', missing);
    if (!fcs || !cp) return this.#substitute(spec, cp, fcs, size, label, codePage);
    if (fcs.technology === 'raster') return this.#afpFont(spec, cp, fcs, 1440 / (fcs.unitsPerInch || 240), 'raster', null);
    const em = size ?? (fcs.nominalPointSize ? fcs.nominalPointSize * 2 : DEFAULT_SIZE);
    // Anamorphic scaling (MO:DCA X'5D'): characters stretched by horizontal / vertical size.
    const stretch = size && width && width !== size ? width / size : 1;
    return this.#afpFont(spec, cp, fcs, em / fcs.unitsPerEm, 'outline', em, adjust, stretch);
  }

  /**
   * Builds a handle for a double-byte raster coded font with several sections: each character
   * code takes the character set and code page of the section its first byte names (the first
   * section for a code of no section). Glyph metrics and bitmaps come from that section's
   * character set.
   * @param {FontSpec} spec Mapping.
   * @param {{fcsName: string, cpName: string, section: number}[]} parts CFI groups with a section.
   * @param {{type: string, name: string}[]} missing Collects the missing font resources.
   * @returns {Promise<object>} Font handle.
   */
  async #sectioned(spec, parts, missing) {
    const sections = new Map();
    for (const part of parts) {
      if (!sections.has(part.section)) {
        sections.set(part.section, await this.#build({ ...spec, codedFont: null, characterSet: part.fcsName, codePage: part.cpName }, missing));
      }
    }
    const handles = [...sections.values()];
    const first = handles[0];
    const pick = (code) => sections.get(code >> 8) ?? first;
    return this.#register({
      kind: first.kind,
      fcs: first.fcs,
      cp: first.cp,
      scale: first.scale,
      // Glyph lookups by id (raster bitmaps): the first section that has the glyph, with its
      // own character set.
      metrics: {
        get(id) {
          for (const h of handles) {
            const m = h.metrics?.get(id);
            if (m) return h.fcs === first.fcs ? m : { ...m, fcs: h.fcs };
          }
          return undefined;
        },
      },
      descriptor: { ...first.descriptor, name: spec.codedFont, sections: sections.size },
      baselineIncrement: first.baselineIncrement,
      underscore: first.underscore,
      split: (bytes) => splitCodes(bytes, 2),
      encode: (ch) => {
        for (const h of handles) {
          const code = h.encode?.(ch);
          if (code !== undefined && code !== null) return code;
        }
        return null;
      },
      glyph: (code) => pick(code).glyph(code),
    });
  }

  /**
   * Registers a handle so the viewer can ask for its glyphs.
   * @param {object} handle Font handle.
   * @returns {object} The handle.
   */
  #register(handle) {
    handle.ref = `font${this.handles.size + 1}`;
    handle.descriptor.ref = handle.ref;
    this.handles.set(handle.ref, handle);
    return handle;
  }

  /**
   * Builds a handle for an AFP font with code page and character set.
   * @param {FontSpec} spec Mapping.
   * @param {object} cp Code page.
   * @param {object} fcs Font character set.
   * @param {number} scale Page units per font unit.
   * @param {'raster'|'outline'} kind Font kind.
   * @param {number|null} size Em size in page units (outline fonts).
   * @param {{hInc: number, vInc: number, hBase: number, vBase: number}|null} [adjust] Metric
   *   Adjustment of the coded font (outline fonts at the CFI size).
   * @param {number} [stretch] Horizontal stretch of the characters (anamorphic outline fonts).
   * @returns {object} Font handle.
   */
  #afpFont(spec, cp, fcs, scale, kind, size, adjust = null, stretch = 1) {
    const rotation = spec.rotation ?? 0;
    const horizontal = rotation === 0 || rotation === 180;
    // Uniform increment: every character gets this increment (its C-space absorbs the change);
    // baseline adjustment: added to the baseline offset at 0° and 90°, subtracted at 180° and
    // 270°, so the characters move against the baseline direction (FOCA X'79').
    const uniform = adjust ? (horizontal ? adjust.hInc : adjust.vInc) : 0;
    const baseAdjust = adjust ? (horizontal ? adjust.hBase : adjust.vBase) * (rotation === 0 || rotation === 90 ? 1 : -1) : 0;
    const metrics = metricsFor(fcs, rotation);
    const orient = fcs.orientations.find((o) => o.rotation === rotation) ?? fcs.orientations[0] ?? {};
    const position = fcs.positions[Math.max(0, fcs.orientations.indexOf(orient))] ?? {};
    const fallback = metrics.get(cp.defaultGcgid) ?? metrics.get('SP010000') ?? null;
    return this.#register({
      kind,
      fcs,
      cp,
      metrics,
      scale,
      descriptor: { kind, resolution: fcs.unitsPerInch || null, size, charRotation: rotation, name: fcs.name,
        typeface: fcs.typeface, technology: fcs.technology, ...(stretch !== 1 ? { stretch } : {}) },
      baselineIncrement: (orient.baselineInc || (fcs.positions[0]?.maxAscender ?? 0) * 1.2) * scale,
      ...(baseAdjust ? { baselineShift: -baseAdjust } : {}),
      underscore: { position: (position.underscorePosition ?? 2) * scale, width: Math.max(1, (position.underscoreWidth ?? 1)) * scale },
      split: (bytes) => splitCodes(bytes, cp.doubleByte ? 2 : 1),
      encode: unicodeEncoder(cp),
      glyph(code) {
        const entry = cp.map.get(code);
        const gcgid = entry?.gcgid ?? cp.defaultGcgid;
        const m = metrics.get(gcgid) ?? fallback;
        // Stretching widens the character increments of horizontal text (rotation 0° and 180°);
        // vertical text keeps its increments, they run along the character height.
        const along = horizontal ? stretch : 1;
        const advance = uniform || (m ? m.inc * scale * along : (orient.spaceInc ?? 0) * scale * along);
        const id = kind === 'outline' ? (fcs.nameMap.get(gcgid) ?? gcgid) : gcgid;
        const unicode = (entry ? entry.unicode : cp.defaultUnicode) ?? gcgidToUnicode(gcgid) ?? '';
        return { id, gcgid, unicode, advance, ...codePageFlags(cp, entry, code) };
      },
    });
  }

  /**
   * Builds a substitute font for a missing AFP font: text is decoded to Unicode (via the code
   * page's GCGIDs; without the code page via the table its name names, T406; else EBCDIC 500)
   * and drawn with a system font.
   * @param {FontSpec} spec Mapping.
   * @param {object|null} cp Code page, if available.
   * @param {object|null} fcs Character set, if available (for metrics and typeface).
   * @param {number|null} size Size in page units, if known.
   * @param {string} label Font name for the family choice.
   * @param {string} [codePageName] Name of the missing code page: its CPGID, when the name follows
   *   the IBM convention, chooses the table to decode the text with (else EBCDIC 500).
   * @returns {Promise<object>} Font handle.
   */
  async #substitute(spec, cp, fcs, size, label, codePageName = null) {
    const em = size ?? (fcs?.nominalPointSize ? fcs.nominalPointSize * 2 : DEFAULT_SIZE);
    const family = substituteFamily(`${fcs?.typeface ?? ''} ${label}`);
    const named = cp ? null : codePageIdFromCcsid(cpgidFromName(codePageName));
    const table = named ?? 'ebcdic-500';
    await loadCodePage(table);
    const width = cp ? (cp.doubleByte ? 2 : 1) : isSingleByte(table) ? 1 : 2;
    const widthFactor = family === 'monospace' ? 0.6 : 0.5;
    return this.#register({
      kind: 'substitute',
      descriptor: { kind: 'substitute', family, size: em, charRotation: spec.rotation ?? 0, name: label },
      baselineIncrement: em * 1.2,
      underscore: { position: em * 0.12, width: Math.max(1, em * 0.05) },
      split: (bytes) => splitCodes(bytes, width),
      glyph(code) {
        const entry = cp?.map.get(code);
        const gcgid = entry?.gcgid;
        const raw = width === 1 ? Uint8Array.of(code) : Uint8Array.of(code >> 8, code & 0xff);
        const unicode = entry?.unicode ?? (gcgid ? (gcgidToUnicode(gcgid) ?? '') : decode(table, raw));
        return { id: unicode, gcgid: gcgid ?? null, unicode, advance: em * widthFactor, ...(cp ? codePageFlags(cp, entry, code) : { variableSpace: unicode === ' ' }) };
      },
    });
  }

  /**
   * Builds a handle for a TrueType/OpenType font referenced by full name (Map Data Resource).
   * Text is UTF-16BE; glyph advances come from the font's metrics.
   * @param {FontSpec} spec Mapping with `dataObject`.
   * @param {{type: string, name: string}[]} missing Collects the font if it is missing.
   * @returns {Promise<object>} Font handle (substitute if the font is missing).
   */
  async #trueType(spec, missing) {
    const { name, height } = spec.dataObject;
    const text = await this.#dataObjectEncoding(spec.dataObject.encoding);
    const em = height || DEFAULT_SIZE;
    const entry = await this.catalog.lookup('truetypeFont', name, { documentFileId: this.documentFileId });
    if (!entry) {
      this.#missing(name, 'truetypeFont', missing);
      const family = substituteFamily(name);
      return this.#register({
        kind: 'substitute',
        descriptor: { kind: 'substitute', family, size: em, charRotation: spec.rotation ?? 0, name },
        baselineIncrement: em * 1.2,
        underscore: { position: em * 0.12, width: Math.max(1, em * 0.05) },
        split: text.split,
        glyph: (code) => ({ id: code, unicode: text.unicode(code), advance: em * (family === 'monospace' ? 0.6 : 0.5), variableSpace: false }),
      });
    }
    const bytes = await this.#cached(entry, () => fontBytesOf(this.getFile(entry.fileId), entry));
    const metrics = readFontMetrics(bytes, entry.fontIndex ?? 0);
    const scale = em / metrics.unitsPerEm;
    // Font linking (MO:DCA BRS, FQN X'7E'): characters the base font lacks come from the linked
    // fonts, in their order; a linked font that is not there is reported and skipped.
    const linked = [];
    for (const linkName of entry.links?.get(name.toUpperCase()) ?? entry.links?.values().next().value ?? []) {
      const e = await this.catalog.lookup('truetypeFont', linkName, { documentFileId: this.documentFileId });
      if (!e) { this.#missing(linkName, 'truetypeFont', missing); continue; }
      const m = readFontMetrics(await this.#cached(e, () => fontBytesOf(this.getFile(e.fileId), e)), e.fontIndex ?? 0);
      linked.push({ ref: e.fontIndex === undefined ? e.id : `${e.id}:${e.fontIndex}`, metrics: m, scale: em / m.unitsPerEm, name: linkName, entry: e });
    }
    /**
     * Finds the font that has a character: the base font, else the first linked font with it.
     * @param {number} cp Code point.
     * @returns {{metrics: object, scale: number, glyph: number}} Font metrics, scale and glyph.
     */
    const pick = (cp) => {
      const own = metrics.cmap.get(cp);
      if (own || !linked.length) return { metrics, scale, glyph: own ?? 0 };
      const l = linked.find((f) => f.metrics.cmap.has(cp));
      return l ? { metrics: l.metrics, scale: l.scale, glyph: l.metrics.cmap.get(cp) } : { metrics, scale, glyph: 0 };
    };
    // Vertical writing (character rotation 90° or 270°): the character increment is the advance
    // height of the vmtx table, else one em (MO:DCA "Vertical Metrics", "Simulating Vertical
    // Metrics"); the viewer centers the character on the baseline.
    const rotation = spec.rotation ?? 0;
    const vertical = rotation === 90 || rotation === 270;
    return this.#register({
      kind: 'truetype',
      entry,
      // For glyph runs (PTOCA GLC): the font and its linked fonts with their metrics.
      sources: [{ name, entry, metrics }, ...linked.map((l) => ({ name: l.name, entry: l.entry, metrics: l.metrics }))],
      em,
      descriptor: { kind: 'truetype', size: em, charRotation: rotation, name, fontIndex: entry.fontIndex ?? 0,
        ...(linked.length ? { linked: linked.map((l) => l.ref) } : {}),
        ...(rotation ? { ascender: metrics.ascender * scale, descender: metrics.descender * scale } : {}) },
      baselineIncrement: (metrics.ascender - metrics.descender) * scale * 1.2,
      underscore: { position: em * 0.1, width: Math.max(1, em * 0.05) },
      split: text.split,
      // A code page is given that neoAFP does not have: drawn as Unicode, but not to be edited.
      unknownEncoding: Boolean(text.unknown),
      // Text in UTF-16 or UTF-8: a character's code is its code point; with a code page on the
      // MDR its code there, when the font or a linked font has a glyph for it (test report on
      // 3.0.0-beta.18 F-14).
      encode: text.unicodeCodes
        ? (ch) => ch.codePointAt(0)
        : (ch) => {
          const cp = ch.codePointAt(0);
          return metrics.cmap.has(cp) || linked.some((l) => l.metrics.cmap.has(cp)) ? text.encode(ch) : null;
        },
      // The bytes a character is written as (text correction, FR-046): UTF-8 or UTF-16BE (a
      // surrogate pair beyond U+FFFF), null if neither the font nor a linked font has a glyph for
      // it. Fonts with a code page on the MDR write through `encode` and `split`.
      encodeBytes: text.unicodeCodes
        ? (ch) => unicodeBytes(ch, Boolean(text.utf8), (cp) => metrics.cmap.has(cp) || linked.some((l) => l.metrics.cmap.has(cp)))
        : null,
      glyph(code) {
        const unicode = text.unicode(code);
        const f = pick(unicode.codePointAt(0) ?? 0);
        const width = f.metrics.advance(f.glyph) * f.scale;
        if (!vertical) return { id: code, unicode, advance: width, variableSpace: false };
        const height = f.metrics.verticalAdvance ? f.metrics.verticalAdvance(f.glyph) * f.scale : em;
        return { id: code, unicode, advance: height, width, variableSpace: false };
      },
    });
  }
  /**
   * Returns the font that draws the glyph IDs of a glyph run (PTOCA GLC chain): the current
   * TrueType/OpenType font, or the linked font whose full name the GLC gives, as an outline font
   * whose glyphs are its glyph IDs.
   * @param {object} handle Current font (from resolve).
   * @param {string|null} name Full font name from the GLC, if any.
   * @returns {Promise<object|null>} Outline font handle with `descriptor` and `charOf(gid)`, or
   *   null when the current font is not a TrueType/OpenType font with outlines.
   */
  async glyphFont(handle, name) {
    if (handle?.kind !== 'truetype' || !handle.sources) return null;
    const source = (name && handle.sources.find((x) => x.name.toUpperCase() === name.toUpperCase())) || handle.sources[0];
    const key = `glyphs:${handle.ref}:${source.entry.id}`;
    if (!this.bySpec.has(key)) {
      this.bySpec.set(key, (async () => {
        const bytes = await this.#cached(source.entry, () => fontBytesOf(this.getFile(source.entry.fileId), source.entry));
        const reader = sfntOutlineReader(bytes, source.entry.fontIndex ?? 0);
        if (!reader) return null;
        // Characters of the glyphs (for search and text export): the cmap read backwards.
        let chars = null;
        const charOf = (gid) => {
          if (!chars) { chars = new Map(); for (const [cp, g] of source.metrics.cmap) if (!chars.has(g)) chars.set(g, String.fromCodePoint(cp)); }
          return chars.get(gid) ?? '';
        };
        const rotation = handle.descriptor.charRotation ?? 0;
        const scale = handle.em / source.metrics.unitsPerEm;
        return this.#register({
          kind: 'outline', reader, charOf,
          // Horizontal escapement of a glyph (page units), to center rotated glyphs on the baseline.
          widthOf: (gid) => source.metrics.advance(gid) * scale,
          descriptor: { kind: 'outline', size: handle.em, charRotation: rotation, name: source.name, glyphIds: true,
            ...(rotation ? { ascender: source.metrics.ascender * scale, descender: source.metrics.descender * scale } : {}) },
        });
      })());
    }
    return this.bySpec.get(key);
  }

  /**
   * How the text bytes for a TrueType/OpenType font become Unicode ("Using OpenType Fonts in an AFP
   * System", Chapter 8): a code page given on the MDR (its resource when available, else the
   * code page table of its CPGID), UTF-8, or by default UTF-16BE (surrogate pairs joined).
   * @param {{cpgid: number|null, codePageName: string|null, utf8: boolean}|null} enc Encoding.
   * @returns {Promise<{split: (bytes: Uint8Array) => {code: number, length: number}[],
   *   unicode: (code: number) => string, encode?: (ch: string) => number|null,
   *   unicodeCodes?: boolean, utf8?: boolean, unknown?: boolean}>} Splitter, code → text, text →
   *   code (code pages), whether codes are Unicode code points, whether they are UTF-8, and
   *   whether a code page is given that neoAFP does not have.
   */
  async #dataObjectEncoding(enc) {
    if (enc?.cpgid || enc?.codePageName) {
      const cp = !enc.cpgid && enc.codePageName ? await this.#load('codePage', enc.codePageName, readCodePage) : null;
      if (cp) {
        await learnFromCodePage(cp);
        return {
          split: (b) => splitCodes(b, cp.doubleByte ? 2 : 1),
          unicode: (code) => { const e = cp.map.get(code); return e?.unicode ?? (e ? gcgidToUnicode(e.gcgid) : cp.defaultUnicode) ?? ''; },
          encode: unicodeEncoder(cp),
        };
      }
      const id = codePageIdFromCcsid(enc.cpgid || cpgidFromName(enc.codePageName));
      if (id) {
        await loadCodePage(id);
        const width = isSingleByte(id) ? 1 : 2;
        const unicode = (code) => decode(id, width === 1 ? Uint8Array.of(code) : Uint8Array.of(code >> 8, code & 0xff));
        // Text → code: built on first use from the codes the table decodes.
        let reverse = null;
        const encode = (ch) => {
          if (!reverse) {
            reverse = new Map();
            for (let code = 0; code < (width === 1 ? 0x100 : 0x10000); code++) {
              const u = unicode(code);
              if (u && !u.includes('\ufffd') && !reverse.has(u)) reverse.set(u, code);
            }
          }
          return reverse.get(ch) ?? null;
        };
        return { split: (b) => splitCodes(b, width), unicode, encode };
      }
    }
    // A code page is given but not known here: its text is still drawn as Unicode, marked so that
    // it is not edited (FR-046; test report on 3.0.0-beta.19, 06).
    const unknown = Boolean(enc?.cpgid || enc?.codePageName);
    if (enc?.utf8) return { split: splitUtf8, unicode: (code) => String.fromCodePoint(code), unicodeCodes: true, utf8: true, unknown };
    return { split: splitUtf16, unicode: (code) => String.fromCodePoint(code), unicodeCodes: true, unknown };
  }
}

/**
 * Encodes characters into a code page (for text neoAFP sets itself, e.g. the human-readable
 * interpretation of bar codes in an AFP font): the code point whose character it is.
 * @param {{map: Map<number, {unicode?: string, gcgid?: string}>}} cp Code page.
 * @returns {(ch: string) => number|null} Character → code, null if the code page lacks it.
 */
function unicodeEncoder(cp) {
  let reverse = null;
  return (ch) => {
    if (!reverse) {
      reverse = new Map();
      for (const [code, entry] of cp.map) {
        const u = entry.unicode ?? (entry.gcgid ? gcgidToUnicode(entry.gcgid) : null);
        if (u && !reverse.has(u)) reverse.set(u, code);
      }
    }
    return reverse.get(ch) ?? null;
  };
}

/**
 * Use flags of a code point (FOCA CPC and CPI): No Presentation (X'40': the character is not
 * drawn, the position moves on), No Increment (X'20': the position does not move); a code point
 * without an entry takes the default character's flags. Flags with reserved bits set are taken
 * as unset. The variable space character is variable only when the code page enables it (CPC
 * Code Page Use Flags bit 4, X'08'); otherwise SVI does not apply to it.
 * @param {{variableSpace: number|null, useFlags?: number, defaultFlags?: number}} cp Code page.
 * @param {{flags: number}|undefined} entry Code point entry.
 * @param {number} code Code point.
 * @returns {{variableSpace: boolean, noPresentation?: boolean, noIncrement?: boolean}} Flags.
 */
export function codePageFlags(cp, entry, code) {
  const raw = entry ? entry.flags : (cp.defaultFlags ?? 0);
  const flags = raw & 0x1f ? 0 : raw;
  return {
    variableSpace: code === cp.variableSpace && ((cp.useFlags ?? 0x08) & 0x08) !== 0,
    ...(flags & 0x40 ? { noPresentation: true } : {}),
    ...(flags & 0x20 ? { noIncrement: true } : {}),
  };
}

/**
 * CPGID of an IBM code page name (Font Summary for AFP Font Collection, "IBM Code Page Naming
 * Conventions": T1 + 00, V1 or B0 + four-digit CPGID; T1H0 + CPGID for the single-byte code pages
 * of double-byte fonts).
 * @param {string|null} name Code page name, e.g. "T1V10273".
 * @returns {number|null} CPGID, or null if the name does not follow the convention.
 */
export function cpgidFromName(name) {
  const m = /^T1(?:00|V1|B0|H0)(\d{4})$/i.exec((name ?? '').trim());
  return m ? Number(m[1]) : null;
}

/**
 * The bytes a character is written as for a TrueType/OpenType font whose text is Unicode
 * ("Using OpenType Fonts in an AFP System", Chapter 8): UTF-8, or UTF-16BE with a surrogate pair
 * beyond U+FFFF (test report on 3.0.0-beta.12 F-01).
 * @param {string} ch One character (one code point).
 * @param {boolean} utf8 UTF-8, else UTF-16BE.
 * @param {(cp: number) => boolean} hasGlyph Whether the font (or a linked font) has a glyph.
 * @returns {Uint8Array|null} Bytes, or null without a glyph.
 */
export function unicodeBytes(ch, utf8, hasGlyph) {
  const cp = ch.codePointAt(0);
  if (cp === undefined || !hasGlyph(cp)) return null;
  if (utf8) return new TextEncoder().encode(String.fromCodePoint(cp));
  if (cp <= 0xffff) return Uint8Array.of(cp >> 8, cp & 0xff);
  const hi = 0xd800 + ((cp - 0x10000) >> 10);
  const lo = 0xdc00 + ((cp - 0x10000) & 0x3ff);
  return Uint8Array.of(hi >> 8, hi & 0xff, lo >> 8, lo & 0xff);
}

/**
 * Splits UTF-8 text into Unicode scalar values (invalid bytes become U+FFFD).
 * @param {Uint8Array} bytes Text bytes.
 * @returns {{code: number, length: number}[]} Code points with their byte lengths.
 */
export function splitUtf8(bytes) {
  const out = [];
  // Smallest code point of each sequence length: longer forms are invalid (overlong).
  const least = [0, 0, 0x80, 0x800, 0x10000];
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i];
    // Lead bytes X'C0'–X'F4' only; X'F5'–X'FF' would give code points beyond U+10FFFF (code
    // review on 2.0.6 finding 11).
    const n = b < 0x80 ? 1 : b > 0xf4 ? 0 : b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 0;
    let code = n === 1 ? b : b & (0xff >> (n + 1));
    let ok = n > 0 && i + n <= bytes.length;
    for (let k = 1; ok && k < n; k++) {
      ok = (bytes[i + k] & 0xc0) === 0x80;
      code = (code << 6) | (bytes[i + k] & 0x3f);
    }
    if (ok && n > 1) ok = code >= least[n] && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
    if (!ok) { out.push({ code: 0xfffd, length: 1 }); i++; continue; }
    out.push({ code, length: n });
    i += n;
  }
  return out;
}

/**
 * Splits UTF-16BE text into code points, joining surrogate pairs.
 * @param {Uint8Array} bytes Text bytes.
 * @returns {{code: number, length: number}[]} Code points with their byte lengths.
 */
export function splitUtf16(bytes) {
  const out = [];
  for (let i = 0; i + 1 < bytes.length;) {
    const hi = (bytes[i] << 8) | bytes[i + 1];
    const lo = i + 3 < bytes.length ? (bytes[i + 2] << 8) | bytes[i + 3] : 0;
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) {
      out.push({ code: 0x10000 + ((hi - 0xd800) << 10) + (lo - 0xdc00), length: 4 });
      i += 4;
    } else {
      out.push({ code: hi, length: 2 });
      i += 2;
    }
  }
  return out;
}

/**
 * Returns the X0 variant of a coded font name with prefix X1–X9 (e.g. "X1NEOAF1" → "X0NEOAF1",
 * "X4NEOAF" → "X0NEOAF"), used when the requested coded font is missing. Maintainer decision
 * 2026-11-06: documents may refer to X1…/X4… coded fonts while only the X0… variants are
 * available.
 * @param {string} name Coded font name.
 * @returns {string|null} Alternative name, or null if the rule does not apply.
 */
export function redirectedCodedFont(name) {
  return /^X[1-9]/i.test(name) ? `X0${name.slice(2)}` : null;
}

/**
 * Splits text bytes into code points of one or two bytes.
 * @param {Uint8Array} bytes Text bytes.
 * @param {1|2} width Bytes per code point.
 * @returns {{code: number, length: number}[]} Code points.
 */
export function splitCodes(bytes, width) {
  const out = [];
  if (width === 1) {
    for (const b of bytes) out.push({ code: b, length: 1 });
  } else {
    for (let i = 0; i + 1 < bytes.length; i += 2) out.push({ code: (bytes[i] << 8) | bytes[i + 1], length: 2 });
  }
  return out;
}

/**
 * Returns the bytes of a TrueType/OpenType font: the whole file for font files, or the
 * concatenated Object Container Data of an embedded font.
 * @param {object} file File record.
 * @param {{beginRow: number}} entry Catalog entry (beginRow −1 for font files).
 * @returns {Promise<Uint8Array>} Font bytes.
 */
export async function fontBytesOf(file, entry) {
  if (entry.beginRow < 0) return file.byteSource.read(0, file.size);
  const parts = await collectFields(file, entry.beginRow, new Set([0xd3ee92]));
  return concat(parts.map((p) => p.data));
}

/**
 * Returns raster glyph bitmaps and placement values for the viewer.
 * @param {object} handle Raster font handle.
 * @param {string[]} gcgids Glyphs.
 * @returns {{id: string, width: number, height: number, rowBytes: number, bits: Uint8Array,
 *   a: number, baseOffset: number, advance: number}[]} Bitmaps and character increments (font units;
 *   scale by 1440 / resolution).
 */
export function rasterGlyphs(handle, gcgids) {
  const out = [];
  for (const id of gcgids) {
    const m = handle.metrics.get(id);
    // A glyph of another section of a double-byte font brings its character set.
    const bm = m ? glyphBitmap(m.fcs ?? handle.fcs, m.pattern) : null;
    if (bm) out.push({ id, ...bm, bits: bm.bits.slice(), a: m.a, baseOffset: m.baseOffset, advance: m.inc });
  }
  return out;
}
