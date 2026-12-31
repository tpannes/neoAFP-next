/**
 * Copies a page of an embedded PDF, so that it can be shown as it is in the exported file (FR-012; section
 * numbers are those of ISO 32000-1; after afpkit, specs/008-pdf-page-embedding there).
 *
 * Only what is known gets into the copy: the entries in the tables here, and operators that are written
 * anew. So no scripts, links, attachments or metadata of the original come along. Whatever cannot be
 * copied completely is refused with the reason; the page is drawn as an image then.
 */

import { PdfRef, PdfStream } from '../../pdf/syntax.js';
import { IMAGE_FILTERS, tooLarge, undo, verified } from '../../pdf/filters.js';
import { bytesOf, copyContent, noNames } from './page-content.js';

/** Most values of a page. */
const MAX_VALUES = 500_000;
/** Deepest nesting of values and contents. */
const MAX_DEPTH = 64;
/** Most bytes of a page that are unpacked. */
const MAX_BYTES = 128 * 1024 * 1024;
/** Most bytes of an unpacked image, which is only looked at. */
const MAX_IMAGE = 1024 * 1024 * 1024;
/** Fonts that every program for PDF has (9.6.2.2). */
const STANDARD_FONTS = new Set(['/Symbol', '/ZapfDingbats', ...['Courier', 'Helvetica'].flatMap((name) => ['', '-Bold', '-Oblique', '-BoldOblique'].map((style) => `/${name}${style}`)),
  ...['Roman', 'Bold', 'Italic', 'BoldItalic'].map((style) => `/Times-${style}`)]);
/** Flags of annotations that are not shown: Hidden and NoView (12.5.3). */
const NOT_SHOWN = 0x22;

/** A dictionary, or a stream with its data, that becomes an object of the exported file. */
export class Part {
  /**
   * Keeps the content.
   * @param {Map<string, any>} dict Dictionary; other parts are in it as values.
   * @param {Uint8Array|null} [data] Data of a stream.
   * @param {import('./page-content.js').Scene|null} [scene] For the check, if the data are operators.
   */
  constructor(dict, data = null, scene = null) {
    this.dict = dict;
    this.data = data;
    this.scene = scene;
    /** @type {number|null} Object number once it is written. */
    this.number = null;
  }
}

/**
 * A copied page.
 * @typedef {object} PageCopy
 * @property {Uint8Array} content Operators.
 * @property {import('./page-content.js').Scene} scene What the check for PDF/A needs to know of them.
 * @property {Map<string, any>} resources What they name.
 * @property {Map<string, any>|null} group Transparency group of the page.
 * @property {boolean} mixes Something may be transparent or change how colors mix.
 * @property {number[]} area Left, bottom, right and top of what is shown, in points.
 * @property {number} rotation Clockwise turn: 0, 90, 180 or 270.
 */

/**
 * Reads a table of entries.
 * @param {string} text Entries with blanks between them, "name:kind", or only the name for plain values.
 * @returns {Map<string, string>} Name → kind.
 */
const table = (text) => new Map(text.split(' ').map((entry) => /** @type {[string, string]} */ ([...entry.split(':'), 'plain'].slice(0, 2))));

