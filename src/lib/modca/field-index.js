/**
 * Structured field index: a compact table of every structured field in one file.
 *
 * Large print files contain millions of structured fields. Instead of keeping one object per
 * field, the index stores each property in a typed array column (research R3), about 30 bytes
 * per field. It also pairs Begin and End fields (e.g. Begin Page … End Page), so that every
 * field knows the group it belongs to, and remembers where pages start.
 *
 * Begin fields have identifiers D3A8xx and their End fields D3A9xx with the same last byte
 * (MO:DCA Reference, AFPC-0004, "Structured Field Identifier": type codes X'A8' Begin and
 * X'A9' End).
 */

import { scanFields, idToHex } from './reader.js';

/** Type byte (middle byte of the identifier) of Begin fields. */
const TYPE_BEGIN = 0xa8;
/** Type byte of End fields. */
const TYPE_END = 0xa9;
/** Begin Page identifier. */
const BEGIN_PAGE = 0xd3a8af;

/**
 * Tells whether an identifier is a Begin field.
 * @param {number} id Field identifier.
 * @returns {boolean} True for D3A8xx.
 */
export function isBegin(id) {
  return (id >> 16) === 0xd3 && ((id >> 8) & 0xff) === TYPE_BEGIN;
}

/**
 * Tells whether an identifier is an End field.
 * @param {number} id Field identifier.
 * @returns {boolean} True for D3A9xx.
 */
export function isEnd(id) {
  return (id >> 16) === 0xd3 && ((id >> 8) & 0xff) === TYPE_END;
}

/**
 * Compact, growable table of structured fields with Begin/End pairing.
 */
export class FieldIndex {
  /**
   * Creates an empty index.
   * @param {number} [capacity] Initial number of rows to reserve.
   */
  constructor(capacity = 1024) {
    this.count = 0;
    this.capacity = 0;
    /** Byte offset of each field's X'5A'. */ this.offset = new Float64Array(0);
    /** Total length including X'5A' (32768 when valid, up to 65536 for an over-long field). */ this.length = new Uint32Array(0);
    /** 3-byte identifier. */ this.id = new Uint32Array(0);
    /** Row of the enclosing Begin field, −1 at top level. */ this.parent = new Int32Array(0);
    /** Flag byte of the introducer. */ this.flags = new Uint8Array(0);
    /** Bytes from X'5A' to the data (introducer plus extension). */ this.header = new Uint16Array(0);
    /** Number of data bytes. */ this.dataLength = new Uint16Array(0);
    /** For Begin fields: row of the matching End field, −1 if missing. */ this.end = new Int32Array(0);
    /** Rows of all Begin Page fields, in file order. */ this.pages = [];
    /** Offset where reading stopped early, or null. */ this.truncatedAt = null;
    /** Why reading stopped early, or null. */ this.truncatedReason = null;
    /** Fields longer than the MO:DCA limit (SFLength over 32,767; read anyway) and the first one's offset. */
    this.overlong = { count: 0, firstAt: null };
    /** Separators found between fields. */ this.recordFormat = 'plain';
    /** End fields without a matching Begin, and Begins closed by a mismatching End. */
    this.pairingProblems = [];
    this.#grow(capacity);
  }

  /**
   * Enlarges all columns.
   * @param {number} min Minimum capacity needed.
   * @returns {void}
   */
  #grow(min) {
    const next = Math.max(min, this.capacity * 2, 1024);
    const copy = (Type, old) => {
      const arr = new Type(next);
      arr.set(old.subarray(0, this.count));
      return arr;
    };
    this.offset = copy(Float64Array, this.offset);
    this.length = copy(Uint32Array, this.length);
    this.id = copy(Uint32Array, this.id);
    this.parent = copy(Int32Array, this.parent);
    this.flags = copy(Uint8Array, this.flags);
    this.header = copy(Uint16Array, this.header);
    this.dataLength = copy(Uint16Array, this.dataLength);
    this.end = copy(Int32Array, this.end);
    this.capacity = next;
  }

  /**
   * Appends one field (in file order).
   * @param {import('./reader.js').FieldRecord} field Field from the reader.
   * @param {number} parent Row of the enclosing Begin field, or −1.
   * @param {boolean} [continuation] A later segment of a segmented Begin field (no new page).
   * @returns {number} The new row number.
   */
  add(field, parent, continuation = false) {
    if (this.count === this.capacity) this.#grow(this.count + 1);
    const row = this.count++;
    this.offset[row] = field.offset;
    this.length[row] = field.length;
    this.id[row] = field.id;
    this.parent[row] = parent;
    this.flags[row] = field.flags;
    this.header[row] = field.dataOffset - field.offset;
    this.dataLength[row] = field.dataLength;
    this.end[row] = -1;
    // Pages of documents kept in a resource group (for Include Page, T280) are no pages of the
    // file's own page sequence.
    if (field.id === BEGIN_PAGE && !continuation && !this.#inResourceGroup(parent)) this.pages.push(row);
    return row;
  }

  /**
   * Tells whether a row lies inside a Begin Resource Group.
   * @param {number} row Row (−1 for the top level).
   * @returns {boolean} True when a resource group encloses it.
   */
  #inResourceGroup(row) {
    for (let r = row; r >= 0; r = this.parent[r]) if (this.id[r] === 0xd3a8c6) return true;
    return false;
  }

  /**
   * Returns one row as a plain object.
   * @param {number} row Row number.
   * @returns {{index: number, offset: number, length: number, id: number, idHex: string,
   *   parent: number, flags: number, dataOffset: number, dataLength: number, end: number}}
   *   The field's position and identifier.
   */
  get(row) {
    if (!Number.isInteger(row) || row < 0 || row >= this.count) throw new RangeError(`no field ${row}`);
    return {
      index: row,
      offset: this.offset[row],
      length: this.length[row],
      id: this.id[row],
      idHex: idToHex(this.id[row]),
      parent: this.parent[row],
      flags: this.flags[row],
      dataOffset: this.offset[row] + this.header[row],
      dataLength: this.dataLength[row],
      end: this.end[row],
    };
  }

  /**
   * Finds the field that contains a byte offset.
   * @param {number} offset Byte offset in the file.
   * @returns {number|null} Row number, or null if no field covers the offset.
   */
  findAtOffset(offset) {
    let lo = 0;
    let hi = this.count - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.offset[mid] <= offset) lo = mid + 1;
      else hi = mid - 1;
    }
    if (hi < 0) return null;
    return offset < this.offset[hi] + this.length[hi] ? hi : null;
  }

  /**
   * Lists the rows whose parent is the given row (direct children).
   * @param {number} parentRow Parent row, or −1 for the top level.
   * @returns {number[]} Child rows in file order.
   */
  children(parentRow) {
    const out = [];
    const start = parentRow < 0 ? 0 : parentRow + 1;
    const stop = parentRow < 0 ? this.count : (this.end[parentRow] >= 0 ? this.end[parentRow] + 1 : this.count);
    for (let r = start; r < stop; r++) if (this.parent[r] === parentRow) out.push(r);
    return out;
  }
}

