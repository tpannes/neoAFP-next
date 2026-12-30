/**
 * Structure comparison of two AFP files (specs/003-afp-compare, FR-040–FR-045, research R5).
 *
 * The files are compared in steps, so that the viewer can show progress and stop: the resources,
 * then for every page pair what lies before the page and the page itself, then what follows the
 * last pair. The fields of a stretch form a tree: an object (Begin … End) is one entry with
 * entries inside. Entries that are equal are aligned by their hash; what is left between them is
 * paired by type and compared inside. An object only one file has is one difference.
 *
 * Not compared: positions in the file, sequence numbers, and the offsets and extents of index
 * elements, which change with everything before them.
 */

import { diffSequences } from './sequence-diff.js';
import { splitControls, TRN, UCT } from './text-controls.js';
import { withoutTestPrint, notesWithoutTestPrint, graphicsWithoutTestPrint, mapWithout, prepares, startValues } from './test-print-structure.js';
import { compareFields, compareBytes, hexPairs, shorten } from './field-compare.js';
import { getField } from '../modca/fields.js';
import { sequentialReader, SCAN_WINDOW } from '../modca/access.js';
import { isBegin, isEnd, lastSegment } from '../modca/field-index.js';
import { lookupField } from '../modca/registry/index.js';
import { fieldKind } from '../modca/tree.js';
import { ebcdicName } from '../modca/bytes.js';
import { fieldTriplets, isContinuation, logicalData } from '../meta/owner.js';
import { beginNameText } from '../modca/index-target.js';
import { tlePreview } from '../meta/tle.js';
import { detectNopCodePage } from '../meta/nop.js';
import { decodePrintable } from '../meta/hex.js';
import { loadCodePage } from '../codepages/index.js';

const BPG = 0xd3a8af;
const BRG = 0xd3a8c6;
const BRS = 0xd3a8ce;
const TLE = 0xd3a090;
const NOP = 0xd3eeee;
const BPT = 0xd3a89b;
const PTX = 0xd3ee9b;
const BDA = 0xd3eeeb;
const GAD = 0xd3eebb;
const IEL = 0xd3b2a7;
/** Begin Document Environment Group of a form definition: holds for all its medium maps. */
const BDG = 0xd3a8c4;
/** Begin Active Environment Group, Begin Object Environment Group and the text descriptor in them. */
const BAG = 0xd3a8c9;
const BOG = 0xd3a8c7;
const PTD = 0xd3b19b;
/** Length of a text descriptor without initial text conditions (MO:DCA "PTD"). */
const PTD_FIXED = 14;
/** Begin Overlay, Begin Form Map (form definition). */
const BMO = 0xd3a8df;
const BFM = 0xd3a8cd;
/** Resources that draw something: overlay, page segment. */
const DRAWN = new Set([BMO, 0xd3a85f]);
/** Fields that include something by its name or are named by it. */
const NAMED = new Set([0xd3af5f, 0xd3afd8, 0xd3afc3, 0xd3afaf, 0xd3abcc]);
/** Resources whose fields are compared: overlay, page segment, form definition. */
const DETAILED = new Set([BMO, 0xd3a85f, BFM]);
/** Triplets with positions in the file (MO:DCA X'2D', X'57', X'58', X'59'). */
const POSITIONS = new Set([0x2d, 0x57, 0x58, 0x59]);
/** Differences per step and parts per difference at most. */
const MAX_DIFFERENCES = 1000;
const MAX_PARTS = 200;
/** Field lengths listed at most. */
const MAX_LENGTHS = 8;
/** Fields after which other work gets its turn. */
const TURN = 4000;

/**
 * @typedef {object} Difference
 * @property {'resource'|'document'|'page'|'content'|'tle'|'nop'|'name'|'encoding'} kind What it is:
 *   `name` for objects that differ in their name only, `encoding` for the same content stored in
 *   another way.
 * @property {'added'|'removed'|'changed'} change Only on the right, only on the left, or on both.
 * @property {string} idHex Field type (X'D3…'); of a resource, its object.
 * @property {string} fieldKind Kind of the type as in the structure tree (fieldKind).
 * @property {string|null} shortName Short name of the type.
 * @property {string|null} fullName Full name of the type.
 * @property {string} label Name of the object, TLE or resource; text of a NOP.
 * @property {number} fields Fields of an added or removed object.
 * @property {number|null} left Row in the left file.
 * @property {number|null} right Row in the right file.
 * @property {import('./field-compare.js').Part[]} parts What differs.
 * @property {number} moreParts Parts left out.
 */

/** Hash of 64 bits over the bytes that count (two FNV-1a runs with different factors). */
class Hash {
  /** Starts empty. */
  constructor() {
    this.a = 0x811c9dc5;
    this.b = 0x9e3779b9;
    this.n = 0;
  }

  /**
   * Adds bytes.
   * @param {Uint8Array} bytes Bytes.
   * @returns {Hash} This.
   */
  add(bytes) {
    let { a, b } = this;
    for (let i = 0; i < bytes.length; i++) {
      a = Math.imul(a ^ bytes[i], 0x01000193);
      b = Math.imul(b ^ bytes[i], 0x5bd1e995);
      b ^= b >>> 15;
    }
    this.a = a;
    this.b = b;
    this.n += bytes.length;
    return this;
  }

  /**
   * The hash.
   * @returns {string} Text with the number of bytes.
   */
  toString() {
    return `${(this.a >>> 0).toString(36)}.${(this.b >>> 0).toString(36)}.${this.n}`;
  }
}

/** One of the two files. */
class Side {
  /**
   * Prepares a file.
   * @param {object} file File record.
   * @param {string|null} tleCodePage Code page chosen for TLEs.
   * @param {string|null} nopCodePage Code page chosen for NOPs.
   */
  constructor(file, tleCodePage, nopCodePage) {
    this.file = file;
    this.index = file.index;
    this.read = sequentialReader(file);
    this.tleCodePage = tleCodePage;
    this.nopCodePage = nopCodePage;
    /**
     * Set on a pair of pages or resources with a test print: what draws it here, and whether it
     * comes from text and from graphics with other content on one of the two sides; of a form
     * definition the numbers of the medium overlays with a test print only.
     * @type {(import('./test-print-structure.js').TestPrintMarks&{inText: boolean, inGraphics: boolean, numbers?: Set<number>})|null}
     */
    this.marks = null;
    this.seen = 0;
  }

  /**
   * Data of a run of fields, joined.
   * @param {number[]} rows Rows.
   * @returns {Promise<Uint8Array>} Data (a copy).
   */
  async data(rows) {
    const parts = [];
    for (const r of rows) parts.push((await this.read(r)).slice());
    if (parts.length === 1) return parts[0];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }

