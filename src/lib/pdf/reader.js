/**
 * Reads PDF files (ISO 32000-1, 7.5): cross-reference tables and streams, object streams, and the pages
 * with what they inherit. Files that are damaged or encrypted are refused (see syntax.js).
 */

import { END, PdfReader, PdfRef, PdfStream, PdfWord, TWICE, latin1 } from './syntax.js';
import { undo } from './filters.js';

/** Most bytes of an unpacked cross-reference or object stream. */
const MAX_BYTES = 64 * 1024 * 1024;
/** Most objects of a file, and most pages. */
const MAX_OBJECTS = 2_000_000;
/** Deepest nesting of the page tree, and most references that lead to each other. */
const MAX_DEPTH = 64;
/** Entries that pages take from the nodes above them (7.7.3.4). */
const INHERITED = ['Resources', 'MediaBox', 'CropBox', 'Rotate'];
/** Boxes of a page (14.11.2) by the numbers that AFP files choose them with (MO:DCA, triplet X'9C'). */
const BOXES = { 1: 'MediaBox', 2: 'CropBox', 3: 'BleedBox', 4: 'TrimBox', 5: 'ArtBox' };

/**
 * Makes the error for files with a damaged structure.
 * @param {string} what Damaged part.
 * @returns {RangeError} Error.
 */
const damaged = (what) => new RangeError(`the document has a damaged ${what}`);

/**
 * Tells whether a value is a whole number from 0 on.
 * @param {any} value Value.
 * @returns {boolean} True for such numbers.
 */
const isCount = (value) => Number.isInteger(value) && value >= 0;

/**
 * An open PDF file.
 */
export class PdfDocument {
  /**
   * Keeps the bytes; `open` reads the structure.
   * @param {Uint8Array} bytes File from "%PDF-" on.
   */
  constructor(bytes) {
    this.bytes = bytes;
    /** @type {Map<number, {at: number, generation: number, within?: number}|null>} Places of the objects;
     *   `within`: number of the object stream that has it, then `at` is its index; null: free. */
    this.places = new Map();
    /** @type {Map<number, any[]>} Objects of the object streams by their index. */
    this.packed = new Map();
    this.trailer = new Map();
    /** @type {{dict: Map<string, any>, inherited: Map<string, any>}[]} */
    this.pages = [];
  }

  /**
   * Opens a file.
   * @param {Uint8Array} data File.
   * @returns {Promise<PdfDocument>} Document.
   * @throws {RangeError} With the reason why it cannot be read.
   */
  static async open(data) {
    const start = latin1(data.subarray(0, 1024)).indexOf('%PDF-');
    if (start < 0) throw damaged('header');
    const doc = new PdfDocument(data.subarray(start));
    await doc.#readPlaces();
    if (doc.trailer.has('Encrypt')) throw new RangeError('the document is encrypted');
    // Objects of object streams are read now, so that all others can be got at once.
    const streams = new Set([...doc.places.values()].filter((p) => p?.within !== undefined).map((p) => p.within));
    for (const number of streams) await doc.#readObjectStream(number);
    doc.catalog = doc.get(doc.trailer.get('Root'));
    if (!(doc.catalog instanceof Map)) throw damaged('catalog');
    doc.#readPages();
    return doc;
  }

  /**
   * Gives the object that a value means.
   * @param {any} value Value; references are followed.
   * @returns {any} Object; undefined for a missing value.
   */
  get(value) {
    for (let i = 0; value instanceof PdfRef; i++) {
      if (i > MAX_DEPTH) throw damaged('reference');
      value = this.#object(value);
    }
    if (value === TWICE) throw new RangeError('it has a damaged dictionary');
    return value;
  }

