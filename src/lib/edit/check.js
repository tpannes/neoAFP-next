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

import { inheritedCodePage, codePageOf, codePageWithin, outsideCharacterSet, uncheckedCharacterSet } from '../meta/owner.js';
import { loadCodePage, decode } from '../codepages/index.js';
import { encodeText } from '../codepages/encode.js';
import { fieldData } from '../modca/access.js';
import { createBlobSource } from '../io/byte-source.js';
import { copyLayout } from './assemble.js';
import { firstSegment } from '../modca/field-index.js';
import { documentOfIndex, findIndexed, byteOffsetOf, objectEnd } from '../modca/index-target.js';
import { isWellFormed } from '../codepages/well-formed.js';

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
  let qualifiers = 0;
  let cp = place.scope;
  for (let at = 0; at < d.length; ) {
    const tl = d[at];
    // Every triplet is 3 to 254 bytes long, whatever its id (MO:DCA "Triplets"; report 6 finding
    // 10); an empty Attribute Value (X'36', 4 bytes) is the shortest the TLE has.
    if (tl < 3 || tl > 254 || at + tl > d.length) return 'structure';
    const tid = d[at + 1];
    const body = d.subarray(at + 2, at + tl);
    // Every triplet the TLE knows, with its MO:DCA length (test report 2 finding 9); others are
    // kept as the file has them.
    if (tid === 0x01) {
      if (tl !== 6) return 'structure';
      // GCSGID/CPGID form: GCSGID X'0001'–X'FFFF', CPGID X'0001'–X'FFFE'; the CCSID form starts
      // with X'0000' (MO:DCA X'01'; report 6 finding 9).
      const gcsgid = (body[0] << 8) | body[1];
      const cpgid = (body[2] << 8) | body[3];
      if (gcsgid !== 0 && (cpgid === 0 || cpgid === 0xffff)) return 'structure';
      cp = codePageOf(body[0] === 0 && body[1] === 0 ? { ccsid: (body[2] << 8) | body[3] } : { gcsgid: (body[0] << 8) | body[1], cpgid: (body[2] << 8) | body[3] });
    } else if (tid === 0x80) {
      // At most one qualifier; sequence and level numbers at most X'7FFFFFFF' (MO:DCA X'80';
      // test report 3 finding 6).
      if (tl !== 10 || ++qualifiers > 1 || body[0] & 0x80 || body[4] & 0x80) return 'structure';
    } else if (tid === 0x36) {
      if (tl < 4) return 'tleValue';
    } else if (tid === 0x02) {
      if (tl < 5) return body[0] === 0x0b ? 'tleName' : 'structure';
      // FQN format: a character string; a process name may also be an object identifier (X'10',
      // MO:DCA X'02'; test report 7 finding 13).
      if (body[1] !== 0x00 && !(body[0] === 0x0c && body[1] === 0x10)) return 'structure';
      // An object identifier: ASN.1 tag X'06', a short-form length matching the bytes, and a
      // last subidentifier byte without its continuation bit (MO:DCA X'02'; report 8 f. 07).
      if (body[1] === 0x10) {
        const oid = body.subarray(2);
        if (oid.length < 3 || oid[0] !== 0x06 || oid[1] >= 0x80 || oid[1] !== oid.length - 2 || (oid[oid.length - 1] & 0x80)) return 'structure';
        // Each subidentifier in the fewest bytes: it never starts with X'80' (MO:DCA X'02',
        // "Constructing Object Identifiers"; report on 2.0.5 finding 05, code review F-06).
        for (let k = 2, start = true; k < oid.length; k++) {
          if (start && oid[k] === 0x80) return 'structure';
          start = (oid[k] & 0x80) === 0;
        }
      }
      if (tl > 254) return 'structure'; // FQN: at most 254 bytes (MO:DCA X'02'; report 4 finding 8)
      if (body[0] === 0x0c && ++processNames > 1) return 'structure';
      if (body[0] === 0x87 || body[0] === 0x0d) {
        if (!place.inIndex) return 'tleReference';
        if (++references > 1) return 'tleReference';
      } else if (body[0] !== 0x0b && body[0] !== 0x0c) {
        return 'structure';
      }
    } else {
      // Only X'01', X'02', X'36' and X'80' belong in a TLE (MO:DCA TLE; test report 7 finding
      // 12), also when the file had another one.
      return 'structure';
    }
    // Character process names (FQN X'0C') and page or page group references (X'87', X'0D') are
    // valid text in their code page, in every code page (report 3 finding 6, report 4 finding 8;
    // report on 2.0.5 finding 06: X'FF' under US-ASCII).
    if (tid === 0x02 && [0x0c, 0x87, 0x0d].includes(body[0]) && body[1] === 0x00 && cp?.id && !(await isWellFormed(cp.id, body.subarray(2)))) return 'encoding';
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
      // New text reads back exactly as written; a name the file had is valid text in its code
      // page (another valid form of the same characters is kept; report on 2.0.5 finding 06).
      const check = text === 'value' || place.newName;
      if (cp?.id && check && !(await readsBack(cp.id, t))) return 'encoding';
      if (cp?.id && !check && !(await isWellFormed(cp.id, t))) return 'encoding';
      // New text within the declared character set (GCSGID 640; report 8 finding 02).
      if (cp?.id && (text === 'value' || place.newName) && outsideCharacterSet(cp, decode(cp.id, t)) !== null) return 'characterSet';
    }
    at += tl;
  }
  if (names !== 1) return 'tleName';
  if (values !== 1) return 'tleValue';
  return null;
}

