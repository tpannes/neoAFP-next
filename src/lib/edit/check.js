/**
 * The check before a copy is written (feature 002-afp-editor, FR-009b, task T109; maintainer
 * decision 2026-12-11 after the TLE test report): every field the changes write is checked, and
 * a copy with a problem is not saved.
 *
 * Checked for each written field: the structured field introducer (X'5A', SFLength matching the
 * bytes, 8 to 32,767); for a TLE also its triplets (lengths that end exactly at the end of the
 * data), exactly one attribute name (FQN type X'0B', 1–250 bytes) and one attribute value
 * (X'36', 0–250 bytes), references to a page or page group (FQN types X'87', X'0D') only in a
 * document index (MO:DCA TLE), no segmentation, and name and value that read back to the same
 * bytes in the encoding in force at their place (their own X'01', else the one the place has);
 * of a changed TLE only the new value is read back, its other triplets are the file's.
 * Where the file declares no encoding at all, the bytes cannot be checked against one.
 */

import { inheritedCodePage, codePageOf, codePageWithin } from '../meta/owner.js';
import { loadCodePage, decode } from '../codepages/index.js';
import { encodeText } from '../codepages/encode.js';
import { fieldData } from '../modca/access.js';
import { createBlobSource } from '../io/byte-source.js';
import { copyLayout } from './assemble.js';
import { documentOfIndex, documentByOffset, findIndexed, byteOffsetOf } from '../modca/index-target.js';

const TLE = 0xd3a090;
const IEL = 0xd3b2a7;
const BDI = 0xd3a8a7;
const BDT = 0xd3a8a8;
const BNG = 0xd3a8ad;
const BPG = 0xd3a8af;
const MAX_TEXT = 250;

/**
 * @typedef {object} CopyProblem
 * @property {number} row Field row the problem is at (for a new field: the row it follows).
 * @property {'structure'|'tleName'|'tleValue'|'tleReference'|'segmented'|'encoding'|'unknownCodePage'|'truncatedFile'|'indexOffset'|'segmentedIndex'} reason
 *   What is wrong.
 */

/**
 * Tells whether bytes read back the same in a code page.
 * @param {string} id Code page id.
 * @param {Uint8Array} bytes Text bytes.
 * @returns {Promise<boolean>} True if decoding and encoding again gives the same bytes.
 */
async function readsBack(id, bytes) {
  await loadCodePage(id);
  try {
    const again = await encodeText(id, decode(id, bytes));
    return again.length === bytes.length && again.every((b, k) => b === bytes[k]);
  } catch {
    return false;
  }
}

/**
 * Checks one written field.
 * @param {Uint8Array} bytes The field with X'5A'.
 * @param {{inIndex: boolean, scope: object|null, newName: boolean}} place Whether it lies in a
 *   document index, the code page in force there, and whether the editor wrote its name (a
 *   changed TLE keeps the name bytes of the file, which are not checked again).
 * @returns {Promise<string|null>} The reason of the first problem, or null.
 */
