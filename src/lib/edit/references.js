/**
 * References the edited copy may no longer satisfy and that neoAFP does not rewrite (feature
 * 002-afp-editor, FR-006, task T086, research E11). Listed in the save dialog, which can be
 * cancelled. The document index of the file is rewritten (doc-index.js, FR-006a); its entries
 * that stay unchanged are listed by doc-index.js.
 *
 * For the TLE changes of version 2.0:
 *   - AFP Tagging (Metadata Guide for AFP, AFPC-0018): an AFPTag counts structured fields of one
 *     kind (AFPId) from the Metadata Object on and, with Offset, bytes inside one field. A tag is
 *     listed when it counts TLEs and a TLE is added or deleted where it counts, or when it points
 *     to a deleted TLE or into the bytes of a changed one (rewriting: T094, version 3.0);
 *   - Link Logical Elements (MO:DCA "LLE") name their source and target; one that names a
 *     deleted TLE by its Process Element Name (Fully Qualified Name type X'0C') is listed;
 *   - a document index in a separate file (as archive systems such as ACIF write it) cannot be
 *     seen from the file: when the file has no index of its own and the edits move bytes, the
 *     dialog says that such an index no longer matches.
 */

import { copyLayout } from './assemble.js';
import { fieldData } from '../modca/access.js';
import { tagScope } from '../meta/afp-tagging.js';

const TLE = 0xd3a090;
const LLE = 0xd3b490;
const BDI = 0xd3a8a7;
const BOC = 0xd3a892;

/**
 * @typedef {object} Reference
 * @property {'afpTag'|'link'|'separateIndex'} kind What it is.
 * @property {number} [row] Row of the referring field (the Metadata Object, the LLE).
 * @property {number|null} [pageNumber] Page an AFPTag points to, if known.
 * @property {string} [name] Name of the deleted TLE a link names.
 * @property {'count'|'target'|'bytes'} [reason] AFPTag: it counts TLEs, points to a deleted TLE,
 *   or points into the bytes of a changed TLE.
 */

/**
 * The 3-byte identifier of a field's bytes (X'5A' included).
 * @param {Uint8Array} bytes Field.
 * @returns {number} Identifier.
 */
const idOf = (bytes) => (bytes[3] << 16) | (bytes[4] << 8) | bytes[5];

/**
 * Character Fully Qualified Names of one type in a run of triplets.
 * @param {Uint8Array} d Bytes.
 * @param {number} from First triplet.
 * @param {number} to End of the triplets.
 * @param {number} type FQN type.
 * @returns {string[]} Names (hex of the bytes, trailing blanks removed).
 */
function fqnNames(d, from, to, type) {
  const out = [];
  for (let at = from; at + 2 <= to; ) {
    const length = d[at];
    if (length < 2 || at + length > to) break;
    if (d[at + 1] === 0x02 && length > 4 && d[at + 2] === type && d[at + 3] === 0x00) out.push(key(d.subarray(at + 4, at + length)));
    at += length;
  }
  return out;
}

/**
 * A name as hex, trailing blanks (X'40') and zeros removed.
 * @param {Uint8Array} d Name bytes.
 * @returns {string} Key.
 */
