/**
 * Document index rewrite for the edited copy (feature 002-afp-editor, FR-006a, task T093,
 * research E11; maintainer decision 2026-12-10).
 *
 * A document index (Begin Document Index … End Document Index, MO:DCA "Document Indexing")
 * holds one Index Element (IEL) per indexed page or page group. An IEL locates its object with
 * these triplets, all counted from the document's Begin Document (BDT), whose first byte is
 * offset 0 and which is structured field 0:
 *   - X'2D' Object Byte Offset: bytes to the X'5A' of the Begin Page / Begin Named Page Group;
 *   - X'57' Object Byte Extent: bytes from that X'5A' to the last byte of the End field;
 *   - X'58' Object Structured Field Offset: structured fields before the Begin field;
 *   - X'59' Object Structured Field Extent: structured fields from Begin to End.
 * Each is 4 bytes (Tlength 6) or 8 bytes (Tlength 10: low-order 4 bytes first). In the 4-byte
 * form, X'FFFFFFFF' in X'2D' or X'58' means "outside the document".
 *
 * An edit that changes the length or number of fields before or inside an indexed object
 * leaves these values wrong. For every IEL whose values match the original file, the copy gets
 * an IEL with the copy's values in the same triplet lengths, so the IEL keeps its length and
 * nothing else moves. An IEL that does not match the original (already wrong), whose object is
 * not found, or whose new value does not fit, is kept byte for byte and reported.
 *
 * Which document an index belongs to and which object an IEL names: modca/index-target.js
 * (also documents in a print file, BDT names replaced by FQN type X'01'). An IEL is matched by
 * its byte offset when that points at a Begin Page or Begin Named Page Group of its kind and
 * name, else to the next object of its name (IELs are in the order of the indexed Begin fields,
 * MO:DCA "Index Elements"); the object name on an IEL is optional (test report finding 8).
 */

import { copyLayout } from './assemble.js';
import { fieldData } from '../modca/access.js';
import { segmentedData } from '../meta/owner.js';
import { documentOfIndex, findIndexed, fqnText, objectEnd } from '../modca/index-target.js';
import { parseTriplets } from '../modca/registry/triplets.js';

const BDI = 0xd3a8a7;
const IEL = 0xd3b2a7;
const TLE = 0xd3a090;
const BPG = 0xd3a8af;
const BNG = 0xd3a8ad;

/** FQN types: indexed page, indexed page group. */
const FQN_PAGE = 0x87;
const FQN_GROUP = 0x0d;

/** The position triplets, in the order the report lists them. */
const POSITION_TRIPLETS = [0x2d, 0x57, 0x58, 0x59];
/** Triplets whose 4-byte X'FFFFFFFF' means "outside the document". */
const OUTSIDE_MARK = new Set([0x2d, 0x58]);
const TWO_32 = 2 ** 32;

/**
 * @typedef {object} IndexUpdate
 * @property {number} row Field row of the IEL.
 * @property {Uint8Array} bytes The IEL for the copy (X'5A' included, same length).
 * @property {{triplet: number, before: number, after: number}[]} values Changed values.
 */

/**
 * @typedef {object} KeptEntry
 * @property {number} row Field row of the IEL (or of the BDI when its document is not found).
 * @property {string} name Name of the indexed page or page group ('' if it has none).
 * @property {'mismatch'|'notFound'|'noDocument'|'tooLarge'|'removed'} reason Why it is kept:
 *   its values do not match the original, its object is not in the document, the index's
 *   document is not in the file, a new value does not fit the triplet, or its object is removed.
 */

/**
 * Triplets of a field's data with their positions (Triplet Extenders are not followed).
 * @param {Uint8Array} d Field data.
 * @returns {{id: number, at: number, length: number}[]} Triplets; `at` is the Tlength byte.
 */
function tripletsAt(d) {
  const out = [];
  for (let at = 0; at + 2 <= d.length; ) {
    const length = d[at];
    if (length < 2 || at + length > d.length) break;
    out.push({ id: d[at + 1], at, length });
    at += length;
  }
  return out;
}

/**
 * Reads a 4- or 8-byte position value of a triplet.
 * @param {Uint8Array} d Data.
 * @param {number} at Tlength byte of the triplet.
 * @param {number} length Tlength (6 or 10).
 * @returns {number} The value.
 */
function readValue(d, at, length) {
  const word = (p) => ((d[p] << 24) >>> 0) + (d[p + 1] << 16) + (d[p + 2] << 8) + d[p + 3];
  return word(at + 2) + (length === 10 ? word(at + 6) * TWO_32 : 0);
}

/**
 * Writes a 4- or 8-byte position value into a triplet.
 * @param {Uint8Array} d Bytes.
 * @param {number} at Tlength byte of the triplet.
 * @param {number} length Tlength (6 or 10).
 * @param {number} value The value.
 * @returns {void}
 */
