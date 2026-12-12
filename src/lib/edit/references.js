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
 *   - new TLEs directly in a document (outside pages and page groups): MO:DCA has no place for
 *     them, the file had such TLEs before (finding 17c);
 *   - a document index in a separate file (as archive systems such as ACIF write it) cannot be
 *     seen from the file: when the file has no index of its own and the edits move bytes, the
 *     dialog says that such an index no longer matches.
 */

import { copyLayout } from './assemble.js';
import { firstSegment } from '../modca/field-index.js';
import { documentOfIndex } from '../modca/index-target.js';
import { fieldData } from '../modca/access.js';
import { tagScope } from '../meta/afp-tagging.js';
import { inheritedCodePage, codePageOf } from '../meta/owner.js';
import { loadCodePage, decode } from '../codepages/index.js';
import { DEFAULT_CODE_PAGE } from '../meta/hex.js';

const TLE = 0xd3a090;
const LLE = 0xd3b490;
const BDI = 0xd3a8a7;
const BOC = 0xd3a892;
const BDT = 0xd3a8a8;
const BNG = 0xd3a8ad;
const BPG = 0xd3a8af;

/**
 * @typedef {object} Reference
 * @property {'afpTag'|'link'|'documentTle'|'separateIndex'} kind What it is.
 * @property {number} [row] Row of the referring field (the Metadata Object, the LLE).
 * @property {number|null} [pageNumber] Page an AFPTag points to, if known.
 * @property {string} [name] Name of the deleted TLE a link names.
 * @property {number} [count] documentTle: number of new TLEs directly in a document.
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
 * The Process Element Names (FQN type X'0C') in a run of triplets, decoded in the encoding in
 * force at each of them: the X'01' triplets before them in the run, else `start` (test report
 * finding 9: a TLE and a link may name the same element in different encodings).
 * @param {Uint8Array} d Bytes.
 * @param {number} from First triplet.
 * @param {number} to End of the triplets.
 * @param {object|null} start Code page in force at the start (inherited), or null.
 * @returns {Promise<string[]>} Names as text, trailing blanks removed.
 */
async function processNames(d, from, to, start) {
  const out = [];
  let cp = start;
  for (let at = from; at + 2 <= to; ) {
    const length = d[at];
    if (length < 2 || at + length > to) break;
    if (d[at + 1] === 0x01 && length >= 6) cp = codePageOf(d[at + 2] === 0 && d[at + 3] === 0 ? { ccsid: (d[at + 4] << 8) | d[at + 5] } : { gcsgid: (d[at + 2] << 8) | d[at + 3], cpgid: (d[at + 4] << 8) | d[at + 5] });
    if (d[at + 1] === 0x02 && length > 4 && d[at + 2] === 0x0c && d[at + 3] === 0x00) {
      const id = cp?.id ?? DEFAULT_CODE_PAGE;
      await loadCodePage(id);
      out.push(decode(id, d.subarray(at + 4, at + length)).replace(/[\s\u0000]+$/u, ''));
    }
    at += length;
  }
  return out;
}

/**
 * Link Logical Elements that name a deleted TLE by its Process Element Name.
 * @param {object} file File record.
 * @param {{rows: Map<number, object>}} state Folded changes.
 * @returns {Promise<Reference[]>} One entry per LLE and name.
 */