function key(d) {
  let n = d.length;
  while (n > 0 && (d[n - 1] === 0x40 || d[n - 1] === 0x00)) n--;
  return Array.from(d.subarray(0, n), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * EBCDIC letters, digits and common signs of a name, for the dialog.
 * @param {string} hex Name key.
 * @returns {string} Readable name.
 */
function readable(hex) {
  const bytes = hex.match(/../g)?.map((h) => parseInt(h, 16)) ?? [];
  const signs = { 0x40: ' ', 0x4b: '.', 0x60: '-', 0x6d: '_', 0x61: '/' };
  return bytes.map((b) => {
    if (b >= 0xc1 && b <= 0xc9) return String.fromCharCode(65 + b - 0xc1);
    if (b >= 0xd1 && b <= 0xd9) return String.fromCharCode(74 + b - 0xd1);
    if (b >= 0xe2 && b <= 0xe9) return String.fromCharCode(83 + b - 0xe2);
    if (b >= 0x81 && b <= 0x89) return String.fromCharCode(97 + b - 0x81);
    if (b >= 0x91 && b <= 0x99) return String.fromCharCode(106 + b - 0x91);
    if (b >= 0xa2 && b <= 0xa9) return String.fromCharCode(115 + b - 0xa2);
    if (b >= 0xf0 && b <= 0xf9) return String.fromCharCode(48 + b - 0xf0);
    return signs[b] ?? '?';
  }).join('').trim();
}

/**
 * AFPTags the TLE changes affect.
 * @param {object} file File record.
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded changes.
 * @param {() => Promise<object[]>} packets Reads the file's XMP packets (metadata.js), of
 *   which the AFP Tagging ones carry `tagging` with resolved targets.
 * @returns {Promise<Reference[]>} One entry per affected tag.
 */
async function taggingRefs(file, state, packets) {
  const { index } = file;
  const removed = new Set();
  const changed = new Set();
  for (const [row, c] of state.rows) {
    if (index.id[row] !== TLE) continue;
    (c.op === 'remove' ? removed : changed).add(row);
  }
  const insertedAfter = [];
  for (const [after, list] of state.inserts) if (list.some((a) => idOf(a.bytes) === TLE)) insertedAfter.push(after);
  if (!removed.size && !changed.size && !insertedAfter.length) return [];
  let hasContainer = false;
  for (let r = 0; r < index.count && !hasContainer; r++) hasContainer = index.id[r] === BOC;
  if (!hasContainer) return [];

  const out = [];
  for (const packet of await packets()) {
    if (!packet.tagging) continue;
    const moRow = packet.index;
    const visit = (nodes) => {
      for (const n of nodes) {
        for (const tag of n.tags) {
          const reason = tagReason(file, moRow, tag, { removed, changed, insertedAfter });
          if (reason) out.push({ kind: 'afpTag', row: moRow, pageNumber: tag.target?.pageNumber ?? null, reason });
        }
        visit(n.children);
      }
    };
    visit(packet.tagging.nodes);
  }
  return out;
}

/**
 * Why a TLE change affects an AFPTag, if it does.
 * @param {object} file File record.
 * @param {number} moRow Row of the Metadata Object.
 * @param {object} tag AFPTag with `target` (afp-tagging.js).
 * @param {{removed: Set<number>, changed: Set<number>, insertedAfter: number[]}} tles Deleted
 *   and changed TLE rows, rows new TLEs follow.
 * @returns {'count'|'target'|'bytes'|null} Reason, or null.
 */
function tagReason(file, moRow, tag, tles) {
  const t = tag.target ?? {};
  const rows = [t.row, t.fromRow, t.toRow].filter((r) => r !== undefined);
  if (rows.some((r) => tles.removed.has(r))) return 'target';
  if (t.row !== undefined && tles.changed.has(t.row)) return 'bytes';
  const countsTles = [tag.begin, tag.end, tag.index].some((x) => x?.id === 'TLE');
  if (!countsTles) return null;
  const range = tagScope(file, moRow, tag.page);
  if (!range) return null;
  // Counting runs from the scope's start to the (last) target: a TLE deleted before it, or a
  // new one placed before it, changes the count. Without a resolved target: the whole scope.
  const last = rows.length ? Math.max(...rows) : range.to + 1;
  if ([...tles.removed].some((r) => r >= range.from && r < last)) return 'count';
  if (tles.insertedAfter.some((r) => r >= range.from - 1 && r < last)) return 'count';
  return null;
}

/**
 * Link Logical Elements that name a deleted TLE by its Process Element Name.
 * @param {object} file File record.
 * @param {{rows: Map<number, object>}} state Folded changes.
 * @returns {Promise<Reference[]>} One entry per LLE and name.
 */
async function linkRefs(file, state) {
  const { index } = file;
  const names = new Set();
  for (const [row, c] of state.rows) {
    if (c.op !== 'remove' || index.id[row] !== TLE) continue;
    const d = await fieldData(file, row);
    for (const n of fqnNames(d, 0, d.length, 0x0c)) names.add(n);
  }
  if (!names.size) return [];
  const out = [];
  for (let row = 0; row < index.count; row++) {
    if (index.id[row] !== LLE) continue;
    const d = await fieldData(file, row);
    // Link type and a reserved byte, then repeating groups: length (2), function, triplets.
    for (let at = 2; at + 3 <= d.length; ) {
      const length = (d[at] << 8) | d[at + 1];
      if (length < 3 || at + length > d.length) break;
      const fn = d[at + 2];
      if (fn === 0x02 || fn === 0x03) {
        for (const n of fqnNames(d, at + 3, at + length, 0x0c)) if (names.has(n)) out.push({ kind: 'link', row, name: readable(n) });
      }
      at += length;
    }
  }
  return out;
}

/**
 * Lists the references the copy may no longer satisfy and that are not rewritten.
 * @param {object} file File record (`index`, `byteSource`).
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded changes.
 * @param {() => Promise<object[]>} packets Reads the file's XMP packets (for AFP Tagging).
 * @returns {Promise<Reference[]>} References, AFP Tagging first, then links, then the note on
 *   a separate document index.
 */
export async function findUnsatisfiedRefs(file, state, packets) {
  if (!state.rows.size && !state.inserts.size) return [];
  const { index } = file;
  const out = [...(await taggingRefs(file, state, packets)), ...(await linkRefs(file, state))];
  let hasIndex = false;
  for (let r = 0; r < index.count && !hasIndex; r++) hasIndex = index.id[r] === BDI;
  if (!hasIndex && (await copyLayout(file, state)).moves) out.push({ kind: 'separateIndex' });
  return out;
}
