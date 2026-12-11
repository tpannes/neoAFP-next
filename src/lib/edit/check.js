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

const TLE = 0xd3a090;
const BDI = 0xd3a8a7;
const BDT = 0xd3a8a8;
const BNG = 0xd3a8ad;
const BPG = 0xd3a8af;
const MAX_TEXT = 250;

/**
 * @typedef {object} CopyProblem
 * @property {number} row Field row the problem is at (for a new field: the row it follows).
 * @property {'structure'|'tleName'|'tleValue'|'tleReference'|'segmented'|'encoding'|'unknownCodePage'} reason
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
  if (flags & 0x88) return null; // extension or padding: written by the file, not by the editor
  const d = bytes.subarray(9);
  let names = 0;
  let values = 0;
  let cp = place.scope;
  for (let at = 0; at < d.length; ) {
    const tl = d[at];
    if (tl < 2 || at + tl > d.length) return 'structure';
    const tid = d[at + 1];
    const body = d.subarray(at + 2, at + tl);
    if (tid === 0x01 && body.length >= 4) {
      cp = codePageOf(body[0] === 0 && body[1] === 0 ? { ccsid: (body[2] << 8) | body[3] } : { gcsgid: (body[0] << 8) | body[1], cpgid: (body[2] << 8) | body[3] });
    } else if (tid === 0x02 && (body[0] === 0x87 || body[0] === 0x0d) && !place.inIndex) {
      return 'tleReference';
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
      if (cp?.id && (text === 'value' || place.newName) && !(await readsBack(cp.id, t))) return 'encoding';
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
  return out;
}