  /**
   * The control sequences of a text object; on a page pair with a test print without it.
   * @param {number[]} rows Rows of its PTX fields.
   * @returns {Promise<import('./text-controls.js').Control[]>} Control sequences.
   */
  async controls(rows) {
    const all = splitControls(await this.data(rows));
    const object = this.index.parent[rows[0]];
    return this.marks?.inText ? withoutTestPrint(all, this.marks.rules.get(object), startValues(await this.#initialText(object))) : all;
  }

  /**
   * The NOPs between the control sequences of a text object that are no part of its test print.
   * @param {number[]} rows Rows of its PTX fields.
   * @returns {Promise<import('./text-controls.js').Control[]>} NOPs with content.
   */
  async notes(rows) {
    return notesWithoutTestPrint(splitControls(await this.data(rows)), this.marks?.rules.get(this.index.parent[rows[0]]));
  }

  /**
   * The initial text conditions of a text object: in its own descriptor, else in the one of the
   * page or overlay around it, or around the page segment it stands in.
   * @param {number} row Begin row of the text object.
   * @returns {Promise<import('./text-controls.js').Control[]>} Control sequences.
   */
  async #initialText(row) {
    const { index } = this;
    const find = (object, group) => {
      if (object < 0) return -1;
      for (let r = object + 1; r < index.count && index.parent[r] >= object; r++) {
        if (index.id[r] === PTD && index.id[index.parent[r]] === group) return r;
        // The environment comes before the content.
        if (index.parent[r] === object && isBegin(index.id[r]) && index.id[r] !== group) break;
      }
      return -1;
    };
    const ptd = [[row, BOG], [index.parent[row], BAG], [this.marks?.within ?? -1, BAG]].reduce((found, [object, group]) => (found >= 0 ? found : find(object, group)), -1);
    // Read on its own, not through the sequential reader, which would jump back in the file.
    if (ptd < 0 || index.dataLength[ptd] <= PTD_FIXED) return [];
    return splitControls((await logicalData(this.file, ptd)).slice(PTD_FIXED));
  }

  /**
   * The last row of an object.
   * @param {number} row Begin row.
   * @returns {number} Row of its End field; without one, the last row inside it.
   */
  endOf(row) {
    const { index } = this;
    if (index.end[row] >= 0) return index.end[row];
    const depth = new Set([row]);
    let r = row + 1;
    while (r < index.count && depth.has(index.parent[r])) {
      if (isBegin(index.id[r])) depth.add(r);
      r++;
    }
    return r - 1;
  }

  /**
   * The first row of the End field of an object (it can have several segments).
   * @param {number} row Begin row of an object with an End field.
   * @returns {number} Row.
   */
  endStart(row) {
    let r = this.index.end[row];
    while (isContinuation(this.index, r)) r--;
    return r;
  }

  /**
   * Whether a page begins inside a stretch.
   * @param {number} from First row.
   * @param {number} to Last row.
   * @returns {boolean} True with a page.
   */
  hasPage(from, to) {
    const { pages } = this.index;
    let lo = 0;
    let hi = pages.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pages[mid] < from) lo = mid + 1;
      else hi = mid;
    }
    return lo < pages.length && pages[lo] <= to;
  }

  /**
   * The begin row of an End field: the field before it is the Begin field itself or lies inside
   * the object.
   * @param {number} row Row of the End field (any segment).
   * @returns {number} Begin row, or −1.
   */
  beginOf(row) {
    const { index } = this;
    let end = row;
    while (isContinuation(index, end)) end--;
    let r = end - 1;
    while (r >= 0 && index.parent[r] !== index.parent[end]) r = index.parent[r];
    return r >= 0 && index.end[r] >= row ? r : -1;
  }

  /**
   * The bytes of the name of a Begin field, which can lie in several segments.
   * @param {number} row Row of its first segment.
   * @returns {Promise<Uint8Array>} At most 8 bytes.
   */
  async nameBytes(row) {
    const { offset, header, dataLength } = this.index;
    const out = [];
    // Read on its own, not through the sequential reader, which would jump back in the file.
    for (let r = row, last = lastSegment(this.index, row); r <= last && out.length < 8; r++) {
      out.push(...await this.file.byteSource.read(offset[r] + header[r], Math.min(8 - out.length, dataLength[r])));
    }
    return Uint8Array.from(out);
  }

  /**
   * Reads the fields of a stretch with one read if it is small, instead of a whole window for
   * every page.
   * @param {number} from First row.
   * @param {number} to Last row.
   * @returns {void}
   */
  expect(from, to) {
    const { offset, length } = this.index;
    if (to >= from) this.read = sequentialReader(this.file, Math.min(SCAN_WINDOW, offset[to] + length[to] - offset[from]));
  }
}

/**
 * An entry of the tree: a field, the joined data fields of an object, an object or a whole page.
 * `cut` tells how the data is spread over fields; the hash of an object includes the cuts inside,
 * its `content` does not.
 * @typedef {{type: 'field'|'data'|'group'|'page', id: number, rows: number[], key: string,
 *   hash: string, content?: string, cut: string, begin?: object|null, children?: object[], end?: object|null, of?: number, after?: string, behind?: number,
 *   data?: Uint8Array, controls?: import('./text-controls.js').Control[], rest?: boolean, fields: number}} Entry
 *   `of`: of an End field, the row of its Begin field, −1 for none. `after`: of a field among data
 *   fields, the hash of the data before it; `behind`: how many bytes these are. `data`, `controls`:
 *   what counts of a field or text without the test print. `rest`: of an object that draws nothing
 *   but the test print, only its NOPs.
 */

/**
 * Two Begin fields that belong together, by rows; null: only the other file has the object.
 * @typedef {{left: number|null, right: number|null}} OpenPair
 */

/**
 * Whether an entry is the Begin field of an object listed field by field, because it holds pages.
 * @param {Entry} e Entry.
 * @returns {boolean} True for such a field.
 */
const isContainer = (e) => e.type === 'field' && isBegin(e.id);

/**
 * Whether the fields of a type carry one stream of data that they may cut anywhere: PTX, IPD, GAD,
 * OCD, IRD, FNG. Each BDA is a bar code of its own, a NOP a text of its own; what a field of an
 * unknown type means is not known.
 * @param {number} id Field identifier.
 * @returns {boolean} True for such data fields.
 */
const isStream = (id) => ((id >> 8) & 0xff) === 0xee && id !== NOP && id !== BDA && lookupField(id) !== null;