/**
 * Reads a whole file and builds its structured field index.
 * @param {import('../io/byte-source.js').ByteSource} source File to index.
 * @param {{windowSize?: number, onProgress?: (done: number, total: number) => void}} [options]
 *   Reader options.
 * @returns {Promise<FieldIndex>} The index, including truncation and pairing information.
 */
export async function buildFieldIndex(source, options = {}) {
  const index = new FieldIndex();
  const stack = [];
  // A Begin field with the segmentation flag continues in the next field(s) with the same
  // identifier (MO:DCA "Structured Field Segmentation"): those are one logical Begin field. Its
  // later segments are kept as children of its first one, not as new (nested) Begins, and a
  // segmented Begin Page counts as one page (test report 4 findings 1 and 2).
  let segmentOf = -1;
  // A segmented End field: its later segments follow it as fields of the same parent, and the
  // group ends with its last segment (code review on 2.0.5 F-08).
  let endOf = -1;
  const summary = await scanFields(source, (field) => {
    if (segmentOf >= 0 && field.id === index.id[segmentOf]) {
      index.add(field, segmentOf, true);
      if (!(field.flags & 0x20)) segmentOf = -1;
      return;
    }
    segmentOf = -1;
    if (endOf >= 0 && field.id === index.id[index.end[endOf]]) {
      index.end[endOf] = index.add(field, index.parent[endOf]);
      if (!(field.flags & 0x20)) endOf = -1;
      return;
    }
    endOf = -1;
    const top = stack.length ? stack[stack.length - 1] : -1;
    if (isEnd(field.id)) {
      const category = field.id & 0xff;
      let depth = stack.length - 1;
      while (depth >= 0 && (index.id[stack[depth]] & 0xff) !== category) depth--;
      if (depth < 0) {
        index.add(field, top);
        index.pairingProblems.push({ row: index.count - 1, problem: 'endWithoutBegin' });
        return;
      }
      for (let d = stack.length - 1; d > depth; d--) {
        index.pairingProblems.push({ row: stack[d], problem: 'notClosed' });
      }
      const begin = stack[depth];
      stack.length = depth;
      const row = index.add(field, index.parent[begin]);
      index.end[begin] = row;
      if (field.flags & 0x20) endOf = begin;
      return;
    }
    const row = index.add(field, top);
    if (isBegin(field.id)) {
      stack.push(row);
      if (field.flags & 0x20) segmentOf = row;
    }
  }, options);
  for (const row of stack) index.pairingProblems.push({ row, problem: 'notClosed' });
  index.truncatedAt = summary.truncatedAt;
  index.truncatedReason = summary.truncatedReason;
  index.overlong = summary.overlong;
  index.recordFormat = summary.recordFormat;
  return index;
}

/**
 * The last segment of a segmented field: of a Begin field its first children with the same
 * identifier (see buildFieldIndex), of any other field the fields with its identifier that
 * follow it under the same parent (MO:DCA "Structured Field Segmentation"; test report on
 * 3.0.0-beta.12 F-02). An unsegmented field is its own last segment.
 * @param {FieldIndex} index Field index.
 * @param {number} row Row of a field (the first segment).
 * @returns {number} Row of its last segment.
 */
export function lastSegment(index, row) {
  const own = isBegin(index.id[row]) ? row : index.parent[row];
  let r = row;
  while ((index.flags[r] & 0x20) && r + 1 < index.count && index.parent[r + 1] === own && index.id[r + 1] === index.id[row]) r++;
  return r;
}

/**
 * The first segment of a field: for a later segment of a segmented Begin field its first one,
 * else the field itself.
 * @param {FieldIndex} index Field index.
 * @param {number} row Row.
 * @returns {number} Row of the first segment.
 */
export function firstSegment(index, row) {
  const p = index.parent[row];
  if (p < 0 || index.id[p] !== index.id[row] || !isBegin(index.id[row]) || !(index.flags[p] & 0x20)) return row;
  // Only inside the parent's unbroken run of segments: a nested Begin of the same kind after
  // the run (an inner page group) is a field of its own (test report 5 finding 1).
  for (let r = p + 1; r <= row; r++) {
    if (index.parent[r] !== p || index.id[r] !== index.id[p] || !(index.flags[r - 1] & 0x20)) return row;
  }
  return p;
}