async function checkField(bytes, place) {
  if (bytes.length < 9 || bytes[0] !== 0x5a) return 'structure';
  const length = (bytes[1] << 8) | bytes[2];
  if (length < 8 || length > 32767 || bytes.length !== length + 1) return 'structure';
  const id = (bytes[3] << 16) | (bytes[4] << 8) | bytes[5];
  if (id !== TLE) return null;
  const flags = bytes[6];
  if (flags & 0x20) return 'segmented';
  if (flags & 0x08) return 'structure'; // the editor writes no padding
  // An extension (flag X'80', kept from the original) comes before the data: its first byte
  // counts its length, itself included.
  const ext = flags & 0x80 ? bytes[9] : 0;
  if (flags & 0x80 && (ext < 1 || 9 + ext > bytes.length)) return 'structure';
  const d = bytes.subarray(9 + ext);
  let names = 0;
  let values = 0;
  let processNames = 0;
  let references = 0;
  let cp = place.scope;
  for (let at = 0; at < d.length; ) {
    const tl = d[at];
    if (tl < 2 || at + tl > d.length) return 'structure';
    const tid = d[at + 1];
    const body = d.subarray(at + 2, at + tl);
    // Every triplet the TLE knows, with its MO:DCA length (test report 2 finding 9); others are
    // kept as the file has them.
    if (tid === 0x01) {
      if (tl !== 6) return 'structure';
      cp = codePageOf(body[0] === 0 && body[1] === 0 ? { ccsid: (body[2] << 8) | body[3] } : { gcsgid: (body[0] << 8) | body[1], cpgid: (body[2] << 8) | body[3] });
    } else if (tid === 0x80) {
      if (tl !== 10) return 'structure';
    } else if (tid === 0x36) {
      if (tl < 4) return 'tleValue';
    } else if (tid === 0x02) {
      if (tl < 5) return body[0] === 0x0b ? 'tleName' : 'structure';
      if (body[0] === 0x0c && ++processNames > 1) return 'structure';
      if (body[0] === 0x87 || body[0] === 0x0d) {
        if (!place.inIndex) return 'tleReference';
        if (++references > 1) return 'tleReference';
      } else if (body[0] !== 0x0b && body[0] !== 0x0c) {
        return 'structure';
      }
    }
    const text = tid === 0x02 && body[0] === 0x0b ? 'name' : tid === 0x36 ? 'value' : null;
    if (text) {
      const t = body.subarray(2);
      if (text === 'name') {
        names++;
        if (t.length < 1 || t.length > MAX_TEXT) return 'tleName';
      } else {
        values++;
        if (t.length > MAX_TEXT) return 'tleValue';
      }
      if (cp && cp.number !== null && !cp.id) return 'unknownCodePage';
      // New text always; a name the file had only in Unicode encodings, where broken byte
      // sequences are certain (an odd UTF-16 length, invalid UTF-8).
      const check = text === 'value' || place.newName || /^utf-/.test(cp?.id ?? '');
      if (cp?.id && check && !(await readsBack(cp.id, t))) return 'encoding';
    }
    at += tl;
  }
  if (names !== 1) return 'tleName';
  if (values !== 1) return 'tleValue';
  return null;
}

/**
 * Checks the fields a copy writes.
 * @param {object} file File record.
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded changes
 *   (with the rewritten index elements).
 * @returns {Promise<CopyProblem[]>} Problems; empty when the copy may be saved.
 */
export async function checkCopy(file, state) {
  const { index } = file;
  const out = [];
  for (const [row, c] of state.rows) {
    if (c.op !== 'replace') continue;
    const reason = await checkField(c.bytes, { inIndex: index.parent[row] >= 0 && index.id[index.parent[row]] === BDI, scope: await inheritedCodePage(file, row), newName: false });
    if (reason) out.push({ row, reason });
  }
  for (const [after, list] of state.inserts) {
    // The new field's parent: the Begin field it directly follows, else that field's parent.
    const owner = [BDT, BNG, BPG, BDI].includes(index.id[after]) ? after : index.parent[after];
    const scope = owner >= 0 ? await codePageWithin(file, owner) : null;
    for (const a of list) {
      const reason = await checkField(a.bytes, { inIndex: owner >= 0 && index.id[owner] === BDI, scope, newName: true });
      if (reason) out.push({ row: after, reason });
    }
  }
  // A file that ends in a cut-off field: deleting the last complete field or adding after it
  // would lose those bytes or put the new field behind them (test report 2 finding 10).
  const last = index.count - 1;
  if (last >= 0 && (state.rows.get(last)?.op === 'remove' || state.inserts.has(last))) {
    const from = index.offset[last] + index.length[last];
    const size = file.byteSource.size;
    if (size > from) {
      const tail = await file.byteSource.read(from, Math.min(size - from, 65536));
      if (tail.some((b) => b !== 0x0d && b !== 0x0a && b !== 0x40 && b !== 0x00 && b !== 0x1a)) out.push({ row: last, reason: 'truncatedFile' });
    }
  }
  return out;
}

/**
 * The end check of a built copy (task T113, FR-009b; test report 2 findings 1 and 2): every
 * Index Element whose Object Byte Offset hit the beginning of a page or page group in the
 * original must, in the copy, lead to that same Begin field, and its byte extent to that
 * object's End field. The copy is read in small pieces through a windowed reader, so this costs
 * no second field index: a few reads per IEL, none for files without an index.
 *
 * Segmented IELs are not rewritten yet: when the changes move bytes, they block the copy.
 * @param {object} file File record.
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded changes,
 *   with the rewritten IELs.
 * @param {Blob} copy The built copy.
 * @returns {Promise<CopyProblem[]>} Problems; empty when every index entry still fits.
 */