  /**
   * Reads an object of the file.
   * @param {PdfRef} ref Reference.
   * @returns {any} Object; null if there is none (7.3.10).
   */
  #object({ number, generation }) {
    const place = this.places.get(number);
    if (!place || place.generation !== generation) return null;
    if (place.within === undefined) return this.#at(place.at, number, generation);
    return this.packed.get(place.within)?.[place.at] ?? null;
  }

  /**
   * Reads the object at a place of the file (7.3.10).
   * @param {number} at Offset.
   * @param {number|null} [number] Number it must have; null: any.
   * @param {number} [generation] Generation it must have.
   * @returns {any} Object.
   */
  #at(at, number = null, generation = 0) {
    const reader = new PdfReader(this.bytes, at);
    const [n, g, word] = [reader.value(), reader.value(), reader.value()];
    if (!(word instanceof PdfWord) || word.word !== 'obj' || (number !== null && (n !== number || g !== generation))) throw damaged('cross-reference table');
    const value = reader.value();
    if (value === END || value instanceof PdfWord) throw damaged('object');
    if (!(value instanceof Map)) return value;
    reader.skip();
    const d = this.bytes;
    if (latin1(d.subarray(reader.pos, reader.pos + 6)) !== 'stream') return value;
    let from = reader.pos + 6;
    if (d[from] === 13) from++;
    if (d[from] === 10) from++;
    const length = this.get(value.get('Length'));
    if (!isCount(length) || from + length > d.length) throw damaged('stream');
    const behind = new PdfReader(d, from + length);
    behind.skip();
    if (latin1(d.subarray(behind.pos, behind.pos + 9)) !== 'endstream') throw damaged('stream');
    return new PdfStream(value, d.subarray(from, from + length));
  }

  /** Reads all cross-reference sections, the last one first (7.5.4, 7.5.8). */
  async #readPlaces() {
    const d = this.bytes;
    const from = Math.max(0, d.length - 2048);
    const end = latin1(d.subarray(from));
    const word = end.lastIndexOf('startxref');
    const next = word < 0 ? null : new PdfReader(d, from + word + 9).value();
    if (!isCount(next)) throw damaged('end');
    const known = new Set();
    for (const waiting = [next]; waiting.length;) {
      const at = waiting.shift();
      if (!isCount(at) || at >= d.length) throw damaged('cross-reference table');
      if (known.has(at)) continue;
      known.add(at);
      const reader = new PdfReader(d, at);
      const first = reader.value();
      const trailer = first instanceof PdfWord && first.word === 'xref' ? this.#readTable(reader) : await this.#readStreamTable(at);
      for (const [key, value] of trailer) if (!this.trailer.has(key)) this.trailer.set(key, value);
      // Hybrid files name objects of object streams beside the table (7.5.8.4).
      if (trailer.has('XRefStm')) waiting.push(trailer.get('XRefStm'));
      if (trailer.has('Prev')) waiting.push(trailer.get('Prev'));
    }
  }

  /**
   * Notes where an object is, unless a later section did.
   * @param {number} number Object number.
   * @param {object|null} place Place.
   * @returns {void}
   */
  #note(number, place) {
    if (number > MAX_OBJECTS) throw damaged('cross-reference table');
    if (!this.places.has(number)) this.places.set(number, place);
  }

  /**
   * Reads a cross-reference table with its trailer.
   * @param {PdfReader} reader Reader behind "xref".
   * @returns {Map<string, any>} Trailer.
   */
  #readTable(reader) {
    for (;;) {
      const first = reader.value();
      if (first instanceof PdfWord && first.word === 'trailer') break;
      const count = reader.value();
      if (!isCount(first) || !isCount(count)) throw damaged('cross-reference table');
      for (let i = 0; i < count; i++) {
        const [at, generation, kind] = [reader.value(), reader.value(), reader.value()];
        if (!isCount(at) || !isCount(generation) || !(kind instanceof PdfWord) || !'nf'.includes(kind.word)) throw damaged('cross-reference table');
        this.#note(first + i, kind.word === 'n' ? { at, generation } : null);
      }
    }
    const trailer = reader.value();
    if (!(trailer instanceof Map)) throw damaged('trailer');
    return trailer;
  }

  /**
   * Reads a cross-reference stream (7.5.8).
   * @param {number} at Its offset.
   * @returns {Promise<Map<string, any>>} Its dictionary, which is the trailer.
   */
  async #readStreamTable(at) {
    const stream = this.#at(at);
    const dict = stream instanceof PdfStream ? stream.dict : new Map();
    const widths = dict.get('W');
    if (dict.get('Type') !== '/XRef' || !Array.isArray(widths) || widths.length !== 3 || !widths.every((w) => isCount(w) && w <= 8)) throw damaged('cross-reference table');
    const data = await this.unpacked(stream, MAX_BYTES);
    const ranges = dict.get('Index') ?? [0, dict.get('Size')];
    if (!Array.isArray(ranges) || ranges.length % 2 || !ranges.every(isCount)) throw damaged('cross-reference table');
    let pos = 0;
    const field = (width, otherwise) => {
      let value = width ? 0 : otherwise;
      for (let i = 0; i < width; i++) value = value * 256 + data[pos++];
      return value;
    };
    for (let i = 0; i < ranges.length; i += 2) {
      for (let k = 0; k < ranges[i + 1]; k++) {
        if (pos + widths[0] + widths[1] + widths[2] > data.length) throw damaged('cross-reference table');
        const [kind, second, third] = [field(widths[0], 1), field(widths[1], 0), field(widths[2], 0)];
        if (kind > 2) throw damaged('cross-reference table');
        this.#note(ranges[i] + k, kind === 1 ? { at: second, generation: third } : kind === 2 ? { within: second, at: third, generation: 0 } : null);
      }
    }
    return dict;
  }

  /**
   * Reads the objects of an object stream (7.5.7).
   * @param {number} number Its object number.
   * @returns {Promise<void>} Resolves when read.
   */
  async #readObjectStream(number) {
    const place = this.places.get(number);
    const stream = place && place.within === undefined ? this.#at(place.at, number, place.generation) : null;
    if (!(stream instanceof PdfStream) || stream.dict.get('Type') !== '/ObjStm') throw damaged('object stream');
    const [count, first] = ['N', 'First'].map((key) => stream.dict.get(key));
    if (!isCount(count) || !isCount(first)) throw damaged('object stream');
    const data = await this.unpacked(stream, MAX_BYTES);
    const head = new PdfReader(data);
    const objects = [];
    for (let i = 0; i < count; i++) {
      const [own, at] = [head.value(), head.value()];
      if (!isCount(own) || !isCount(at)) throw damaged('object stream');
      // Only what the cross-reference table finds here counts.
      const known = this.places.get(own);
      if (known?.within !== number || known.at !== i) { objects.push(null); continue; }
      const value = new PdfReader(data, first + at).value();
      if (value === END || value instanceof PdfWord) throw damaged('object stream');
      objects.push(value);
    }
    this.packed.set(number, objects);
  }

  /** Lists the pages (7.7.3). */
  #readPages() {
    const seen = new Set();
    const walk = (ref, inherited, depth) => {
      if (depth > MAX_DEPTH || (ref instanceof PdfRef && seen.has(ref.number)) || this.pages.length > MAX_OBJECTS) throw damaged('page tree');
      if (ref instanceof PdfRef) seen.add(ref.number);
      const dict = this.get(ref);
      if (!(dict instanceof Map)) throw damaged('page tree');
      const own = new Map(inherited);
      for (const key of INHERITED) if (dict.has(key)) own.set(key, dict.get(key));
      const kids = this.get(dict.get('Kids'));
      if (!dict.has('Kids')) this.pages.push({ dict, inherited: own });
      else if (Array.isArray(kids)) for (const kid of kids) walk(kid, own, depth + 1);
      else throw damaged('page tree');
    };
    walk(this.catalog.get('Pages'), new Map(), 0);
    if (!this.pages.length) throw damaged('page tree');
  }

  /**
   * Finds what is shown of a page. A box that the page does not have counts as its crop box, a missing crop
   * box as the media box, which limits the others (14.11.2).
   * @param {number} number Page, from 1 on; others mean the nearest one, as on the screen (pdf.js).
   * @param {number} [choice] Box as AFP files choose it; others mean the media box.
   * @returns {{box: number[], rotation: number, width: number, height: number}} Left, bottom, right and top;
   *   clockwise rotation in degrees; size of the turned page in points.
   * @throws {RangeError} If the page has no usable size.
   */
  view(number, choice = 1) {
    const { dict, inherited } = this.pages[Math.min(Math.max(1, number), this.pages.length) - 1];
    const read = (key) => {
      const value = this.get((INHERITED.includes(key) ? inherited : dict).get(key)) ?? null;
      if (value === null) return null;
      const box = Array.isArray(value) ? value.map((v) => this.get(v)) : [];
      if (box.length !== 4 || !box.every((v) => typeof v === 'number')) throw new RangeError('it has a damaged size');
      return [Math.min(box[0], box[2]), Math.min(box[1], box[3]), Math.max(box[0], box[2]), Math.max(box[1], box[3])];
    };
    const media = read('MediaBox');
    if (!media) throw new RangeError('it has no size');
    const name = BOXES[choice] ?? 'MediaBox';
    const chosen = read(name) ?? read('CropBox') ?? media;
    let box = media.map((v, i) => Math[i < 2 ? 'max' : 'min'](v, chosen[i]));
    if (!(box[2] > box[0] && box[3] > box[1])) box = media;
    if (!(box[2] - box[0] >= 1 && box[3] - box[1] >= 1)) throw new RangeError('it is smaller than a point');
    const turn = this.get(inherited.get('Rotate'));
    const rotation = Number.isInteger(turn) && turn % 90 === 0 ? ((turn % 360) + 360) % 360 : 0;
    const unit = this.get(dict.get('UserUnit'));
    const size = [box[2] - box[0], box[3] - box[1]].map((v) => v * (unit > 0 ? unit : 1));
    if (rotation % 180) size.reverse();
    return { box, rotation, width: size[0], height: size[1] };
  }

  /**
   * Names the filters of a stream with their parameters (7.3.8.2).
   * @param {PdfStream} stream Stream.
   * @returns {{names: string[], parameters: (Map<string, any>|null)[]}} Filters in the order in which they
   *   are undone.
   */
  filters(stream) {
    const { dict } = stream;
    // Its data is in another file.
    if (dict.has('F')) throw new RangeError('it has data in another file');
    const list = (value) => (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]).map((v) => this.get(v));
    const names = list(this.get(dict.get('Filter')));
    const given = list(this.get(dict.get('DecodeParms')));
    if (names.some((n) => typeof n !== 'string') || given.length > names.length || given.some((p) => p !== null && !(p instanceof Map))) throw new RangeError('it has data with damaged filters');
    return { names, parameters: names.map((_, i) => given[i] ?? null) };
  }

  /**
   * Unpacks a stream that is no image.
   * @param {PdfStream} stream Stream.
   * @param {number} limit Most bytes.
   * @returns {Promise<Uint8Array>} Data.
   */
  async unpacked(stream, limit) {
    const { names, parameters } = this.filters(stream);
    let { data } = stream;
    for (const [i, name] of names.entries()) data = await undo(name, this.plain(parameters[i]), data, limit);
    return data;
  }

  /**
   * Follows the references in the entries of a dictionary.
   * @param {Map<string, any>|null} dict Dictionary.
   * @returns {Map<string, any>|null} The same entries without references.
   */
  plain(dict) {
    return dict && new Map([...dict].map(([key, value]) => [key, this.get(value)]));
  }
}
