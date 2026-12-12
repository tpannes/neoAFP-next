/**
 * What a document index refers to (MO:DCA "Document Indexing", "Index Element (IEL)", "Tag
 * Logical Element (TLE)"): the document an index belongs to, and the page or page group an Index
 * Element or an index TLE names. Used by the TLE table (owners of index TLEs) and by the
 * document index rewrite of the editor, so both agree (test report findings 2 and 8).
 *
 * The document of an index: the enclosing Begin Document for an index inside a document, else
 * the document that follows the index (MO:DCA Figure 23). Documents are those at the top level or
 * directly in a print file (BPF … EPF).
 *
 * Names are compared as text, each decoded in the code page in force where it stands: the name a
 * Begin field goes by (its Fully Qualified Name type X'01', which replaces the token, else the
 * token) and the names of IELs and TLEs.
 */

import { fieldTriplets, inheritedCodePage, codePageOf, logicalData } from '../meta/owner.js';
import { loadCodePage, decode } from '../codepages/index.js';
import { DEFAULT_CODE_PAGE } from '../meta/hex.js';

export const BDT = 0xd3a8a8;
export const BPF = 0xd3a8a5;
export const BPG = 0xd3a8af;
export const BNG = 0xd3a8ad;

/**
 * A name as comparable text: trailing blanks (U+0020) and NULs removed from the decoded text, so
 * an X'40' that is "@" in UTF-8 stays (test report 4 finding 3).
 * @param {string} text Decoded name.
 * @returns {string} Name.
 */
export function nameText(text) {
  return text.replace(/[ \u0000]+$/u, '');
}

/**
 * Decodes name bytes in a code page.
 * @param {{id: string|null}|null} cp Code page in force (null: the default).
 * @param {Uint8Array} bytes Name bytes.
 * @returns {Promise<string>} Comparable name text.
 */
async function decodeName(cp, bytes) {
  const id = cp?.id ?? DEFAULT_CODE_PAGE;
  await loadCodePage(id);
  return nameText(decode(id, bytes));
}

/**
 * The text of a Fully Qualified Name of one type in a field, decoded in the code page in force
 * at that triplet: an X'01' before it in the field, else the one the field inherits (MO:DCA X'01'
 * and FQN semantics; test report 4 findings 3 and 5).
 * @param {object} file File record.
 * @param {number} row The field's row.
 * @param {object[]} triplets Its parsed triplets.
 * @param {number[]} types FQN types to look for (the first found counts).
 * @returns {Promise<{type: number, text: string}|null>} Type and name, or null.
 */
export async function fqnText(file, row, triplets, types) {
  let cp = await inheritedCodePage(file, row);
  for (const t of triplets) {
    if (t.id === 0x01 && t.decoded) cp = codePageOf(t.decoded);
    if (t.id === 0x02 && t.raw.length > 4 && types.includes(t.raw[2]) && t.raw[3] === 0x00) return { type: t.raw[2], text: await decodeName(cp, t.raw.subarray(4)) };
  }
  return null;
}

/**
 * The name a Begin field goes by: its Fully Qualified Name type X'01' when it has one (it
 * replaces the token, MO:DCA BDT/BPG/BNG semantics), else its 8-byte token name; decoded in the
 * code page its parameters use (its first X'01', else the inherited one).
 * @param {object} file File record.
 * @param {number} row Begin row.
 * @returns {Promise<string>} The name.
 */
export async function beginNameText(file, row) {
  const d = await logicalData(file, row);
  const triplets = fieldTriplets(file.index.id[row], d);
  const own = triplets.find((t) => t.id === 0x01 && t.decoded);
  const cp = own ? codePageOf(own.decoded) : await inheritedCodePage(file, row);
  const full = triplets.find((t) => t.id === 0x02 && t.raw.length > 4 && t.raw[2] === 0x01 && t.raw[3] === 0x00);
  return decodeName(cp, full ? full.raw.subarray(4) : d.subarray(0, Math.min(8, d.length)));
}

/**
 * The documents of a file: Begin Document rows at the top level or directly in a print file.
 * @param {object} file File record.
 * @returns {number[]} BDT rows in file order (cached).
 */
export function documentRows(file) {
  if (!file.documentRows) {
    const { index } = file;
    const out = [];
    for (let r = 0; r < index.count; r++) {
      if (index.id[r] !== BDT) continue;
      const p = index.parent[r];
      if (p < 0 || index.id[p] === BPF) out.push(r);
    }
    file.documentRows = out;
  }
  return file.documentRows;
}

/**
 * The BDT row a document index belongs to (MO:DCA Figure 23, note 3; test report 3 findings 1
 * and 2): an index inside a document belongs to that document; an index before a document is
 * implicitly tied to the document that follows it, and a Begin Document reference (FQN X'83')
 * on its BDI is ignored. Names are not used: they may be encoded or replaced in many ways.
 * @param {object} file File record.
 * @param {number} bdi Row of the Begin Document Index.
 * @returns {Promise<number>} BDT row, or −1 when no document follows the index.
 */