/**
 * The code pages written text is in, read along a TLE's triplets from the code page in force
 * before it (inherited or declared before; MO:DCA X'01').
 * @param {Uint8Array} bytes The field with X'5A'.
 * @param {object|null} scope Code page in force before the TLE.
 * @returns {{name: object|null, value: object|null}} Code page of the name and of the value.
 */
function textCodePages(bytes, scope) {
  const ext = bytes[6] & 0x80 ? bytes[9] : 0;
  const d = bytes.subarray(9 + ext);
  const out = { name: null, value: null };
  let cp = scope;
  for (let at = 0; at + 2 <= d.length && d[at] >= 3 && at + d[at] <= d.length; at += d[at]) {
    const tid = d[at + 1];
    if (tid === 0x01 && d[at] === 6) {
      cp = codePageOf(d[at + 2] === 0 && d[at + 3] === 0 ? { ccsid: (d[at + 4] << 8) | d[at + 5] } : { gcsgid: (d[at + 2] << 8) | d[at + 3], cpgid: (d[at + 4] << 8) | d[at + 5] });
    } else if (tid === 0x36) {
      out.value = cp;
    } else if (tid === 0x02 && d[at + 2] === 0x0b) {
      out.name = cp;
    }
  }
  return out;
}

/**
 * Counts the written TLEs with text under a declared character set neoAFP cannot check (other
 * than 640, 695, 697 and X'FFFF'): the value of a changed TLE, name and value of a new one, each in
 * the code page in force at it, inherited ones too (TLE test report on 2.0.5 finding 03, code
 * review on 2.0.5 F-07).
 * @param {object} file File record.
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded changes.
 * @returns {Promise<number>} Number of TLEs.
 */
export async function uncheckedCharacterSets(file, state) {
  const { index } = file;
  const isTle = (f) => ((f[3] << 16) | (f[4] << 8) | f[5]) === TLE;
  let count = 0;
  for (const [row, c] of state.rows) {
    if (c.op !== 'replace' || !isTle(c.bytes)) continue;
    if (uncheckedCharacterSet(textCodePages(c.bytes, await inheritedCodePage(file, row)).value)) count++;
  }
  for (const [after, list] of state.inserts) {
    const begin = firstSegment(index, after);
    const owner = [BDT, BNG, BPG, BDI].includes(index.id[begin]) ? begin : index.parent[after];
    const scope = owner >= 0 ? await codePageWithin(file, owner) : null;
    for (const a of list) {
      if (!isTle(a.bytes)) continue;
      const cps = textCodePages(a.bytes, scope);
      if (uncheckedCharacterSet(cps.name) || uncheckedCharacterSet(cps.value)) count++;
    }
  }
  return count;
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
    // Never between the segments of a segmented field (test report 4 finding 1).
    // A segmented field rewritten as one whole field (a Metadata Object re-split, test report on
    // 3.0.0-beta.12 F-08) ends there.
    const now = state.rows.get(after);
    if ((now?.op === 'replace' ? now.bytes[6] : index.flags[after]) & 0x20) {
      out.push({ row: after, reason: 'structure' });
      continue;
    }
    // The new field's parent: the Begin field it directly follows, else that field's parent.
    const begin = firstSegment(index, after);
    const owner = [BDT, BNG, BPG, BDI].includes(index.id[begin]) ? begin : index.parent[after];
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
    // The reader stopped at a cut-off field, or anything but separators follows (the whole rest,
    // in blocks; report 3 finding 7).
    let cut = index.truncatedAt !== null;
    const size = file.byteSource.size;
    // An end-of-file mark X'1A' may only end the file: a field added after the last one would
    // come behind it (test report 8 finding 14, code review F-04).
    const adding = state.inserts.has(last);
    for (let from = index.offset[last] + index.length[last]; !cut && from < size; from += 1 << 20) {
      const block = await file.byteSource.read(from, Math.min(size - from, 1 << 20));
      cut = block.some((b) => b !== 0x0d && b !== 0x0a && b !== 0x40 && b !== 0x00 && (adding || b !== 0x1a));
    }
    if (cut) out.push({ row: last, reason: 'truncatedFile' });
  }
  return out;
}