/**
 * The bytes of a field that count.
 * @param {Side} side File.
 * @param {number} row Row.
 * @param {number} id Field identifier.
 * @param {Uint8Array} data Data.
 * @returns {Promise<Uint8Array[]>} Parts.
 */
async function counting(side, row, id, data) {
  if (id === IEL) return [data.subarray(0, 0), ...fieldTriplets(id, data).filter((t) => !POSITIONS.has(t.id)).map((t) => t.raw)];
  if (isEnd(id)) {
    // An End field repeats the name of its Begin field, or X'FFFF' for any name (MO:DCA "End …").
    if (data.length < 8 || (data[0] === 0xff && data[1] === 0xff)) return [data.subarray(8)];
    const begin = side.beginOf(row);
    if (begin < 0) return [data];
    const name = await side.nameBytes(begin);
    return [name.length === 8 && name.every((v, i) => v === data[i]) ? data.subarray(8) : data];
  }
  return [data];
}

/**
 * The entry of a single field.
 * @param {Side} side File.
 * @param {number} row Row of its first segment.
 * @returns {Promise<Entry>} Entry.
 */
async function fieldEntry(side, row) {
  const { index } = side;
  const id = index.id[row];
  const rows = [];
  for (let r = row, last = lastSegment(index, row); r <= last; r++) rows.push(r);
  const data = await side.data(rows);
  const hash = new Hash();
  for (const part of await counting(side, row, id, data)) hash.add(part);
  return { type: 'field', id, rows, key: String(id), hash: `${id}.${hash}`, cut: String(rows.length), fields: 1, ...(isEnd(id) ? { of: side.beginOf(row) } : {}) };
}

/**
 * The hash of an entry without regard to how its data is spread over fields.
 * @param {Entry} e Entry.
 * @returns {string} Hash.
 */
const contentOf = (e) => e.content ?? e.hash;

/**
 * The entry of an object with everything inside.
 * @param {Side} side File.
 * @param {number} row Begin row.
 * @returns {Promise<Entry>} Entry.
 */
async function groupEntry(side, row) {
  const { index } = side;
  const id = index.id[row];
  const last = side.endOf(row);
  const closed = index.end[row] >= 0;
  const begin = await fieldEntry(side, row);
  const endStart = closed ? side.endStart(row) : last + 1;
  const children = await entries(side, begin.rows.at(-1) + 1, endStart - 1);
  const end = closed ? await fieldEntry(side, endStart) : null;
  const hashOf = (text) => `${id}.${new Hash().add(new TextEncoder().encode([begin, ...children, end].map((e) => (e ? `${text(e)}@${e.after ?? ''}` : '-')).join()))}`;
  return { type: 'group', id, rows: [row], key: String(id), hash: hashOf((e) => `${e.hash}/${e.cut}`), content: hashOf(contentOf), cut: '', begin, children, end, fields: last - row + 1 };
}

/**
 * What counts of an object or resource that draws nothing but the test print: its NOPs (GPT
 * 4.0.0-beta.9, 06). If the other file has no such object, they count as part of the test print.
 * @param {Side} side File.
 * @param {number} row Begin row.
 * @returns {Promise<Entry>} Entry without the Begin and End field.
 */
async function restEntry(side, row) {
  const { index } = side;
  const id = index.id[row];
  const last = side.endOf(row);
  const children = [];
  const texts = new Map();
  for (let r = lastSegment(index, row) + 1; r <= last; r++) {
    if (index.id[r] === NOP && !isContinuation(index, r)) children.push(await fieldEntry(side, r));
    if (index.id[r] !== PTX) continue;
    const text = texts.get(index.parent[r]);
    if (text) text.rows.push(r);
    else {
      texts.set(index.parent[r], { type: 'data', id: PTX, rows: [r], key: String(PTX), hash: '', cut: '', fields: 1 });
      children.push(texts.get(index.parent[r]));
    }
  }
  for (const text of texts.values()) {
    text.controls = await side.notes(text.rows);
    const hash = new Hash();
    for (const c of text.controls) hash.add(Uint8Array.of(c.data.length)).add(c.data);
    text.hash = `${PTX}.${hash}`;
  }
  const kept = children.filter((e) => !e.controls || e.controls.length);
  const hash = `${id}.rest.${kept.map((e) => e.hash).join()}`;
  return { type: 'group', id, rows: [row], key: String(id), hash, content: hash, cut: '', begin: null, children: kept, end: null, rest: true, fields: last - row + 1 };
}

/**
 * The entries of a stretch of the file. Resource groups are left out (compared on their own); a
 * page is an entry without a look inside; objects that hold pages are listed as single fields.
 * @param {Side} side File.
 * @param {number} from First row.
 * @param {number} to Last row.
 * @returns {Promise<Entry[]>} Entries in order.
 */
