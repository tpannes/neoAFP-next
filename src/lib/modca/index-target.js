/**
 * What a document index refers to (MO:DCA "Document Indexing", "Index Element (IEL)", "Tag
 * Logical Element (TLE)"): the document an index belongs to, and the page or page group an Index
 * Element or an index TLE names. Used by the TLE table (owners of index TLEs) and by the
 * document index rewrite of the editor, so both agree (test report findings 2 and 8).
 *
 * The document of an index: the enclosing Begin Document for an index inside a document; else
 * the document named by the BDI's Fully Qualified Name type X'83'; else a document with the BDI's
 * name (as ACIF writes it, the index precedes its document); else the next document. Documents
 * are those at the top level or directly in a print file (BPF … EPF).
 *
 * Names are compared as bytes (trailing blanks and zeros removed): the 8-byte token name of a
 * Begin field and its Fully Qualified Name type X'01' (which replaces the token name), read with
 * the field's own layout (a BDT has two reserved bytes before its triplets).
 */

import { fieldData } from './access.js';
import { fieldTriplets } from '../meta/owner.js';

export const BDT = 0xd3a8a8;
export const BPF = 0xd3a8a5;
export const BPG = 0xd3a8af;
export const BNG = 0xd3a8ad;

/**
 * A name as a comparable key: hex of its bytes without trailing blanks (X'40') and zeros.
 * @param {Uint8Array} d Name bytes.
 * @returns {string} Key.
 */
export function nameKey(d) {
  let n = d.length;
  while (n > 0 && (d[n - 1] === 0x40 || d[n - 1] === 0x00)) n--;
  return Array.from(d.subarray(0, n), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The character name of a Fully Qualified Name of one type among parsed triplets.
 * @param {{id: number, raw: Uint8Array}[]} triplets Parsed triplets.
 * @param {number} type FQN type.
 * @returns {Uint8Array|null} Name bytes (FQNFmt X'00' only).
 */
export function fqnName(triplets, type) {
  const t = triplets.find((x) => x.id === 0x02 && x.raw.length > 4 && x.raw[2] === type && x.raw[3] === 0x00);
  return t ? t.raw.subarray(4) : null;
}

/**
 * The names a Begin field goes by: its token name and its FQN type X'01'.
 * @param {object} file File record.
 * @param {number} row Begin row.
 * @returns {Promise<Set<string>>} Name keys.
 */
export async function beginNameKeys(file, row) {
  const d = await fieldData(file, row);
  const names = new Set();
  if (d.length >= 8) names.add(nameKey(d.subarray(0, 8)));
  const full = fqnName(fieldTriplets(file.index.id[row], d), 0x01);
  if (full) names.add(nameKey(full));
  return names;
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
 * The BDT row a document index belongs to.
 * @param {object} file File record.
 * @param {number} bdi Row of the Begin Document Index.
 * @returns {Promise<number>} BDT row, or −1.
 */
export async function documentOfIndex(file, bdi) {
  const { index } = file;
  if (!file.indexDocuments) file.indexDocuments = new Map();
  if (file.indexDocuments.has(bdi)) return file.indexDocuments.get(bdi);
  let found = -1;
  for (let p = index.parent[bdi]; p >= 0 && found < 0; p = index.parent[p]) if (index.id[p] === BDT) found = p;
  if (found < 0) {
    const documents = documentRows(file);
    const d = await fieldData(file, bdi);
    const named = fqnName(fieldTriplets(index.id[bdi], d), 0x83);
    const wanted = named ? nameKey(named) : d.length >= 8 ? nameKey(d.subarray(0, 8)) : null;
    let byName = [];
    if (wanted !== null) {
      for (const r of documents) if ((await beginNameKeys(file, r)).has(wanted)) byName.push(r);
    }
    if (byName.length) found = byName.find((r) => r > bdi) ?? byName[0];
    else if (!named) found = documents.find((r) => r > bdi) ?? -1;
  }
  file.indexDocuments.set(bdi, found);
  return found;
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
 * @param {{kind: number, name?: Uint8Array|null, byteOffset?: number|null}} ref Begin field id
 *   (BPG or BNG, or 0 for either), name, and byte offset from the BDT (X'2D' of an IEL).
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
  if (!ref.name) return null;
  const names = await namesOfDocument(file, bdt);
  const key = nameKey(ref.name);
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
 * @returns {Promise<Map<string, number[]>>} "kind:nameKey" → rows in file order.
 */
async function namesOfDocument(file, bdt) {
  if (!file.documentNames) file.documentNames = new Map();
  if (!file.documentNames.has(bdt)) {
    const map = new Map();
    for (const r of indexedObjects(file, bdt)) {
      for (const key of await beginNameKeys(file, r)) {
        const k = `${file.index.id[r]}:${key}`;
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(r);
      }
    }
    file.documentNames.set(bdt, map);
  }
  return file.documentNames.get(bdt);
}

/**
 * The document whose indexed objects a byte offset hits (an IEL's X'2D' counts from its
 * document's BDT): used when an index's document cannot be found by name.
 * @param {object} file File record.
 * @param {number} byteOffset Byte offset from a BDT.
 * @returns {number} BDT row, or −1 if no document or more than one fits.
 */
export function documentByOffset(file, byteOffset) {
  const { index } = file;
  const hits = [];
  for (const bdt of documentRows(file)) {
    const objects = indexedObjects(file, bdt);
    const target = index.offset[bdt] + byteOffset;
    let lo = 0;
    let hi = objects.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const at = index.offset[objects[mid]];
      if (at === target) {
        hits.push(bdt);
        break;
      }
      if (at < target) lo = mid + 1; else hi = mid - 1;
    }
  }
  return hits.length === 1 ? hits[0] : -1;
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