/**
 * The end check of a built copy (task T113, FR-009b; test reports 2 and 3): every Index Element
 * whose Object Byte Offset hit the beginning of a page or page group in the original must, in
 * the copy, give exactly the place where that object now starts (and its bytes must be there),
 * its byte extent must end at that object's End field, and its structured field offset and
 * extent must match the object's position and number of fields. The copy is read in small pieces through a windowed reader, so this costs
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
    // Not in the copy: nothing to check (test report on 3.0.0-beta.18 F-07).
    if (layout.removed(row)) continue;
    const segmented = (index.flags[row] & 0x20) || (row > 0 && index.id[row - 1] === IEL && index.flags[row - 1] & 0x20);
    if (segmented) {
      out.push({ row, reason: 'segmentedIndex' });
      continue;
    }
    const offset = byteOffsetOf(positionTriplet(await fieldData(file, row)));
    if (offset === null) continue;
    // The document is the one the index is tied to by its place (MO:DCA Figure 23); without one
    // in this file, nothing here moves relative to the indexed document.
    const bdt = await documentOfIndex(file, index.parent[row]);
    const found = bdt >= 0 ? await findIndexed(file, bdt, { kind: 0, name: null, byteOffset: offset }) : null;
    if (!found) continue; // wrong in the original already: a warning (doc-index.js)
    const begin = found.row;
    const end = objectEnd(file, begin);
    if (layout.removed(bdt) || layout.removed(begin) || (end >= 0 && layout.removed(end))) {
      out.push({ row, reason: 'indexOffset' });
      continue;
    }
    // The IEL as the copy has it, and where its object really is in the copy (report 3 finding
    // 5: not just any field with the same first bytes, but this object at this place).
    const ielBytes = await source.read(layout.start(row), layout.length(row));
    const ext = ielBytes[6] & 0x80 ? ielBytes[9] : 0;
    // Without the padding (flag X'08'): its last byte gives its length, or, when that is zero,
    // the two bytes before it (MO:DCA "Structured Field Introducer"; report 4 finding 6).
    let pad = 0;
    if (ielBytes[6] & 0x08) {
      const n = ielBytes.length;
      pad = ielBytes[n - 1] || ((ielBytes[n - 3] << 8) | ielBytes[n - 2]);
    }
    const triplets = ielBytes.subarray(9 + ext, Math.max(9 + ext, ielBytes.length - pad));
    const docStart = layout.start(bdt);
    const beginAt = layout.start(begin);
    const want = await file.byteSource.read(index.offset[begin], Math.min(17, index.length[begin]));
    const bad = () => out.push({ row, reason: 'indexOffset' });
    if (byteOffsetOf(positionTriplet(triplets)) !== beginAt - docStart || !same(await source.read(beginAt, want.length), want)) {
      bad();
      continue;
    }
    if (end >= 0) {
      const endAt = layout.start(end);
      const head = await source.read(endAt, 6);
      if (head[0] !== 0x5a || ((head[3] << 16) | (head[4] << 8) | head[5]) !== index.id[end]) {
        bad();
        continue;
      }
      const extent = valueOf(triplets, 0x57);
      if (extent !== null && extent !== endAt + layout.length(end) - beginAt) {
        bad();
        continue;
      }
      const sfExtent = valueOf(triplets, 0x59);
      if (sfExtent !== null && sfExtent !== layout.ordinal(end) - layout.ordinal(begin) + 1) {
        bad();
        continue;
      }
    }
    const sfOffset = valueOf(triplets, 0x58);
    if (sfOffset !== null && sfOffset !== layout.ordinal(begin) - layout.ordinal(bdt)) bad();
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
 * A 4- or 8-byte position value (X'57', X'58', X'59') of IEL data.
 * @param {Uint8Array} d Field data (triplets).
 * @param {number} id Triplet id.
 * @returns {number|null} The value, or null without one.
 */
function valueOf(d, id) {
  for (let at = 0; at + 2 <= d.length && d[at] >= 2 && at + d[at] <= d.length; at += d[at]) {
    if (d[at + 1] !== id || (d[at] !== 6 && d[at] !== 10)) continue;
    const word = (p) => d[p] * 2 ** 24 + (d[p + 1] << 16) + (d[p + 2] << 8) + d[p + 3];
    return word(at + 2) + (d[at] === 10 ? word(at + 6) * 2 ** 32 : 0);
  }
  return null;
}