export async function documentOfIndex(file, bdi) {
  const { index } = file;
  for (let p = index.parent[bdi]; p >= 0; p = index.parent[p]) if (index.id[p] === BDT) return p;
  const after = index.end[bdi] >= 0 ? index.end[bdi] : bdi;
  return documentRows(file).find((r) => r > after) ?? -1;
}

/**
 * The indexed objects of a document: its Begin Page and Begin Named Page Group rows.
 * @param {object} file File record.
 * @param {number} bdt BDT row.
 * @returns {number[]} Rows in file order (cached per document).
 */
export function indexedObjects(file, bdt) {
  if (!file.indexedObjects) file.indexedObjects = new Map();
  if (!file.indexedObjects.has(bdt)) {
    const { index } = file;
    const end = index.end[bdt] >= 0 ? index.end[bdt] : index.count;
    const out = [];
    for (let r = bdt + 1; r < end; r++) if (index.id[r] === BPG || index.id[r] === BNG) out.push(r);
    file.indexedObjects.set(bdt, out);
  }
  return file.indexedObjects.get(bdt);
}

/**
 * Finds the page or page group a reference names in a document.
 * @param {object} file File record.
 * @param {number} bdt BDT row of the document.
 * @param {{kind: number, name?: string|null, byteOffset?: number|null}} ref Begin field id
 *   (BPG or BNG, or 0 for either), name as text (fqnText), and byte offset from the BDT (X'2D'
 *   of an IEL).
 * @param {number} [from] Position in indexedObjects to search from (IELs are in document order).
 * @returns {Promise<{row: number, position: number, ambiguous: boolean}|null>} The object, its
 *   position, and whether the name alone fits several objects; null if none fits.
 */
export async function findIndexed(file, bdt, ref, from = 0) {
  const { index } = file;
  const objects = indexedObjects(file, bdt);
  const kindFits = (r) => !ref.kind || index.id[r] === ref.kind;
  // A byte offset identifies the object exactly (when it is right).
  if (ref.byteOffset !== null && ref.byteOffset !== undefined) {
    const target = index.offset[bdt] + ref.byteOffset;
    let lo = 0;
    let hi = objects.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const at = index.offset[objects[mid]];
      if (at === target) {
        // The offset hits a Begin field of the right kind: that is the object, whatever its name
        // looks like in bytes (the IEL may name it in another encoding, test report 2 finding 2).
        const r = objects[mid];
        if (kindFits(r)) return { row: r, position: mid, ambiguous: false };
        break;
      }
      if (at < target) lo = mid + 1; else hi = mid - 1;
    }
  }
  if (ref.name === null || ref.name === undefined) return null;
  const names = await namesOfDocument(file, bdt);
  const key = nameText(ref.name);
  const rows = ref.kind ? names.get(`${ref.kind}:${key}`) ?? [] : [...(names.get(`${BPG}:${key}`) ?? []), ...(names.get(`${BNG}:${key}`) ?? [])].sort((a, b) => a - b);
  const startRow = objects[from] ?? Infinity;
  const row = rows.find((r) => r >= startRow);
  if (row === undefined) return null;
  return { row, position: objects.indexOf(row, from), ambiguous: rows.length > 1 };
}

/**
 * The indexed objects of a document by kind and name (built once per document).
 * @param {object} file File record.
 * @param {number} bdt BDT row.
 * @returns {Promise<Map<string, number[]>>} "kind:name" → rows in file order.
 */
async function namesOfDocument(file, bdt) {
  if (!file.documentNames) file.documentNames = new Map();
  if (!file.documentNames.has(bdt)) {
    const map = new Map();
    for (const r of indexedObjects(file, bdt)) {
      const k = `${file.index.id[r]}:${await beginNameText(file, r)}`;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(r);
    }
    file.documentNames.set(bdt, map);
  }
  return file.documentNames.get(bdt);
}

/**
 * Tells whether an Object Byte Offset triplet marks its object as outside the document
 * (X'FFFFFFFF' in the 4-byte form only; in the 8-byte form it is a real offset).
 * @param {Uint8Array|null} raw The triplet.
 * @returns {boolean} True for "outside".
 */
export function isOutside(raw) {
  return Boolean(raw && raw[0] === 6 && raw[1] === 0x2d && raw[2] === 0xff && raw[3] === 0xff && raw[4] === 0xff && raw[5] === 0xff);
}

/**
 * Reads an Object Byte Offset triplet X'2D' (4 or 8 bytes; low-order 4 bytes first).
 * @param {Uint8Array} raw The triplet (Tlength, X'2D', value).
 * @returns {number|null} The offset, or null for "outside the document" (X'FFFFFFFF' in the
 *   4-byte form) or a malformed triplet.
 */
export function byteOffsetOf(raw) {
  if (!raw || raw[1] !== 0x2d || (raw[0] !== 6 && raw[0] !== 10) || raw.length < raw[0]) return null;
  const word = (p) => raw[p] * 2 ** 24 + (raw[p + 1] << 16) + (raw[p + 2] << 8) + raw[p + 3];
  const low = word(2);
  if (raw[0] === 6) return low === 0xffffffff ? null : low;
  return low + word(6) * 2 ** 32;
}