async function entries(side, from, to) {
  const { index } = side;
  const out = [];
  const streams = new Map();
  /** Fields that stand after some data of their object, with this data and its length. */
  const among = [];
  /** Numbers a form definition gives to overlays that draw only the test print. */
  const overlaysTakenOut = new Set(side.marks?.numbers);
  const cleaned = (s) => (s.id === PTX && side.marks?.inText) || (s.id === GAD && side.marks?.inGraphics);
  for (let row = from; row <= to;) {
    if (++side.seen % TURN === 0) await new Promise((done) => { setTimeout(done, 0); });
    const id = index.id[row];
    if (id === BRG || side.marks?.rows.has(row)) {
      if (id !== BRG && isBegin(id)) out.push(await restEntry(side, row));
      row = (isBegin(id) ? side.endOf(row) : lastSegment(index, row)) + 1;
      continue;
    }
    if (isBegin(id)) {
      const last = side.endOf(row);
      if (id === BPG && side.hasPage(row, row)) {
        out.push({ type: 'page', id, rows: [row], key: 'page', hash: `page ${row}`, cut: '', fields: last - row + 1 });
        row = last + 1;
        continue;
      }
      if (last <= to && !side.hasPage(row, last)) {
        const group = await groupEntry(side, row);
        // Beside a test print, of a text object that draws nothing else only the NOPs count.
        out.push(side.marks?.inText && id === BPT && !group.children.some((e) => e.id === PTX) ? await restEntry(side, row) : group);
        row = last + 1;
        continue;
      }
    }
    if (isStream(id)) {
      const at = `${id}:${index.parent[row]}`;
      let stream = streams.get(at);
      if (!stream) {
        streams.set(at, stream = { type: 'data', id, rows: [], key: String(id), hash: new Hash(), cut: '', fields: 0 });
        out.push(stream);
      }
      stream.hash.add(await side.read(row));
      stream.rows.push(row);
      stream.fields++;
      row++;
      continue;
    }
    const field = await fieldEntry(side, row);
    row = field.rows.at(-1) + 1;
    // The names of what draws only the test print do not count in the maps of the page and the
    // form definition.
    const map = side.marks && mapWithout(id, await side.data(field.rows), side.marks.names, overlaysTakenOut);
    if (map) {
      if (!map.length) continue;
      Object.assign(field, { hash: `${id}.${new Hash().add(map)}`, cut: '1', data: map });
    }
    // Data fields are joined at the place of the first one: where a field stands among them is kept
    // here.
    const before = [...streams.values()].find((s) => index.parent[s.rows[0]] === index.parent[field.rows[0]]);
    if (before && cleaned(before)) among.push({ field, stream: before, at: before.hash.n });
    else if (before) Object.assign(field, { after: String(before.hash), behind: before.hash.n });
    out.push(field);
  }
  if (side.marks && index.id[index.parent[from]] === BDG) side.marks.numbers = overlaysTakenOut;
  for (const s of streams.values()) {
    if (cleaned(s)) {
      // Beside a test print, text and graphics count by their control sequences and orders, not by
      // how fields cut them.
      const parts = s.id === PTX ? await side.controls(s.rows) : graphicsWithoutTestPrint(await side.data(s.rows), side.marks.graphics.get(index.parent[s.rows[0]]));
      if (!parts.length) out.splice(out.indexOf(s), 1);
      s.hash = new Hash();
      for (const c of parts) s.hash.add(Uint8Array.of(c.type ?? 0, c.data.length >> 8, c.data.length)).add(c.data);
      s.hash = `${s.id}.${s.hash}`;
      // What was drawn before a field tells its place.
      const drawn = parts.filter((c) => !(s.id === PTX ? prepares(c) : c.sets));
      for (const { field, at } of among.filter((a) => a.stream === s)) {
        const before = drawn.filter((c) => c.at < at);
        if (before.length) Object.assign(field, { after: String(before.length), behind: before.reduce((n, c) => n + c.data.length, 0) });
      }
      continue;
    }
    s.hash = `${s.id}.${s.hash}`;
    s.cut = String(new Hash().add(new TextEncoder().encode(s.rows.map((r) => index.dataLength[r]).join())));
  }
  return out;
}

/** A comparison step: collects differences. */
class Step {
  /**
   * Prepares the step.
   * @param {Side} left Left file.
   * @param {Side} right Right file.
   * @param {'document'|'content'|'resource'} section Kind of ordinary fields here.
   */
  constructor(left, right, section) {
    this.left = left;
    this.right = right;
    this.section = section;
    /** @type {Difference[]} */
    this.differences = [];
    this.more = 0;
    /** Begin field → the one it is paired with, null: none; by rows, for objects listed field by field. */
    this.mates = { left: new Map(), right: new Map() };
  }

  /**
   * Adds a difference.
   * @param {Entry|null} a Left entry.
   * @param {Entry|null} b Right entry.
   * @param {{kind?: string, parts?: object[], rows?: [number, number]}} [o] Kind if not the usual
   *   one, parts, rows to point to.
   * @returns {Promise<void>} Resolves when added.
   */
  async add(a, b, { kind, parts = [], rows } = {}) {
    if (this.differences.length >= MAX_DIFFERENCES) {
      this.more++;
      return;
    }
    const e = a ?? b;
    const side = a ? this.left : this.right;
    const known = lookupField(e.id);
    this.differences.push({
      kind: kind ?? { [NOP]: 'nop', [TLE]: 'tle' }[e.id] ?? (e.type === 'page' ? 'page' : this.section),
      change: a && b ? 'changed' : a ? 'removed' : 'added',
      idHex: e.id.toString(16).toUpperCase().padStart(6, '0'), fieldKind: fieldKind(e.id), shortName: known?.shortName ?? null, fullName: known?.fullName ?? null,
      label: await labelOf(side, e), fields: e.fields, left: rows?.[0] ?? a?.rows[0] ?? null, right: rows?.[1] ?? b?.rows[0] ?? null,
      parts: parts.slice(0, MAX_PARTS), moreParts: Math.max(0, parts.length - MAX_PARTS),
    });
  }

  /**
   * Compares two lists of entries.
   * @param {Entry[]} a Left entries.
   * @param {Entry[]} b Right entries.
   * @returns {Promise<void>} Resolves when compared.
   */
  async lists(a, b) {
    const pairs = await this.#align(a, b);
    // Only in the same data a field can have another place.
    const sameData = pairs.every(([x, y]) => (x ?? y).type !== 'data' || x?.hash === y?.hash);
    for (const [x, y] of pairs) {
      if (!x || !y) await this.single(x, y);
      else if (sameData && x.hash === y.hash && x.after !== y.after) await this.add(x, y, { parts: [{ key: 'position', left: String(x.behind ?? 0), right: String(y.behind ?? 0) }] });
      else await this.entry(x, y);
    }
  }

  /**
   * Compares the fields between two page pairs. Documents and page groups that hold pages are
   * listed field by field, so their Begin and End fields can lie in different stretches: which
   * Begin fields belong together is handed on, and End fields are paired only when theirs do.
   * @param {Entry[]} a Left entries.
   * @param {Entry[]} b Right entries.
   * @param {OpenPair[]} open Begin fields before this stretch whose End fields are still to come.
   * @returns {Promise<void>} Resolves when compared.
   */
  async stretch(a, b, open) {
    for (const { left, right } of open) this.#pairBegins(left, right);
    if ([...a, ...b].some(isContainer)) {
      // First without the End fields, which cannot be paired before their Begin fields are.
      const [p, q] = [a, b].map((list) => list.filter((e) => !(e.of >= 0)));
      for (const [x, y] of await this.#align(p, q)) if (isContainer(x ?? y)) this.#pairBegins(x?.rows[0] ?? null, y?.rows[0] ?? null);
    }
    await this.lists(a, b);
  }

  /**
   * Notes which Begin fields belong together.
   * @param {number|null} left Row on the left, null if only the right file has the object.
   * @param {number|null} right Row on the right.
   * @returns {void}
   */
  #pairBegins(left, right) {
    if (left !== null) this.mates.left.set(left, right);
    if (right !== null) this.mates.right.set(right, left);
  }