async function linkRefs(file, state) {
  const { index } = file;
  // Deleted process names per document (report 4 finding 12: a link only names elements of its
  // own document hierarchy; −1 for fields outside any document).
  const names = new Map();
  for (const [row, c] of state.rows) {
    if (c.op !== 'remove' || index.id[row] !== TLE) continue;
    const d = await fieldData(file, row);
    const doc = await documentOfField(file, row);
    if (!names.has(doc)) names.set(doc, new Set());
    for (const n of await processNames(d, 0, d.length, await inheritedCodePage(file, row))) names.get(doc).add(n);
  }
  if (!names.size) return [];
  const out = [];
  for (let row = 0; row < index.count; row++) {
    if (index.id[row] !== LLE) continue;
    const doc = await documentOfField(file, row);
    const wanted = doc < 0 ? new Set([...names.values()].flatMap((x) => [...x])) : new Set([...(names.get(doc) ?? []), ...(names.get(-1) ?? [])]);
    if (!wanted.size) continue;
    const d = await fieldData(file, row);
    const groups = [];
    // Link type and a reserved byte, then repeating groups: length (2), function, triplets.
    for (let at = 2; at + 3 <= d.length; ) {
      const length = (d[at] << 8) | d[at + 1];
      if (length < 3 || at + length > d.length) break;
      groups.push({ fn: d[at + 2], from: at + 3, to: at + length });
      at += length;
    }
    // The attribute group's X'01' applies to the source and target groups unless they give
    // their own (MO:DCA LLE; report 4 finding 4).
    let start = await inheritedCodePage(file, row);
    for (const g of groups.filter((x) => x.fn === 0x01)) start = lastCodePage(d, g.from, g.to, start);
    for (const g of groups) {
      if (g.fn !== 0x02 && g.fn !== 0x03) continue;
      for (const n of await processNames(d, g.from, g.to, start)) if (wanted.has(n)) out.push({ kind: 'link', row, name: n });
    }
  }
  return out;
}

/**
 * The code page in force after a run of triplets (its last X'01', else `start`).
 * @param {Uint8Array} d Bytes.
 * @param {number} from First triplet.
 * @param {number} to End of the triplets.
 * @param {object|null} start Code page in force before them.
 * @returns {object|null} Code page.
 */
function lastCodePage(d, from, to, start) {
  let cp = start;
  for (let at = from; at + 2 <= to && d[at] >= 2 && at + d[at] <= to; at += d[at]) {
    if (d[at + 1] === 0x01 && d[at] >= 6) cp = codePageOf(d[at + 2] === 0 && d[at + 3] === 0 ? { ccsid: (d[at + 4] << 8) | d[at + 5] } : { gcsgid: (d[at + 2] << 8) | d[at + 3], cpgid: (d[at + 4] << 8) | d[at + 5] });
  }
  return cp;
}

/**
 * The document a field belongs to: its enclosing Begin Document, or for a field in a document
 * index the document the index is tied to.
 * @param {object} file File record.
 * @param {number} row Field row.
 * @returns {Promise<number>} BDT row, or −1.
 */
async function documentOfField(file, row) {
  const { index } = file;
  for (let p = index.parent[row]; p >= 0; p = index.parent[p]) {
    if (index.id[p] === BDT) return p;
    if (index.id[p] === BDI) return documentOfIndex(file, p);
  }
  return -1;
}

/**
 * Lists the references the copy may no longer satisfy and that are not rewritten.
 * @param {object} file File record (`index`, `byteSource`).
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded changes.
 * @param {() => Promise<object[]>} packets Reads the file's XMP packets (for AFP Tagging).
 * @returns {Promise<Reference[]>} References, AFP Tagging first, then links, new document
 *   TLEs, and the note on a separate document index.
 */
export async function findUnsatisfiedRefs(file, state, packets) {
  if (!state.rows.size && !state.inserts.size) return [];
  const { index } = file;
  const out = [...(await taggingRefs(file, state, packets)), ...(await linkRefs(file, state))];
  // New TLEs directly in a document (after Begin Document, outside pages and page groups): some
  // producers write them and the editor adds to them (maintainer decision 2026-12-03), but MO:DCA
  // has no place for them (Figure 24; test report finding 17c, maintainer decision 2026-12-11).
  let documentTles = 0;
  for (const [after, list] of state.inserts) {
    const begin = firstSegment(index, after);
    const owner = [BDT, BNG, BPG, BDI].includes(index.id[begin]) ? begin : index.parent[after];
    if (owner >= 0 && index.id[owner] === BDT) documentTles += list.filter((a) => idOf(a.bytes) === TLE).length;
  }
  if (documentTles) out.push({ kind: 'documentTle', count: documentTles });
  let hasIndex = false;
  for (let r = 0; r < index.count && !hasIndex; r++) hasIndex = index.id[r] === BDI;
  if (!hasIndex && (await copyLayout(file, state)).moves) out.push({ kind: 'separateIndex' });
  return out;
}