/** The entries that are copied of each kind of dictionary. */
const ENTRIES = {
  // CharSet and CIDSet are optional and often wrong.
  font: table('Type Subtype BaseFont FirstChar LastChar Widths FontDescriptor:descriptor Encoding:encoding ToUnicode:map DescendantFonts:font '
    + 'CIDSystemInfo:collection DW W DW2 W2 CIDToGIDMap:map FontBBox FontMatrix'),
  descriptor: table('Type FontName FontFamily FontStretch FontWeight Flags FontBBox ItalicAngle Ascent Descent Leading CapHeight XHeight StemV StemH '
    + 'AvgWidth MaxWidth MissingWidth FontFile:fontFile FontFile2:fontFile FontFile3:fontFile'),
  fontFile: table('Subtype Length1 Length2 Length3'),
  encoding: table('Type BaseEncoding Differences'),
  map: table('Type CMapName CIDSystemInfo:collection WMode UseCMap:map'),
  collection: table('Registry Ordering Supplement'),
  spaceValues: table('WhitePoint BlackPoint Gamma Matrix Range'),
  profile: table('N Alternate:space Range'),
  attributes: table('Subtype Colorants:colorants Process:process'),
  process: table('ColorSpace:space Components'),
  function: table('FunctionType Domain Range Size BitsPerSample Order Encode Decode C0 C1 N Functions:function Bounds'),
  // Halftones and the functions for black and undercolor depend on the printer.
  state: table('Type LW LC LJ ML D RI OP op OPM FL SM SA BM SMask:softMask CA ca AIS TK'),
  softMask: table('Type S G:drawing BC TR:function'),
  shading: table('ShadingType ColorSpace:space Background BBox AntiAlias Function:function Domain Matrix Coords Extend BitsPerCoordinate '
    + 'BitsPerComponent BitsPerFlag Decode VerticesPerRow'),
  group: table('S CS:space I K'),
  parameters: table('Predictor Colors BitsPerComponent Columns K EndOfLine EncodedByteAlign Rows EndOfBlock BlackIs1 DamagedRowsBeforeError '
    + 'ColorTransform JBIG2Globals:globals'),
  // Pattern with a shading
  pattern: table('Type PatternType Matrix Shading:shading ExtGState:state'),
};
/** Entries of images (8.9.5), forms (8.10.2) and patterns that repeat a drawing (8.7.3). */
const IMAGE = table('Type Subtype Width Height ColorSpace:space BitsPerComponent Intent ImageMask Mask:drawing Decode Interpolate SMask:drawing SMaskInData Matte');
const FORM = table('Type Subtype BBox Matrix Group:group');
const TILING = table('Type PatternType PaintType TilingType BBox XStep YStep Matrix');

/** Kinds of the items of a color space that is a list (8.6), and how many it has at least. */
const SPACES = new Map(Object.entries({
  '/DeviceGray': ['plain', 1], '/DeviceRGB': ['plain', 1], '/DeviceCMYK': ['plain', 1], '/Pattern': ['plain space', 1], '/ICCBased': ['plain profile', 2],
  '/CalGray': ['plain spaceValues', 2], '/CalRGB': ['plain spaceValues', 2], '/Lab': ['plain spaceValues', 2], '/Indexed': ['plain space plain lookup', 4],
  '/Separation': ['plain plain space function', 4], '/DeviceN': ['plain plain space function attributes', 4],
}));

/** Kinds of resources (7.8.3) → kind of their values. */
const RESOURCES = { Font: 'font', XObject: 'drawing', ExtGState: 'state', ColorSpace: 'space', Pattern: 'pattern', Shading: 'shading' };

/**
 * Copies pages of one document. Fonts, images and other parts that several pages have are copied once.
 */
export class PageCopier {
  /**
   * Begins without parts.
   * @param {import('../../pdf/reader.js').PdfDocument} doc Document.
   * @param {boolean} archive The copy is for PDF/A: what is checked there is unpacked.
   */
  constructor(doc, archive) {
    this.doc = doc;
    this.archive = archive;
    /** @type {Map<string, any>} "number kind" → copied value; null while it is being copied. */
    this.known = new Map();
    /** Something copied so far mixes colors. */
    this.mixes = false;
  }

  /**
   * Copies a page.
   * @param {number} number Page, from 1 on; others mean the nearest one, as on the screen (pdf.js).
   * @returns {Promise<PageCopy>} Copy.
   * @throws {RangeError} With the reason why the page is not suitable.
   */
  async page(number) {
    const { doc } = this;
    this.values = 0;
    this.bytes = 0;
    const { dict, inherited } = doc.pages[Math.min(Math.max(1, number), doc.pages.length) - 1];
    this.#checkAnnotations(dict);
    const area = this.#area(inherited);
    const rotate = doc.get(inherited.get('Rotate')) ?? 0;
    const resources = doc.get(inherited.get('Resources')) ?? new Map();
    const { content, scene, named } = await this.#scene(await this.#contents(doc.get(dict.get('Contents'))), resources, 0);
    const group = doc.get(dict.get('Group'));
    return { content, scene, resources: named, area, group: group instanceof Map ? await this.#dictionary(group, 'group', 0) : null, mixes: this.mixes,
      rotation: rotate % 90 ? 0 : ((rotate % 360) + 360) % 360 };
  }

