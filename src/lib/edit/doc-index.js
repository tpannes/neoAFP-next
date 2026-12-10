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
 * Which document an index belongs to: the enclosing BDT for an index inside a document;
 * otherwise the document named by the BDI's Fully Qualified Name type X'83', else a document
 * with the BDI's name (as written by ACIF, the index precedes the document), else the next
 * document after the index. Each IEL is matched to the next Begin Page (FQN X'87') or Begin
 * Named Page Group (FQN X'0D') of that name, since the IELs are in the order of the indexed
 * Begin fields (MO:DCA "Index Elements").
 */

import { copyLayout } from './assemble.js';
import { fieldData } from '../modca/access.js';

const BDT = 0xd3a8a8;
const BDI = 0xd3a8a7;
const IEL = 0xd3b2a7;
const BPG = 0xd3a8af;
const BNG = 0xd3a8ad;

/** FQN types: indexed page, indexed page group, the indexed document of a BDI. */
const FQN_PAGE = 0x87;
const FQN_GROUP = 0x0d;
const FQN_DOCUMENT = 0x83;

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
 * A name without trailing blanks (X'40') and zeros.
 * @param {Uint8Array} d Name bytes.
 * @returns {string} The bytes as hex, for comparing.
 */
function nameKey(d) {
  let n = d.length;
  while (n > 0 && (d[n - 1] === 0x40 || d[n - 1] === 0x00)) n--;
  return Array.from(d.subarray(0, n), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The Fully Qualified Name of one type in triplet data (character names only, FQNFmt X'00').
 * @param {Uint8Array} d Field data.
 * @param {{id: number, at: number, length: number}[]} list Its triplets.
 * @param {number} type FQN type.
 * @returns {Uint8Array|null} The name bytes.
 */
function fqn(d, list, type) {
  const t = list.find((x) => x.id === 0x02 && x.length > 4 && d[x.at + 2] === type && d[x.at + 3] === 0x00);
  return t ? d.subarray(t.at + 4, t.at + t.length) : null;
}

/**
 * The names a Begin field goes by: its 8-byte token name and a Fully Qualified Name type X'01'.
 * @param {Uint8Array} d Begin field data.
 * @returns {Set<string>} Name keys.
 */
function beginNames(d) {
  const names = new Set();
  if (d.length >= 8) names.add(nameKey(d.subarray(0, 8)));
  const full = fqn(d, tripletsAt(d.subarray(8)).map((t) => ({ ...t, at: t.at + 8 })), 0x01);
  if (full) names.add(nameKey(full));
  return names;
}

/**
 * Decodes an EBCDIC name for the report (code page 500 letters, digits and common signs).
 * @param {Uint8Array} d Name bytes.
 * @returns {string} The name, trimmed.
 */
function displayName(d) {
  const table = { 0x40: ' ', 0x4b: '.', 0x60: '-', 0x6d: '_', 0x61: '/' };
  let s = '';
  for (const b of d) {
    if (b >= 0xc1 && b <= 0xc9) s += String.fromCharCode(65 + b - 0xc1);
    else if (b >= 0xd1 && b <= 0xd9) s += String.fromCharCode(74 + b - 0xd1);
    else if (b >= 0xe2 && b <= 0xe9) s += String.fromCharCode(83 + b - 0xe2);
    else if (b >= 0x81 && b <= 0x89) s += String.fromCharCode(97 + b - 0x81);
    else if (b >= 0x91 && b <= 0x99) s += String.fromCharCode(106 + b - 0x91);
    else if (b >= 0xa2 && b <= 0xa9) s += String.fromCharCode(115 + b - 0xa2);
    else if (b >= 0xf0 && b <= 0xf9) s += String.fromCharCode(48 + b - 0xf0);
    else s += table[b] ?? '?';
  }
  return s.trim();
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
 * The BDT row a document index belongs to.
 * @param {object} file File record.
 * @param {number} bdi Row of the Begin Document Index.
 * @returns {Promise<number>} BDT row, or −1.
 */
async function documentOf(file, bdi) {
  const { index } = file;
  for (let p = index.parent[bdi]; p >= 0; p = index.parent[p]) if (index.id[p] === BDT) return p;
  const documents = [];
  for (let r = 0; r < index.count; r++) if (index.id[r] === BDT && index.parent[r] < 0) documents.push(r);
  const d = await fieldData(file, bdi);
  const named = fqn(d, tripletsAt(d.subarray(Math.min(8, d.length))).map((t) => ({ ...t, at: t.at + 8 })), FQN_DOCUMENT);
  const wanted = named ? nameKey(named) : d.length >= 8 ? nameKey(d.subarray(0, 8)) : null;
  if (wanted !== null) {
    const byName = [];
    for (const r of documents) if (beginNames(await fieldData(file, r)).has(wanted)) byName.push(r);
    const after = byName.find((r) => r > bdi);
    if (after !== undefined || byName.length) return after ?? byName[0];
    if (named) return -1;
  }
  return documents.find((r) => r > bdi) ?? -1;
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
    const bdt = await documentOf(file, bdi);
    if (bdt < 0) {
      kept.push({ row: bdi, name: '', reason: 'noDocument' });
      continue;
    }
    // Indexed Begin fields of the document, in file order; their names are read when needed.
    const docEnd = index.end[bdt] >= 0 ? index.end[bdt] : index.count;
    const candidates = [];
    for (let r = bdt + 1; r < docEnd; r++) if (index.id[r] === BPG || index.id[r] === BNG) candidates.push(r);
    const names = new Map();
    const namesOf = async (r) => {
      if (!names.has(r)) names.set(r, beginNames(await fieldData(file, r)));
      return names.get(r);
    };
    let next = 0;

    for (const row of iels) {
      const d = await fieldData(file, row);
      const list = tripletsAt(d);
      const pageName = fqn(d, list, FQN_PAGE);
      const groupName = pageName ? null : fqn(d, list, FQN_GROUP);
      const objectName = pageName ?? groupName;
      const name = objectName ? displayName(objectName) : '';
      const positions = list.filter((t) => POSITION_TRIPLETS.includes(t.id) && (t.length === 6 || t.length === 10));
      if (!positions.length) continue;
      if (positions.some((t) => t.length === 6 && OUTSIDE_MARK.has(t.id) && readValue(d, t.at, 6) === 0xffffffff)) continue;

      // The object: the next Begin field of the right kind with that name.
      let begin = -1;
      if (objectName) {
        const kind = pageName ? BPG : BNG;
        const key = nameKey(objectName);
        for (let i = next; i < candidates.length; i++) {
          if (index.id[candidates[i]] === kind && (await namesOf(candidates[i])).has(key)) {
            begin = candidates[i];
            next = i + 1;
            break;
          }
        }
      }
      const end = begin >= 0 ? index.end[begin] : -1;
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
  return { updates, kept };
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
