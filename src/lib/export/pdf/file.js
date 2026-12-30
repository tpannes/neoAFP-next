/**
 * Structure of a PDF file (ISO 32000-1, 7.5): header, objects, page tree, cross-reference table and
 * trailer. The file is written front to back; only the offsets of the objects and the page numbers
 * stay in memory (after afpkit, crates/afpkit-pdf/src/file.rs).
 *
 * Objects get their number at once and are written in the order of the calls; their data is
 * compressed meanwhile (`flush` waits for it). Equal streams are recognized by their content
 * (`shared`) and are in the file once.
 */

import { ascii } from './syntax.js';
import { PRODUCER, PROFILE_NAME, srgbProfile, xmpPacket } from './archive.js';

/** Version, and a comment with bytes above 127 that marks the file as binary (7.5.2). */
const HEADER = Uint8Array.of(...ascii('%PDF-1.7\n%'), 0xe2, 0xe3, 0xcf, 0xd3, 0x0a);
/** Largest offset: the cross-reference table has ten digits for it (7.5.4). */
const MAX_OFFSET = 9_999_999_999;
/** Most objects of a PDF/A file (ISO 19005-2, 6.1.13). */
const MAX_ARCHIVE_OBJECTS = 8_388_607;
/** Most children of a node of the page tree. */
const MAX_KIDS = 64;
/** Shorter data is not compressed: the filter would take more than it saves. */
const MIN_COMPRESS = 120;

/**
 * Compresses bytes as a zlib stream (FlateDecode, 7.4.4).
 * @param {Uint8Array} bytes Data.
 * @returns {Promise<Uint8Array>} Compressed data.
 */
async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Running hash of 128 bits (four multiplicative hashes with different starts), enough to tell the
 * objects of a file apart and to identify a file; it protects against nothing.
 */
class Hash {
  /** Begins without data. */
  constructor() {
    this.state = [0xdeadbeef, 0x41c6ce57, 0x9e3779b9, 0x7f4a7c15];
  }

  /**
   * Adds data.
   * @param {ArrayLike<number>} data Bytes, or other whole numbers.
   * @returns {Hash} This hash.
   */
  add(data) {
    let [a, b, c, d] = this.state;
    for (let i = 0; i < data.length; i++) {
      const v = data[i];
      a = Math.imul(a ^ v, 2654435761);
      b = Math.imul(b ^ v, 1597334677);
      c = Math.imul(c ^ v, 3266489917);
      d = Math.imul(d ^ v, 668265263);
      // Mix the pairs, so that high bits reach the low ones.
      a ^= b >>> 15;
      c ^= d >>> 13;
    }
    this.state = [a, b, c, d];
    return this;
  }

  /**
   * Writes the hash of the data so far.
   * @returns {string} 32 hexadecimal digits.
   */
  hex() {
    return this.state.map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('');
  }
}

/**
 * Key of some data: its length and hash.
 * @param {string} dict Dictionary entries that belong to the data.
 * @param {Uint8Array} data Data.
 * @returns {string} Key.
 */
export function contentKey(dict, data) {
  return `${data.length}:${new Hash().add(ascii(dict)).add([256]).add(data).hex()}`;
}

/**
 * Writes one PDF file.
 */
export class PdfFile {
  /**
   * Begins a file.
   * @param {(bytes: Uint8Array) => void} sink Takes the bytes of the file in order.
   * @param {boolean} [archive] Write PDF/A-2b (ISO 19005-2) instead of plain PDF.
   */
  constructor(sink, archive = false) {
    this.sink = sink;
    this.archive = archive;
    /** Hash of the bytes so far, for the file identifier of PDF/A. */
    this.hash = archive ? new Hash() : null;
    this.offset = 0;
    /** @type {number[]} Offsets by object number; 0: not written. */
    this.offsets = [0];
    /** @type {Map<string, number>} Content of the shared streams and objects → object number. */
    this.known = new Map();
    /** @type {{number: number, kids: number[]}[]} Lowest nodes of the page tree. */
    this.leaves = [];
    this.pageCount = 0;
    this.tail = Promise.resolve();
    this.#write(HEADER);
  }