  /**
   * The area of a page that is shown, as pdf.js takes it: the crop box as far as it is in the media box.
   * @param {Map<string, any>} inherited Entries of the page.
   * @returns {number[]} Left, bottom, right, top.
   */
  #area(inherited) {
    const boxes = ['MediaBox', 'CropBox'].filter((key) => inherited.has(key)).map((key) => {
      const box = this.#plain(inherited.get(key), 0);
      if (!Array.isArray(box) || box.length !== 4 || !box.every((v) => typeof v === 'number')) throw new RangeError('it has a damaged size');
      return [Math.min(box[0], box[2]), Math.min(box[1], box[3]), Math.max(box[0], box[2]), Math.max(box[1], box[3])];
    });
    if (!inherited.has('MediaBox')) throw new RangeError('it has no size');
    const area = [0, 1, 2, 3].map((i) => Math[i < 2 ? 'max' : 'min'](...boxes.map((b) => b[i])));
    if (!(area[2] - area[0] >= 1 && area[3] - area[1] >= 1)) throw new RangeError('it is smaller than a point');
    return area;
  }

  /**
   * Fails for annotations and form fields that may be drawn (12.5). Links have no look of their own here.
   * @param {Map<string, any>} page Page.
   * @returns {void}
   */
  #checkAnnotations(page) {
    const list = this.doc.get(page.get('Annots')) ?? [];
    if (!Array.isArray(list)) throw new RangeError('it has damaged annotations');
    for (const annotation of list.map((a) => this.doc.get(a))) {
      if (!(annotation instanceof Map)) continue;
      const flags = this.doc.get(annotation.get('F')) ?? 0;
      const subtype = this.doc.get(annotation.get('Subtype'));
      if (flags & NOT_SHOWN || ((subtype === '/Link' || subtype === '/Popup') && !annotation.has('AP'))) continue;
      throw new RangeError('it has a visible annotation or form field');
    }
  }

  /**
   * Counts unpacked bytes.
   * @param {number} count Bytes.
   * @returns {void}
   */
  #count(count) {
    this.bytes += count;
    if (this.bytes > MAX_BYTES) throw tooLarge();
  }

  /**
   * Unpacks operators, maps and the like.
   * @param {any} stream Stream.
   * @returns {Promise<Uint8Array>} Data.
   */
  async #unpacked(stream) {
    if (!(stream instanceof PdfStream)) throw new RangeError('it has content that cannot be read');
    const data = await this.doc.unpacked(stream, MAX_BYTES - this.bytes);
    this.#count(data.length);
    return data;
  }

  /**
   * The operators of a page, which may be divided into several streams (7.8.2).
   * @param {any} contents Entry of the page.
   * @returns {Promise<Uint8Array>} Operators.
   */
  async #contents(contents) {
    const parts = [];
    for (const stream of [contents ?? []].flat()) parts.push(await this.#unpacked(this.doc.get(stream)), Uint8Array.of(10));
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  }

  /**
   * Counts a value.
   * @param {number} depth Nesting.
   * @returns {void}
   */
  #step(depth) {
    if (depth > MAX_DEPTH || ++this.values > MAX_VALUES) throw new RangeError('it is nested too deeply or has too many objects');
  }

  /**
   * Copies numbers, names, strings and lists of them; references are replaced by what they mean.
   * @param {any} raw Value.
   * @param {number} depth Nesting.
   * @returns {any} Copy.
   */
  #plain(raw, depth) {
    this.#step(depth);
    const value = this.doc.get(raw);
    if (Array.isArray(value)) return value.map((item) => this.#plain(item, depth + 1));
    if (value instanceof Map || value instanceof PdfStream) throw new RangeError('it has a dictionary in a wrong place');
    return value;
  }

  /**
   * Copies a value. Streams, and dictionaries with a number, become parts.
   * @param {any} raw Value.
   * @param {string} kind What it is.
   * @param {number} depth Nesting.
   * @returns {Promise<any>} Copy.
   */
  async #value(raw, kind, depth) {
    if (kind === 'plain') return this.#plain(raw, depth);
    this.#step(depth);
    if (!(raw instanceof PdfRef)) return this.#object(this.doc.get(raw), kind, depth);
    const key = `${raw.number} ${kind}`;
    const known = this.known.get(key);
    if (known) return known;
    if (known === null) throw new RangeError('its objects refer to each other in a circle');
    this.known.set(key, null);
    try {
      const value = await this.#object(this.doc.get(raw), kind, depth);
      const part = value instanceof Map ? new Part(value) : value;
      if (part instanceof Part) this.known.set(key, part);
      return part;
    } finally {
      // Also after an error: the next page begins anew.
      if (this.known.get(key) === null) this.known.delete(key);
    }
  }

  /**
   * Copies an object.
   * @param {any} object Object, no reference.
   * @param {string} kind What it is.
   * @param {number} depth Nesting.
   * @returns {Promise<any>} Copy.
   */
  async #object(object, kind, depth) {
    if (object instanceof PdfStream) return this.#stream(object, kind, depth);
    if (object instanceof Map) return this.#dictionary(object, kind, depth);
    if (!Array.isArray(object)) return object;
    const kinds = kind === 'space' ? this.#spaceKinds(object) : object.map(() => kind);
    const out = [];
    for (const [i, item] of object.slice(0, kinds.length).entries()) out.push(await this.#value(item, kinds[i], depth + 1));
    return out;
  }

  /**
   * Kinds of the items of a color space.
   * @param {any[]} space Color space.
   * @returns {string[]} Kinds.
   */
  #spaceKinds(space) {
    const [kinds, least] = SPACES.get(this.doc.get(space[0])) ?? [];
    if (!kinds) throw new RangeError('it has an unknown color space');
    if (space.length < least) throw new RangeError('it has a damaged color space');
    return kinds.split(' ');
  }

  /**
   * Copies the entries of a table.
   * @param {Map<string, any>} dict Dictionary.
   * @param {Map<string, string>} entries Table.
   * @param {number} depth Nesting.
   * @returns {Promise<Map<string, any>>} Copy.
   */
  async #entries(dict, entries, depth) {
    const out = new Map();
    for (const [key, kind] of entries) {
      // Archives must not ask for smoothing, which is only a wish anyway. The replacement of a color profile
      // is for programs that cannot read it, and all for archives can.
      if (!dict.has(key) || (this.archive && (key === 'Interpolate' || key === 'Alternate'))) continue;
      const value = await this.#value(dict.get(key), kind, depth + 1);
      if (value !== null) out.set(key, value);
    }
    return out;
  }

  /**
   * Copies a dictionary.
   * @param {Map<string, any>} dict Dictionary.
   * @param {string} kind What it is.
   * @param {number} depth Nesting.
   * @returns {Promise<Map<string, any>>} Copy.
   */
  async #dictionary(dict, kind, depth) {
    if (kind === 'colorants') return this.#entries(dict, new Map([...dict.keys()].map((key) => [key, 'space'])), depth);
    const entries = ENTRIES[kind];
    if (!entries) throw new RangeError('it has a dictionary in a wrong place');
    if (kind === 'state') this.#checkState(dict);
    const out = await this.#entries(dict, entries, depth);
    if (kind === 'font' && out.get('Subtype') === '/Type3') await this.#drawnFont(dict, out, depth);
    // Archives must name it even if it is the usual one (table 117).
    if (kind === 'font' && out.get('Subtype') === '/CIDFontType2' && !out.has('CIDToGIDMap')) out.set('CIDToGIDMap', '/Identity');
    return out;
  }

  /**
   * Fails for settings that are not copied but change the look, and notes transparency (8.4.5).
   * @param {Map<string, any>} state Graphics state.
   * @returns {void}
   */
  #checkState(state) {
    const get = (key) => this.doc.get(state.get(key)) ?? null;
    if (['TR', 'TR2'].some((key) => ![null, '/Identity', '/Default'].includes(get(key)))) throw new RangeError('it has a transfer function');
    if (state.has('Font')) throw new RangeError('it sets a font in a graphics state');
    const partial = ['CA', 'ca'].some((key) => (get(key) ?? 1) < 1);
    if (partial || get('SMask') instanceof Map || ![null, '/Normal', '/Compatible'].includes(get('BM'))) this.mixes = true;
  }

  /**
   * Copies a stream.
   * @param {PdfStream} stream Stream.
   * @param {string} kind What it is.
   * @param {number} depth Nesting.
   * @returns {Promise<Part>} Copy.
   */
  async #stream(stream, kind, depth) {
    const { dict } = stream;
    let entries = ENTRIES[kind === 'encoding' ? 'map' : kind];
    if (kind === 'pattern') return this.#form(stream, TILING, depth);
    if (kind === 'drawing') {
      if (dict.has('OC')) throw new RangeError('it has layers');
      const subtype = this.doc.get(dict.get('Subtype'));
      if (subtype === '/Form') {
        if (['Subtype2', 'PS', 'Ref'].some((key) => dict.has(key))) throw new RangeError('it has PostScript or a page of another file');
        return this.#form(stream, FORM, depth);
      }
      if (subtype !== '/Image') throw new RangeError('it has PostScript or an unknown object');
      if (dict.has('SMask') || this.doc.get(dict.get('SMaskInData'))) this.mixes = true;
      entries = IMAGE;
    } else if (kind === 'lookup' || kind === 'globals') entries = new Map();
    else if (!['encoding', 'fontFile', 'map', 'profile', 'function', 'shading'].includes(kind)) throw new RangeError('it has a stream in a wrong place');
    const out = await this.#entries(dict, entries, depth);
    return new Part(out, await this.#data(stream, kind, out, depth));
  }

  /**
   * The data of a stream. It stays packed where every program knows the filters; else it is unpacked.
   * @param {PdfStream} stream Stream.
   * @param {string} kind What it is.
   * @param {Map<string, any>} out Gets the entries for the filters that stay.
   * @param {number} depth Nesting.
   * @returns {Promise<Uint8Array>} Data.
   */
  async #data(stream, kind, out, depth) {
    const { names, parameters } = this.doc.filters(stream);
    const drawing = kind === 'drawing';
    if (!drawing && names.some((n) => IMAGE_FILTERS.has(n))) throw new RangeError('it has other data that is packed like an image');
    // Fonts, profiles and maps are checked for archives, so they are unpacked.
    const checked = this.archive && !drawing && kind !== 'shading';
    const stays = (from) => {
      const rest = names.slice(from);
      return rest.length > 0 && rest.every((n) => IMAGE_FILTERS.has(n) || n === '/FlateDecode' || n === '/RunLengthDecode')
        && (!checked || rest.some((n) => IMAGE_FILTERS.has(n)));
    };
    let { data } = stream;
    let from = 0;
    for (; from < names.length && !stays(from); from++) data = await undo(names[from], this.doc.plain(parameters[from]), data, MAX_BYTES - this.bytes);
    if (from === names.length) {
      this.#count(data.length);
      return data;
    }
    data = await verified(names[from], data, drawing ? MAX_IMAGE : MAX_BYTES);
    const kept = [];
    for (const p of parameters.slice(from)) kept.push(p && await this.#dictionary(p, 'parameters', depth));
    const single = kept.length === 1;
    out.set('Filter', single ? names[from] : names.slice(from));
    if (kept.some((p) => p?.size)) out.set('DecodeParms', single ? kept[0] : kept);
    return data;
  }

  /**
   * Copies a form or a pattern with its content.
   * @param {PdfStream} stream Stream.
   * @param {Map<string, string>} entries Table of its entries.
   * @param {number} depth Nesting.
   * @returns {Promise<Part>} Copy.
   */
  async #form(stream, entries, depth) {
    const out = await this.#entries(stream.dict, entries, depth);
    if (!out.has('BBox')) throw new RangeError('it has a form or pattern without a size');
    const { content, scene, named } = await this.#scene(await this.#unpacked(stream), this.doc.get(stream.dict.get('Resources')) ?? new Map(), depth + 1);
    out.set('Resources', named);
    return new Part(out, content, scene);
  }

  /**
   * Copies the drawings of the characters of a Type 3 font with what they name (9.6.5).
   * @param {Map<string, any>} font Font.
   * @param {Map<string, any>} out Its copy.
   * @param {number} depth Nesting.
   * @returns {Promise<void>} Resolves when copied.
   */
  async #drawnFont(font, out, depth) {
    const resources = this.doc.get(font.get('Resources')) ?? new Map();
    const all = noNames();
    const drawings = new Map();
    for (const [name, raw] of this.doc.get(font.get('CharProcs')) ?? []) {
      this.#step(depth);
      const { content, used, scene } = await copyContent(await this.#unpacked(this.doc.get(raw)), this.#properties(resources), this.archive);
      for (const kind of Object.keys(all)) for (const n of used[kind]) all[kind].add(n);
      drawings.set(name, new Part(new Map(), bytesOf(content), scene));
    }
    out.set('CharProcs', drawings);
    out.set('Resources', await this.#resources(all, resources, depth + 1));
  }

  /**
   * Gives access to the properties that marked content can name (14.6.2).
   * @param {Map<string, any>} resources Resources.
   * @returns {(name: string) => Map<string, any>|null} Properties by name.
   */
  #properties(resources) {
    const all = this.doc.get(resources.get('Properties'));
    return (name) => {
      const found = this.doc.get(all?.get?.(name.slice(1)));
      return found instanceof Map ? this.doc.plain(found) : null;
    };
  }

  /**
   * Copies operators and what they name.
   * @param {Uint8Array} data Operators.
   * @param {Map<string, any>} resources Resources.
   * @param {number} depth Nesting.
   * @returns {Promise<{content: Uint8Array, scene: import('./page-content.js').Scene, named: Map<string, any>}>} Copies.
   */
  async #scene(data, resources, depth) {
    if (!(resources instanceof Map)) throw new RangeError('it has damaged resources');
    const { content, used, scene } = await copyContent(data, this.#properties(resources), this.archive);
    return { content: bytesOf(content), scene, named: await this.#resources(used, resources, depth) };
  }

  /**
   * Copies what operators name (7.8.3).
   * @param {import('./page-content.js').UsedNames} used Names.
   * @param {Map<string, any>} from Resources.
   * @param {number} depth Nesting.
   * @returns {Promise<Map<string, any>>} Resources of the copy.
   */
  async #resources(used, from, depth) {
    const out = new Map();
    for (const [category, kind] of Object.entries(RESOURCES)) {
      const all = this.doc.get(from.get(category)) ?? new Map();
      if (!(all instanceof Map)) throw new RangeError('it has damaged resources');
      const names = new Set(used[category]);
      // They take the place of the device colors without being named (8.6.5.6).
      if (kind === 'space') for (const name of ['DefaultGray', 'DefaultRGB', 'DefaultCMYK']) if (all.has(name)) names.add(`/${name}`);
      const list = new Map();
      for (const name of names) {
        const key = name.slice(1);
        if (kind === 'font' && used.shown.has(name)) this.#checkFont(this.doc.get(all.get(key)));
        const value = all.has(key) ? await this.#value(all.get(key), kind, depth + 1) : null;
        if (value === null) throw new RangeError(`its ${category} ${key} is missing`);
        list.set(key, value);
      }
      if (list.size) out.set(category, list);
    }
    return out;
  }

  /**
   * Fails for fonts without their data. Type 3 fonts have it by nature, and only archives need that of the
   * standard fonts.
   * @param {any} font Font.
   * @returns {void}
   */
  #checkFont(font) {
    const { doc } = this;
    if (!(font instanceof Map)) throw new RangeError('it has a damaged font');
    const subtype = doc.get(font.get('Subtype'));
    if (subtype === '/Type3' || (subtype === '/Type1' && !this.archive && STANDARD_FONTS.has(doc.get(font.get('BaseFont'))))) return;
    const descendant = doc.get(doc.get(font.get('DescendantFonts'))?.[0]);
    const descriptor = doc.get((descendant instanceof Map ? descendant : font).get('FontDescriptor'));
    if (['FontFile', 'FontFile2', 'FontFile3'].some((key) => doc.get(descriptor?.get?.(key)) instanceof PdfStream)) return;
    throw new RangeError(`font ${String(doc.get(font.get('BaseFont')) ?? '').slice(1)} is not embedded`);
  }
}