function writeValue(d, at, length, value) {
  const put = (p, w) => {
    d[p] = (w >>> 24) & 0xff;
    d[p + 1] = (w >>> 16) & 0xff;
    d[p + 2] = (w >>> 8) & 0xff;
    d[p + 3] = w & 0xff;
  };
  put(at + 2, value % TWO_32);
  if (length === 10) put(at + 6, Math.floor(value / TWO_32));
}

/**
 * Plans the document index entries of the copy.
 * @param {object} file File record (`index`, `byteSource`).
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded changes.
 * @returns {Promise<{updates: IndexUpdate[], kept: KeptEntry[]}>} IELs to write into the copy
 *   and IELs kept unchanged that the copy may no longer satisfy.
 */
export async function planIndexUpdates(file, state) {
  const { index, byteSource: source } = file;
  const updates = [];
  const kept = [];
  if (!state.rows.size && !state.inserts.size) return { updates, kept };
  const indexes = [];
  for (let r = 0; r < index.count; r++) if (index.id[r] === BDI) indexes.push(r);
  if (!indexes.length) return { updates, kept };
  const layout = await copyLayout(file, state);

  for (const bdi of indexes) {
    const last = index.end[bdi] >= 0 ? index.end[bdi] : index.count;
    const iels = [];
    for (let r = bdi + 1; r < last; r++) if (index.id[r] === IEL && index.parent[r] === bdi) iels.push(r);
    if (!iels.length) continue;
    const bdt = await documentOfIndex(file, bdi);
    if (bdt < 0) {
      kept.push({ row: bdi, name: '', reason: 'noDocument' });
      continue;
    }
    let next = 0;

    for (const row of iels) {
      const d = await fieldData(file, row);
      const list = tripletsAt(d);
      // The object's name as text in the IEL's encoding (test report 4 findings 3, 5).
      const named = await fqnText(file, row, parseTriplets(d), [FQN_PAGE, FQN_GROUP]);
      const name = named?.text ?? '';
      const positions = list.filter((t) => POSITION_TRIPLETS.includes(t.id) && (t.length === 6 || t.length === 10));
      if (!positions.length) continue;
      if (positions.some((t) => t.length === 6 && OUTSIDE_MARK.has(t.id) && readValue(d, t.at, 6) === 0xffffffff)) continue;

      // The object: by its byte offset when that points at a Begin field of the right kind and
      // name, else the next one of that kind and name (the name is optional on an IEL).
      const offsetTriplet = positions.find((t) => t.id === 0x2d);
      const found = await findIndexed(file, bdt, {
        kind: named?.type === FQN_PAGE ? BPG : named?.type === FQN_GROUP ? BNG : 0,
        name: named?.text ?? null,
        byteOffset: offsetTriplet ? readValue(d, offsetTriplet.at, offsetTriplet.length) : null,
      }, next);
      const begin = found ? found.row : -1;
      if (found) next = found.position + 1;
      // An Include Page has no End field: it is its own extent (one field).
      const end = begin < 0 ? -1 : objectEnd(file, begin);
      if (end < 0) {
        kept.push({ row, name, reason: 'notFound' });
        continue;
      }

      const original = {
        0x2d: index.offset[begin] - index.offset[bdt],
        0x57: index.offset[end] + index.length[end] - index.offset[begin],
        0x58: begin - bdt,
        0x59: end - begin + 1,
      };
      if (positions.some((t) => readValue(d, t.at, t.length) !== original[t.id])) {
        kept.push({ row, name, reason: 'mismatch' });
        continue;
      }
      if (layout.removed(bdt) || layout.removed(begin) || layout.removed(end) || state.rows.has(row)) {
        kept.push({ row, name, reason: 'removed' });
        continue;
      }
      const copy = {
        0x2d: layout.start(begin) - layout.start(bdt),
        0x57: layout.start(end) + layout.length(end) - layout.start(begin),
        0x58: layout.ordinal(begin) - layout.ordinal(bdt),
        0x59: layout.ordinal(end) - layout.ordinal(begin) + 1,
      };
      const values = positions
        .filter((t) => copy[t.id] !== original[t.id])
        .map((t) => ({ triplet: t.id, before: original[t.id], after: copy[t.id], t }));
      if (!values.length) continue;
      const fits = values.every(({ t, after }) => t.length === 10 || after <= (OUTSIDE_MARK.has(t.id) ? 0xfffffffe : 0xffffffff));
      if (!fits) {
        kept.push({ row, name, reason: 'tooLarge' });
        continue;
      }
      const bytes = await source.read(index.offset[row], index.length[row]);
      const out = new Uint8Array(bytes);
      for (const { t, after } of values) writeValue(out, index.header[row] + t.at, t.length, after);
      updates.push({ row, bytes: out, values: values.map(({ triplet, before, after }) => ({ triplet, before, after })) });
    }
  }
  // An IEL (or a whole index) that leaves the copy with its page, group or document (removal,
  // 3.0): nothing to report about it.
  return { updates, kept: kept.filter((k) => state.rows.get(k.row)?.op !== 'remove') };
}