  /**
   * The noted Begin fields whose End field comes after a stretch.
   * @param {number} leftTo Last row of the stretch on the left.
   * @param {number} rightTo Last row on the right.
   * @returns {OpenPair[]} Pairs for the next step.
   */
  openAfter(leftTo, rightTo) {
    const goesOn = (side, row, to) => row !== null && !(side.index.end[row] >= 0 && side.index.end[row] <= to);
    return [...Array.from(this.mates.left, ([left, right]) => ({ left, right })),
      ...Array.from(this.mates.right, ([right, left]) => ({ left, right })).filter((o) => o.left === null)]
      .filter((o) => goesOn(this.left, o.left, leftTo) || goesOn(this.right, o.right, rightTo));
  }

  /**
   * Whether two entries may be paired as far as Begin fields and their End fields are concerned.
   * @param {Entry} x Left entry.
   * @param {Entry} y Right entry.
   * @returns {boolean} False if they belong to different objects.
   */
  #fits(x, y) {
    const { left, right } = this.mates;
    const same = (p, q) => {
      if (left.has(p) && right.has(q)) return left.get(p) === q;
      return !left.has(p) && !right.has(q);
    };
    if (isEnd(x.id)) return x.of >= 0 && y.of >= 0 ? same(x.of, y.of) : x.of < 0 && y.of < 0;
    return !isContainer(x) || same(x.rows[0], y.rows[0]);
  }

  /**
   * Aligns two lists of entries: equal ones, then what is left between them by type.
   * @param {Entry[]} a Left entries.
   * @param {Entry[]} b Right entries.
   * @returns {Promise<[Entry|null, Entry|null][]>} Pairs in order; null: only the other file has it.
   */
  async #align(a, b) {
    const out = [];
    let i = 0;
    let j = 0;
    const both = (toA) => { while (i < toA) out.push([a[i++], b[j++]]); };
    const fits = (p, q) => p.id === q.id && p.type === q.type && p.rest === q.rest && p.type !== 'page' && this.#fits(p, q);
    for (const c of diffSequences(a.length, b.length, (p, q) => a[p].hash === b[q].hash && a[p].cut === b[q].cut && fits(a[p], b[q]))) {
      both(c.a0);
      // TLEs are told apart by their attribute name, as text: files can use different code pages.
      if (c.a1 > c.a0 && c.b1 > c.b0) for (const [side, list] of [[this.left, a.slice(c.a0, c.a1)], [this.right, b.slice(c.b0, c.b1)]]) for (const e of list) if (e.id === TLE) e.key = await tleKey(side, e);
      const alike = (p, q) => a[c.a0 + p].key === b[c.b0 + q].key && fits(a[c.a0 + p], b[c.b0 + q]);
      for (const g of diffSequences(c.a1 - c.a0, c.b1 - c.b0, alike)) {
        both(c.a0 + g.a0);
        while (i < c.a0 + g.a1) out.push([a[i++], null]);
        while (j < c.b0 + g.b1) out.push([null, b[j++]]);
      }
      both(c.a1);
    }
    both(a.length);
    return out;
  }

  /**
   * An entry only one file has. The End field of an object listed field by field goes with its
   * Begin field if only this file has that too; else the object ends elsewhere in the other file,
   * or not at all (a cut-off file).
   * @param {Entry|null} a Left entry.
   * @param {Entry|null} b Right entry.
   * @returns {Promise<void>} Resolves when added.
   */
  async single(a, b) {
    const e = a ?? b;
    const mates = a ? this.mates.left : this.mates.right;
    if (isContainer(e)) mates.set(e.rows[0], null);
    if (e.of >= 0 && typeof mates.get(e.of) !== 'number') return;
    // An object with the test print only counts as not there.
    if (e.rest) return;
    await this.add(a, b);
  }

  /**
   * Compares two entries of the same type.
   * @param {Entry} a Left entry.
   * @param {Entry} b Right entry.
   * @returns {Promise<void>} Resolves when compared.
   */
  async entry(a, b) {
    if (a.hash === b.hash) {
      if (a.cut !== b.cut) await this.add(a, b, { kind: 'encoding', parts: [this.#cutPart(a, b)] });
      return;
    }
    if (a.type === 'group') {
      if (a.begin && b.begin) await this.lists([a.begin], [b.begin]);
      await this.lists(a.children, b.children);
      if (a.end && b.end) await this.lists([a.end], [b.end]);
      else if (a.end || b.end) await this.add(a.end, b.end);
    } else if (a.id === PTX) await this.#text(a, b);
    else if (a.type === 'data') await this.add(a, b, { parts: [{ key: 'content', left: await this.#size(this.left, a), right: await this.#size(this.right, b) }] });
    else await this.#field(a, b);
  }

  /**
   * How the same data is spread over fields.
   * @param {Entry} a Left entry.
   * @param {Entry} b Right entry.
   * @returns {import('./field-compare.js').Part} Numbers of fields; if they are equal, the lengths
   *   from the first differing one on.
   */
  #cutPart(a, b) {
    if (a.rows.length !== b.rows.length) return { key: 'fields', left: String(a.rows.length), right: String(b.rows.length) };
    const [p, q] = [[this.left, a], [this.right, b]].map(([side, e]) => e.rows.map((r) => side.index.dataLength[r]));
    const from = Math.max(0, p.findIndex((n, i) => n !== q[i]));
    const text = (list) => `${from ? '… + ' : ''}${list.slice(from, from + MAX_LENGTHS).join(' + ')}${list.length > from + MAX_LENGTHS ? ' + …' : ''}`;
    return { key: 'fieldLengths', left: text(p), right: text(q) };
  }

  /**
   * Size of the data of an entry.
   * @param {Side} side File.
   * @param {Entry} e Entry.
   * @returns {string} Number of bytes.
   */
  #size(side, e) {
    return String(e.rows.reduce((n, r) => n + side.index.dataLength[r], 0));
  }

  /**
   * Compares two fields.
   * @param {Entry} a Left entry.
   * @param {Entry} b Right entry.
   * @returns {Promise<void>} Resolves when compared.
   */
  async #field(a, b) {
    if (a.id === NOP) {
      const texts = await Promise.all([[this.left, a], [this.right, b]].map(async ([s, e]) => shorten(await nopText(s, e))));
      const parts = texts[0] === texts[1] ? compareBytes(await this.left.data(a.rows), await this.right.data(b.rows)) : [{ key: 'text', left: texts[0], right: texts[1] }];
      await this.add(a, b, { parts });
      return;
    }
    const fields = [await logicalField(this.left, a), await logicalField(this.right, b)];
    const parts = compareFields(...fields, { isBegin: isBegin(a.id), skipTriplets: a.id === IEL ? POSITIONS : undefined });
    await this.add(a, b, { parts, kind: parts.length && parts.every((p) => p.isName) ? 'name' : undefined });
  }

  /**
   * Compares the text of two text objects by control sequences.
   * @param {Entry} a Left PTX data.
   * @param {Entry} b Right PTX data.
   * @returns {Promise<void>} Resolves when compared.
   */
  async #text(a, b) {
    const left = a.controls ?? await this.left.controls(a.rows);
    const right = b.controls ?? await this.right.controls(b.rows);
    const equal = (p, q) => p.type === q.type && p.data.length === q.data.length && p.data.every((v, i) => v === q.data[i]);
    const parts = [];
    let first = null;
    const name = (c) => (c.type === null ? null : c.name ? `${c.name} – ${c.fullName}` : `X'${c.type.toString(16).toUpperCase()}'`);
    const part = async (p, q) => {
      first ??= [p?.at ?? null, q?.at ?? null];
      const title = name(p ?? q);
      const [shownLeft, shownRight] = [p ? await controlValue(p) : null, q ? await controlValue(q) : null];
      if (shownLeft !== shownRight) parts.push({ ...(title ? { name: title } : { key: 'text' }), left: shownLeft, right: shownRight });
      // What the value does not show: the parameters before the text, or characters that read alike.
      const hidden = !p || !q ? [] : shownLeft === shownRight ? [p.data, q.data] : p.type === UCT ? [p, q].map((c) => c.data.subarray(0, c.textAt)) : [];
      if (hidden.length) parts.push(...compareBytes(...hidden).map((x) => ({ ...x, ...(title ? { name: title } : {}) })));
    };
    for (const c of diffSequences(left.length, right.length, (i, j) => equal(left[i], right[j]))) {
      let i = c.a0;
      let j = c.b0;
      const n = c.a1 - c.a0;
      const m = c.b1 - c.b0;
      for (const g of [...diffSequences(n, m, (p, q) => left[c.a0 + p].type === right[c.b0 + q].type), { a0: n, a1: n, b1: m }]) {
        while (i < c.a0 + g.a0) await part(left[i++], right[j++]);
        while (i < c.a0 + g.a1) await part(left[i++], null);
        while (j < c.b0 + g.b1) await part(null, right[j++]);
      }
    }
    if (!parts.length) {
      const [p, q] = [left, right].map((list) => list.filter((c) => c.chained).length);
      // As many on both sides: which ones, by their number in the text.
      const which = (list, other) => {
        const own = list.flatMap((c, i) => (c.chained && !other[i].chained ? [`${i + 1} ${c.name ?? ''}`.trim()] : []));
        return own.slice(0, MAX_LENGTHS).join(', ') + (own.length > MAX_LENGTHS ? ', …' : '');
      };
      await this.add(a, b, { kind: 'encoding', parts: [p === q ? { key: 'chainedAt', left: which(left, right), right: which(right, left) } : { key: 'chaining', left: String(p), right: String(q) }] });
      return;
    }
    await this.add(a, b, { parts, rows: [rowAt(this.left, a, first[0]), rowAt(this.right, b, first[1])] });
  }
}

/**
 * A field as the structure view shows it, without what is taken out of it; the segments of a
 * segmented one are read as one field.
 * @param {Side} side File.
 * @param {Entry} e Entry of a field.
 * @returns {Promise<object>} Field (getField).
 */
async function logicalField(side, e) {
  const [row] = e.rows;
  if (e.rows.length === 1 && !e.data) return getField(side.file, row, side.tleCodePage);
  // An introducer without flags; getField does not look at its length, which can be too small here.
  const data = e.data ?? await side.data(e.rows);
  const whole = new Uint8Array(9 + data.length);
  whole.set([0x5a, 0, 0, e.id >> 16, (e.id >> 8) & 0xff, e.id & 0xff]);
  whole.set(data, 9);
  return getField(side.file, row, side.tleCodePage, { bytes: whole, near: row });
}

/**
 * The field that holds a position of joined data.
 * @param {Side} side File.
 * @param {Entry} e Entry with joined data.
 * @param {number|null} at Position, null for none.
 * @returns {number} Row (the first one without a position).
 */
function rowAt(side, e, at) {
  let from = 0;
  for (const r of e.rows) {
    from += side.index.dataLength[r];
    if (at === null || at < from) return r;
  }
  return e.rows[0];
}

/**
 * The parameters of a control sequence as text.
 * @param {import('./text-controls.js').Control} c Control sequence.
 * @returns {Promise<string|true>} Text for text, numbers for moves and lengths, else hex; true without parameters.
 */
async function controlValue({ type, data, textAt }) {
  if (!data.length) return true;
  if (type === null || type === TRN || type === UCT) {
    const bytes = type === UCT ? data.subarray(textAt) : data;
    const text = shorten(await readable(bytes));
    return text || hexPairs(data);
  }
  if (data.length === 2 && ![0x74, 0xf6].includes(type)) {
    const v = (data[0] << 8) | data[1];
    return String([0xc8, 0xd4].includes(type) && v > 0x7fff ? v - 0x10000 : v);
  }
  return hexPairs(data);
}

/**
 * Tells whether bytes read as UTF-16BE: at least one character below U+0100 (its first byte is
 * zero, which text of a single-byte code page never contains), and all others assigned characters
 * up to the symbols below U+2200, such as "€", dashes, quotation marks, Greek and Cyrillic. Higher
 * ones do not count, because two EBCDIC letters read as one of them.
 * @param {Uint8Array} bytes Text.
 * @returns {boolean} True for UTF-16BE.
 */
function isUtf16Text(bytes) {
  if (!bytes.length || bytes.length % 2) return false;
  let low = false;
  for (let i = 0; i < bytes.length; i += 2) {
    if (!bytes[i]) low = true;
    else if (bytes[i] > 0x21 || !/[\p{L}\p{M}\p{N}\p{P}\p{S}\p{Z}]/u.test(String.fromCharCode((bytes[i] << 8) | bytes[i + 1]))) return false;
  }
  return low;
}

/**
 * Decodes text whose font is not looked at: UTF-16BE if it reads as such (text in a TrueType font),
 * else the code page under which it reads best.
 * @param {Uint8Array} bytes Text.
 * @returns {Promise<string>} Text.
 */
async function readable(bytes) {
  if (isUtf16Text(bytes)) return decodePrintable('utf-16be', bytes);
  for (const id of ['ebcdic-273', 'windows-1252', 'utf-8']) await loadCodePage(id);
  return decodePrintable(detectNopCodePage(bytes), bytes);
}

/**
 * The text of a NOP.
 * @param {Side} side File.
 * @param {Entry} e Entry.
 * @returns {Promise<string>} Text.
 */
async function nopText(side, e) {
  const data = await side.data(e.rows);
  return side.nopCodePage ? decodePrintable(side.nopCodePage, data) : readable(data);
}

/**
 * The name an entry carries.
 * @param {Side} side File.
 * @param {Entry} e Entry.
 * @returns {Promise<string>} Name of an object or a TLE, start of a NOP, or ''.
 */
async function labelOf(side, e) {
  if (e.type === 'data') return '';
  const [row] = e.rows;
  const data = await side.data(e.type === 'field' ? e.rows : Array.from({ length: lastSegment(side.index, row) - row + 1 }, (_, i) => row + i));
  if (e.id === TLE) return (await tlePreview(side.file, e.rows[0], data, side.tleCodePage).catch(() => null))?.name ?? '';
  if (e.id === NOP) return (await nopText(side, e)).slice(0, 60);
  return isBegin(e.id) || isEnd(e.id) || NAMED.has(e.id) ? ebcdicName(data, 0, Math.min(8, data.length)) : '';
}

/**
 * What TLEs are paired by: the attribute name as text, or its bytes if it cannot be read.
 * @param {Side} side File.
 * @param {Entry} e Entry of a TLE.
 * @returns {Promise<string>} Key.
 */
async function tleKey(side, e) {
  if (++side.seen % TURN === 0) await new Promise((done) => { setTimeout(done, 0); });
  const data = await side.data(e.rows);
  const name = (await tlePreview(side.file, e.rows[0], data, side.tleCodePage).catch(() => null))?.name;
  if (name && !name.includes('\ufffd')) return `${TLE}:${name}`;
  const raw = fieldTriplets(TLE, data).find((t) => t.id === 0x02 && t.raw[2] === 0x0b)?.raw.subarray(4) ?? [];
  return `${TLE}::${Array.from(raw).join()}`;
}

/**
 * The inline resources of a file: the objects in its resource groups, in a Begin Resource envelope
 * or directly in the group.
 * @param {Side} side File.
 * @returns {Promise<{resources: Map<string, {row: number, name: string, object: number, at: number}[]>, loose: Entry[], groups: Entry[]}>}
 *   Resources by object type and name, in file order (`row`: of the envelope or object, `at`: of the
 *   object); other fields in the groups (NOPs); the Begin fields of the groups.
 */
async function inlineResources(side) {
  const { index, file } = side;
  const resources = new Map();
  const loose = [];
  const groups = [];
  for (let group = 0; group < index.count; group++) {
    if (index.id[group] !== BRG) continue;
    groups.push(await fieldEntry(side, group));
    const last = side.endOf(group);
    const endStart = index.end[group] >= 0 ? side.endStart(group) : -1;
    for (let row = lastSegment(index, group) + 1; row <= last;) {
      const id = index.id[row];
      if (!isBegin(id)) {
        if (row === endStart) break;
        const field = await fieldEntry(side, row);
        loose.push(field);
        row = field.rows.at(-1) + 1;
        continue;
      }
      const end = side.endOf(row);
      let object = id;
      let at = row;
      if (id === BRS) {
        // Other fields, such as a NOP, can stand before the object. The segments of the Begin
        // Resource are its first children.
        let inside = lastSegment(index, row) + 1;
        while (inside <= end && !(isBegin(index.id[inside]) && index.parent[inside] === row)) inside++;
        if (inside <= end) [object, at] = [index.id[inside], inside];
      }
      const name = (await beginNameText(file, row).catch(() => null))?.slice(2) ?? '';
      const key = `${id === BRS ? 'envelope' : 'direct'}:${object}:${name}`;
      if (!resources.has(key)) resources.set(key, []);
      resources.get(key).push({ row, name, object, at });
      row = end + 1;
    }
    group = last;
  }
  return { resources, loose, groups };
}

/**
 * Takes over what draws the test print on both sides of a pair, or ends that.
 * @param {Side} left Left file.
 * @param {Side} right Right file.
 * @param {(import('./test-print-structure.js').TestPrintMarks|null|undefined)[]} [found] What was
 *   found on both sides; null: no test print there.
 * @returns {boolean} Whether there is one on a side.
 */
function markBoth(left, right, found = []) {
  const any = found.some(Boolean);
  const inText = found.some((m) => m?.rules.size);
  const inGraphics = found.some((m) => m?.graphics.size);
  const marks = (m) => ({ ...(m ?? { rules: new Map(), graphics: new Map(), rows: new Set(), names: new Set(), only: false }), inText, inGraphics });
  [left.marks, right.marks] = any ? [marks(found[0]), marks(found[1])] : [null, null];
  return any;
}

/**
 * The entries of a resource in both files, without a test print it draws (FR-047).
 * @param {Side} left Left file.
 * @param {Side} right Right file.
 * @param {{row: number, object: number, at: number}|undefined} x Left resource.
 * @param {{row: number, object: number, at: number}|undefined} y Right resource.
 * @param {{marks: (i: 0|1, row: number) => Promise<import('./test-print-structure.js').TestPrintMarks|null>,
 *   names: (i: 0|1) => Promise<Set<string>>}} testPrint What draws the test print of an overlay or
 *   page segment of the left (0) or right file, and the names of the overlays that draw nothing else.
 * @returns {Promise<(Entry|null)[]>} Entries; null: not there, or it draws nothing but the test
 *   print.
 */
async function resourcePair(left, right, x, y, testPrint) {
  const both = async () => [x ? await groupEntry(left, x.row) : null, y ? await groupEntry(right, y.row) : null];
  const [e, f] = await both();
  if (e && f && e.hash === f.hash) return [e, f];
  const { object } = x ?? y;
  if (object === BFM && x && y) {
    // A form definition can put such overlays on pages and sheets.
    const names = [await testPrint.names(0), await testPrint.names(1)];
    if (!names.some((n) => n.size)) return [e, f];
    markBoth(left, right, names.map((n) => ({ rules: new Map(), graphics: new Map(), rows: new Set(), names: n, only: false })));
    return both();
  }
  if (!DRAWN.has(object)) return [e, f];
  const found = [x && await testPrint.marks(0, x.at), y && await testPrint.marks(1, y.at)];
  if (!markBoth(left, right, found)) return [e, f];
  // Beside one that draws more, one with the test print only is an empty one.
  if (![x, y].every((r, i) => !r || found[i]?.only)) return both();
  // Of two with the test print only the NOPs count.
  return x && y ? [await restEntry(left, x.row), await restEntry(right, y.row)] : [null, null];
}

/**
 * Compares the inline resources: matched by object type and name, each listed once (FR-044).
 * @param {Side} left Left file.
 * @param {Side} right Right file.
 * @param {StepFile['resourceTestPrint'][]} asked Finds what draws the test print of a resource.
 * @returns {Promise<{differences: Difference[], more: number}>} Differences.
 */
async function compareResources(left, right, asked) {
  const step = new Step(left, right, 'resource');
  const [{ resources: a, loose: looseA, groups: groupsA }, { resources: b, loose: looseB, groups: groupsB }] = [await inlineResources(left), await inlineResources(right)];
  const known = [new Map(), new Map()];
  const testPrint = {
    marks: async (i, row) => {
      if (!known[i].has(row)) known[i].set(row, await asked[i]?.(row) ?? null);
      return known[i].get(row);
    },
    names: async (i) => {
      const names = new Set();
      for (const list of [a, b][i].values()) for (const { object, name, at } of list) if (object === BMO && (await testPrint.marks(i, at))?.only) names.add(name);
      return names;
    },
  };
  // The groups themselves in their order. One that only one file has shows by its resources.
  for (let i = 0; i < Math.min(groupsA.length, groupsB.length); i++) await step.entry(groupsA[i], groupsB[i]);
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const [p, q] = [a.get(key) ?? [], b.get(key) ?? []];
    for (let i = 0; i < Math.max(p.length, q.length); i++) {
      const [x, y] = [p[i], q[i]];
      markBoth(left, right);
      const [e, f] = await resourcePair(left, right, x, y, testPrint);
      if (e?.hash === f?.hash) continue;
      const { object, name } = x ?? y;
      const inner = new Step(left, right, 'content');
      let parts = [];
      let kind = 'resource';
      if (e && f) {
        if (e.begin && f.begin) await inner.lists([e.begin], [f.begin]);
        const same = e.children.length === f.children.length && e.children.every((c, k) => contentOf(c) === contentOf(f.children[k]));
        if (same || DETAILED.has(object)) await inner.lists(e.children, f.children);
        parts = inner.differences.flatMap(asParts);
        if (!same && !DETAILED.has(object)) {
          const size = (s, row) => {
            const end = s.endOf(row);
            return String(s.index.offset[end] + s.index.length[end] - s.index.offset[row]);
          };
          parts.push({ key: 'content', left: size(left, x.row), right: size(right, y.row) });
        }
        // Only the End fields differ: nothing the resource is used for.
        if (!parts.length) continue;
        // Changed content of the other resources is a part, not a difference inside.
        if ((same || DETAILED.has(object)) && inner.differences.length && inner.differences.every((d) => d.kind === 'encoding')) kind = 'encoding';
      }
      await step.add(e, f, { kind, parts });
      const added = step.differences.at(-1);
      const type = lookupField(object);
      if (!step.more) Object.assign(added, { idHex: object.toString(16).toUpperCase(), fieldKind: fieldKind(object), shortName: type?.shortName ?? null, fullName: type?.fullName ?? null, label: name, moreParts: added.moreParts + inner.more + inner.differences.reduce((n, d) => n + d.moreParts, 0) });
    }
  }
  markBoth(left, right);
  await step.lists(looseA, looseB);
  return { differences: step.differences, more: step.more };
}

/**
 * A difference inside a resource as parts of the difference of the resource.
 * @param {Difference} d Difference.
 * @returns {import('./field-compare.js').Part[]} Parts.
 */
function asParts(d) {
  const title = [d.shortName ?? d.idHex, d.label].filter(Boolean).join(' ');
  if (!d.parts.length) return [{ name: title, left: d.change === 'added' ? null : true, right: d.change === 'removed' ? null : true }];
  return d.parts.map(({ isName, ...p }) => ({ ...p, name: p.name ? `${title} · ${p.name}` : title }));
}

/**
 * @typedef {object} StepFile
 * @property {object} file File record.
 * @property {string|null} tle Code page chosen for TLEs.
 * @property {string|null} nop Code page chosen for NOPs.
 * @property {(page: number) => Promise<import('./test-print-structure.js').TestPrintMarks|null>} [testPrint]
 *   Finds what draws the test print of a page, which is left out (FR-047); asked for differing pages only.
 * @property {(row: number) => Promise<import('./test-print-structure.js').TestPrintMarks|null>} [resourceTestPrint]
 *   The same for an inline overlay or page segment, by the row of its Begin field.
 */

/**
 * Compares one step of two files.
 * @param {StepFile} a Left file.
 * @param {StepFile} b Right file.
 * @param {{resources: true}|{from: {left: number, right: number}, to: {left: number, right: number}, open?: OpenPair[]}} what
 *   The resources; or what follows the page pair `from` (page numbers, 0 for the start of the
 *   file) up to and including the page pair `to` (0 for the end of the file), with `open` of the
 *   step before.
 * @returns {Promise<{differences: Difference[], more: number, page: {differences: Difference[], more: number}|null, open?: OpenPair[]}>}
 *   Differences outside the page pair (or of the resources), those inside, and how many were left
 *   out; `open` for the next step.
 */
export async function compareStructureStep(a, b, what) {
  const left = new Side(a.file, a.tle, a.nop);
  const right = new Side(b.file, b.tle, b.nop);
  if (what.resources) return { ...await compareResources(left, right, [a.resourceTestPrint, b.resourceTestPrint]), page: null };
  const lastRow = (side, to) => (to ? side.index.pages[to - 1] - 1 : side.index.count - 1);
  const stretch = (side, from, to) => {
    const rows = [from ? side.endOf(side.index.pages[from - 1]) + 1 : 0, lastRow(side, to)];
    side.expect(...rows);
    return entries(side, ...rows);
  };
  const pageOf = (side, page) => {
    const row = side.index.pages[page - 1];
    side.expect(row, side.endOf(row));
    return groupEntry(side, row);
  };
  const outside = new Step(left, right, 'document');
  await outside.stretch(await stretch(left, what.from.left, what.to.left), await stretch(right, what.from.right, what.to.right), what.open ?? []);
  let page = null;
  if (what.to.left && what.to.right) {
    const inside = new Step(left, right, 'content');
    let [p, q] = [await pageOf(left, what.to.left), await pageOf(right, what.to.right)];
    if (p.hash !== q.hash) {
      const found = [await a.testPrint?.(what.to.left), await b.testPrint?.(what.to.right)];
      if (markBoth(left, right, found)) [p, q] = [await pageOf(left, what.to.left), await pageOf(right, what.to.right)];
    }
    await inside.lists([p], [q]);
    page = { differences: inside.differences, more: inside.more };
  }
  return { differences: outside.differences, more: outside.more, page, open: outside.openAfter(lastRow(left, what.to.left), lastRow(right, what.to.right)) };
}