  /**
   * Passes bytes on and counts them.
   * @param {Uint8Array} bytes Bytes.
   * @returns {void}
   */
  #write(bytes) {
    this.sink(bytes);
    this.hash?.add(bytes);
    this.offset += bytes.length;
    if (this.offset > MAX_OFFSET) throw new RangeError('the PDF would be larger than 10 GB');
  }

  /**
   * Writes an object after the ones before it.
   * @param {number} number Object number.
   * @param {() => (Uint8Array[]|Promise<Uint8Array[]>)} make Gives the parts of its body.
   * @returns {void}
   */
  #queue(number, make) {
    this.tail = this.tail.then(async () => {
      const parts = await make();
      this.offsets[number] = this.offset;
      this.#write(ascii(`${number} 0 obj\n`));
      for (const p of parts) this.#write(p);
      this.#write(ascii('\nendobj\n'));
    });
    // The error is thrown by the next flush().
    this.tail.catch(() => {});
  }

  /**
   * Gives a number to an object that is written later.
   * @returns {number} Object number.
   */
  reserve() {
    this.offsets.push(0);
    if (this.archive && this.offsets.length > MAX_ARCHIVE_OBJECTS) throw new RangeError('the file would have more objects than PDF/A allows');
    return this.offsets.length - 1;
  }

  /**
   * Writes an object.
   * @param {string} body Its content, e.g. a dictionary.
   * @param {number} [number] Reserved number.
   * @returns {number} Object number.
   */
  object(body, number = this.reserve()) {
    this.#queue(number, () => [ascii(body)]);
    return number;
  }

  /**
   * Writes a stream (7.3.8).
   * @param {string} dict Dictionary entries without Length; without a Filter the data is compressed.
   * @param {Uint8Array|string} data Data.
   * @param {boolean} [compress] False: leave the data as it is.
   * @returns {number} Object number.
   */
  stream(dict, data, compress = true) {
    const number = this.reserve();
    const bytes = typeof data === 'string' ? ascii(data) : data;
    const wanted = compress && bytes.length >= MIN_COMPRESS && !dict.includes('/Filter');
    const packed = wanted ? deflate(bytes) : null;
    packed?.catch(() => {});
    this.#queue(number, async () => {
      const small = await packed;
      const body = small ?? bytes;
      return [ascii(`<<${dict}${small ? '/Filter/FlateDecode' : ''}/Length ${body.length}>>\nstream\n`), body, ascii('\nendstream')];
    });
    return number;
  }

  /**
   * Writes a stream, or gives the number of an equal one that is in the file already.
   * @param {string} dict Dictionary entries, see stream().
   * @param {Uint8Array|string} data Data.
   * @returns {number} Object number.
   */
  shared(dict, data) {
    const bytes = typeof data === 'string' ? ascii(data) : data;
    const key = contentKey(dict, bytes);
    let number = this.known.get(key);
    if (number === undefined) {
      number = this.stream(dict, bytes);
      this.known.set(key, number);
    }
    return number;
  }

  /**
   * Writes an object, or gives the number of an equal one that is in the file already.
   * @param {string} body Its content.
   * @returns {number} Object number.
   */
  sharedObject(body) {
    const key = `object ${body}`;
    let number = this.known.get(key);
    if (number === undefined) this.known.set(key, number = this.object(body));
    return number;
  }

  /**
   * Adds a page (7.7.3.3).
   * @param {string} entries Entries of its dictionary without Type and Parent.
   * @returns {void}
   */
  page(entries) {
    let leaf = this.leaves.at(-1);
    if (!leaf || leaf.kids.length >= MAX_KIDS) {
      leaf = { number: this.reserve(), kids: [], count: 0 };
      this.leaves.push(leaf);
    }
    leaf.kids.push(this.object(`<</Type/Page/Parent ${leaf.number} 0 R${entries}>>`));
    leaf.count++;
    this.pageCount++;
  }

  /**
   * Waits until everything so far is written.
   * @returns {Promise<void>} Resolves when written; rejects if the file cannot be written.
   */
  flush() {
    return this.tail;
  }

  /**
   * Writes page tree, catalog, document information, cross-reference table and trailer (7.5.4, 7.5.5,
   * 7.7.2). The information names neither time nor input: equal pages give equal files, and
   * file names can hold personal data.
   * @returns {Promise<void>} Resolves when the file is complete.
   */
  async finish() {
    let level = this.leaves;
    while (level.length > 1) {
      const next = [];
      for (let i = 0; i < level.length; i += MAX_KIDS) {
        const nodes = level.slice(i, i + MAX_KIDS);
        const parent = { number: this.reserve(), kids: nodes.map((n) => n.number), count: nodes.reduce((sum, n) => sum + n.count, 0) };
        for (const n of nodes) this.#node(n, parent.number);
        next.push(parent);
      }
      level = next;
    }
    const root = level[0] ?? { number: this.reserve(), kids: [], count: 0 };
    this.#node(root);
    const catalog = this.object(`<</Type/Catalog/Pages ${root.number} 0 R${this.archive ? this.#archiveEntries() : ''}>>`);
    const info = this.object(`<</Producer(${PRODUCER})>>`);
    await this.flush();
    const start = this.offset;
    const size = this.offsets.length;
    const lines = [`xref\n0 ${size}\n0000000000 65535 f \n`];
    for (let n = 1; n < size; n++) {
      // A number that was never used is a free entry; outside the linked list it leads to object 0 with
      // generation 65535 (7.5.4, second mechanism).
      lines.push(this.offsets[n] ? `${String(this.offsets[n]).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n');
    }
    this.#write(ascii(lines.join('')));
    // The identifier (14.4) comes from the content; both parts are the same for a new file.
    const id = this.hash?.hex();
    this.#write(ascii(`trailer\n<</Size ${size}/Root ${catalog} 0 R/Info ${info} 0 R${id ? `/ID[<${id}><${id}>]` : ''}>>\nstartxref\n${start}\n%%EOF\n`));
  }

  /**
   * Writes color profile (ISO 19005-2, 6.2.3) and metadata (6.6) of PDF/A. The profile holds for all
   * colors in DeviceGray and DeviceRGB.
   * @returns {string} Entries of the catalog.
   */
  #archiveEntries() {
    const profile = this.stream('/N 3', srgbProfile());
    // Not compressed, so that programs that know no PDF find the metadata.
    const metadata = this.stream('/Type/Metadata/Subtype/XML', xmpPacket(), false);
    return `/Metadata ${metadata} 0 R/OutputIntents[<</Type/OutputIntent/S/GTS_PDFA1/OutputConditionIdentifier(${PROFILE_NAME})/Info(${PROFILE_NAME})`
      + `/DestOutputProfile ${profile} 0 R>>]`;
  }

  /**
   * Writes a node of the page tree (7.7.3.2).
   * @param {{number: number, kids: number[], count: number}} node Node.
   * @param {number|null} [parent] Its parent.
   * @returns {void}
   */
  #node({ number, kids, count }, parent = null) {
    this.object(`<</Type/Pages${parent ? `/Parent ${parent} 0 R` : ''}/Count ${count}/Kids[${kids.map((k) => `${k} 0 R`).join(' ')}]>>`, number);
  }
}