/**
 * The folded changes with the rewritten IELs added (they replace their fields in the copy).
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded changes.
 * @param {IndexUpdate[]} updates From planIndexUpdates.
 * @returns {{rows: Map<number, object>, inserts: Map<number, object[]>}} New state; the
 *   session's own state is not changed.
 */
export function withIndexUpdates(state, updates) {
  if (!updates.length) return state;
  const rows = new Map(state.rows);
  for (const u of updates) rows.set(u.row, { op: 'replace', bytes: u.bytes, keepGap: true });
  return { rows, inserts: state.inserts };
}

/**
 * The page or page group each Index Element of the file's document indexes names, matched as
 * planIndexUpdates does (by byte offset where that points at the right Begin field, else the next
 * object of that kind and name), and the index TLEs of one: those naming it (FQN X'87' or X'0D')
 * and those that take the reference of the Index Element before them. For removing
 * pages and page groups (FR-030, FR-032, task T043): their entries leave the index. An entry
 * marked outside the document (X'FFFFFFFF') names no object here, and one whose byte offset
 * points elsewhere than the object its name finds is left alone (re-review on 3.0.0-beta.12,
 * 04): the copy's index check reports it.
 * @param {object} file File record.
 * @returns {Promise<{row: number, begin: number}[]>} Index row (IEL or TLE) and the Begin row of
 *   its object; entries whose object is not found are left out.
 */
export async function indexTargets(file) {
  const { index } = file;
  const out = [];
  for (let bdi = 0; bdi < index.count; bdi++) {
    if (index.id[bdi] !== BDI) continue;
    const last = index.end[bdi] >= 0 ? index.end[bdi] : index.count;
    const bdt = await documentOfIndex(file, bdi);
    if (bdt < 0) continue;
    let next = 0;
    let lastIel = 0;
    // The Index Element before a TLE, as the TLE table reads it (meta/tle.js collectTles).
    let iel = null;
    for (let row = bdi + 1; row < last; row++) {
      if ((index.id[row] !== IEL && index.id[row] !== TLE) || index.parent[row] !== bdi) continue;
      // A field over several segments is read as one, from its first (test report on
      // 3.0.0-beta.18 F-10).
      if (row > 0 && index.id[row - 1] === index.id[row] && index.flags[row - 1] & 0x20) continue;
      const d = await segmentedData(file, row);
      const named = await fqnText(file, row, parseTriplets(d), [FQN_PAGE, FQN_GROUP]);
      if (index.id[row] === TLE) {
        // A TLE without a reference takes that of the IEL before it (MO:DCA TLE), and one naming
        // the same object means the IEL's: it leaves the index exactly when the IEL does, so it
        // never passes to another IEL, and stays with an object outside the document (test
        // report on 3.0.0-beta.19, 01 and 02).
        const same = iel && (!named || (named.type === iel.type && named.text !== null && named.text === iel.text));
        if (same && iel.begin >= 0) {
          out.push({ row, begin: iel.begin });
          continue;
        }
        if (!named || (same && iel.outside)) continue;
        // Another object by its name: searched from the IEL before it, else from the start (it
        // may follow later IELs, F-10).
        const ref = { kind: named.type === FQN_PAGE ? BPG : BNG, name: named.text, byteOffset: null };
        const found = await findIndexed(file, bdt, ref, lastIel) ?? (lastIel ? await findIndexed(file, bdt, ref, 0) : null);
        if (found) out.push({ row, begin: found.row });
        continue;
      }
      const offsetTriplet = tripletsAt(d).find((t) => t.id === 0x2d && (t.length === 6 || t.length === 10));
      const byteOffset = offsetTriplet ? readValue(d, offsetTriplet.at, offsetTriplet.length) : null;
      const outside = offsetTriplet?.length === 6 && byteOffset === 0xffffffff;
      iel = { type: named?.type ?? null, text: named?.text ?? null, outside, begin: -1 };
      if (outside) continue;
      const found = await findIndexed(file, bdt, {
        kind: named?.type === FQN_PAGE ? BPG : named?.type === FQN_GROUP ? BNG : 0,
        name: named?.text ?? null,
        byteOffset,
      }, next);
      if (!found) continue;
      next = found.position + 1;
      lastIel = found.position;
      if (byteOffset !== null && index.offset[found.row] !== index.offset[bdt] + byteOffset) continue;
      iel.begin = found.row;
      out.push({ row, begin: found.row });
    }
  }
  return out;
}