export async function verifyIndex(file, state, copy) {
  const { index } = file;
  const iels = [];
  for (let r = 0; r < index.count; r++) if (index.id[r] === IEL) iels.push(r);
  if (!iels.length) return [];
  const layout = await copyLayout(file, state);
  if (!layout.moves) return [];
  const source = createBlobSource(copy, 'copy');
  const same = (a, b) => a.length === b.length && a.every((x, k) => x === b[k]);
  const out = [];
  for (const row of iels) {
    const segmented = (index.flags[row] & 0x20) || (row > 0 && index.id[row - 1] === IEL && index.flags[row - 1] & 0x20);
    if (segmented) {
      out.push({ row, reason: 'segmentedIndex' });
      continue;
    }
    const offset = byteOffsetOf(positionTriplet(await fieldData(file, row)));
    if (offset === null || layout.removed(row)) continue;
    // The document: the index's own when the offset hits one of its objects, else the one the
    // offset hits (names may be encoded differently).
    let bdt = await documentOfIndex(file, index.parent[row]);
    let found = bdt >= 0 ? await findIndexed(file, bdt, { kind: 0, name: null, byteOffset: offset }) : null;
    if (!found) {
      bdt = documentByOffset(file, offset);
      found = bdt >= 0 ? await findIndexed(file, bdt, { kind: 0, name: null, byteOffset: offset }) : null;
    }
    if (!found) continue; // wrong in the original already: a warning (doc-index.js)
    const begin = found.row;
    const end = index.end[begin];
    if (layout.removed(bdt) || layout.removed(begin) || (end >= 0 && layout.removed(end))) {
      out.push({ row, reason: 'indexOffset' });
      continue;
    }
    // The IEL as the copy has it.
    const ielBytes = await source.read(layout.start(row), layout.length(row));
    const ext = ielBytes[6] & 0x80 ? ielBytes[9] : 0;
    const triplets = ielBytes.subarray(9 + ext);
    const newOffset = byteOffsetOf(positionTriplet(triplets));
    const target = newOffset === null ? null : layout.start(bdt) + newOffset;
    const want = await file.byteSource.read(index.offset[begin], Math.min(17, index.length[begin]));
    if (target === null || !same(await source.read(target, want.length), want)) {
      out.push({ row, reason: 'indexOffset' });
      continue;
    }
    const extent = byteExtentOf(triplets);
    if (extent !== null && end >= 0) {
      const endAt = target + extent - layout.length(end);
      const head = await source.read(endAt, 6);
      if (head[0] !== 0x5a || ((head[3] << 16) | (head[4] << 8) | head[5]) !== index.id[end]) out.push({ row, reason: 'indexOffset' });
    }
  }
  return out;
}

/**
 * The X'2D' triplet of IEL data.
 * @param {Uint8Array} d Field data (triplets).
 * @returns {Uint8Array|null} The triplet.
 */
function positionTriplet(d) {
  for (let at = 0; at + 2 <= d.length && d[at] >= 2 && at + d[at] <= d.length; at += d[at]) if (d[at + 1] === 0x2d) return d.subarray(at, at + d[at]);
  return null;
}

/**
 * The Object Byte Extent X'57' of IEL data (4 or 8 bytes).
 * @param {Uint8Array} d Field data (triplets).
 * @returns {number|null} The extent, or null without one.
 */
function byteExtentOf(d) {
  for (let at = 0; at + 2 <= d.length && d[at] >= 2 && at + d[at] <= d.length; at += d[at]) {
    if (d[at + 1] !== 0x57 || (d[at] !== 6 && d[at] !== 10)) continue;
    const word = (p) => d[p] * 2 ** 24 + (d[p + 1] << 16) + (d[p + 2] << 8) + d[p + 3];
    return word(at + 2) + (d[at] === 10 ? word(at + 6) * 2 ** 32 : 0);
  }
  return null;
}
