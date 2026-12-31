/**
 * Where a structured field belongs: its owning page, page group, document or object, page
 * numbers, names of Begin fields, and the code page inherited from the Coded Graphic Character
 * Set Global Identifier triplets X'01' of enclosing Begin fields (MO:DCA Reference, triplet
 * X'01': the code page applies to CHAR parameters of the field and, for TLEs, "if not present,
 * the including object specifies the code page").
 */

import { fieldData } from '../modca/access.js';
import { lastSegment } from '../modca/field-index.js';
import { ebcdicName } from '../modca/bytes.js';
import { lookupField } from '../modca/registry/index.js';
import { parseTriplets } from '../modca/registry/triplets.js';
import { codePageIdFromCcsid } from '../codepages/index.js';

export const BPF = 0xd3a8a5;
export const BDT = 0xd3a8a8;
export const BNG = 0xd3a8ad;
export const BPG = 0xd3a8af;
export const BDI = 0xd3a8a7;
export const BRS = 0xd3a8ce;
export const BMO = 0xd3a8df;

/** Owner types of fields directly inside these Begin fields. */
const OWNER_TYPES = new Map([[BPG, 'page'], [BNG, 'pageGroup'], [BDT, 'document'], [BPF, 'printFile'], [BMO, 'overlay'], [BRS, 'resource']]);

/**
 * Returns the page number of a Begin Page row (1-based).
 * @param {object} file File record.
 * @param {number} row Begin Page row.
 * @returns {number|null} Page number, or null if the row is not a Begin Page.
 */
export function pageNumberOfBegin(file, row) {
  // Binary search in the Begin Page rows (file order), so no map of every page is kept.
  const { pages } = file.index;
  let lo = 0;
  let hi = pages.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pages[mid] === row) return mid + 1;
    if (pages[mid] < row) lo = mid + 1; else hi = mid - 1;
  }
  return null;
}

/**
 * Finds the page a field is in.
 * @param {object} file File record.
 * @param {number} row Field row.
 * @returns {{pageRow: number, pageNumber: number}|null} Enclosing page (or the page itself).
 */
export function enclosingPage(file, row) {
  const { index } = file;
  for (let r = row; r >= 0; r = index.parent[r]) {
    if (index.id[r] === BPG) return { pageRow: r, pageNumber: pageNumberOfBegin(file, r) };
  }
  return null;
}

/**
 * Reads the name (first 8 bytes, EBCDIC) of a Begin field.
 * @param {object} file File record.
 * @param {number} row Row.
 * @returns {Promise<string>} Name without trailing blanks.
 */
export async function beginName(file, row) {
  return ebcdicName(await fieldData(file, row), 0, 8);
}

/**
 * The data of a whole field: for a segmented Begin field all its segments joined (MO:DCA
 * "Structured Field Segmentation"; test report 4 finding 2), else the field's own data.
 * @param {object} file File record.
 * @param {number} row Row of the field (its first segment).
 * @param {(row: number) => Promise<Uint8Array>} [read] Field reader.
 * @returns {Promise<Uint8Array>} Data.
 */
export async function logicalData(file, row, read = (r) => fieldData(file, r)) {
  const { index } = file;
  const last = lastSegment(index, row);
  if (last === row) return read(row);
  const parts = [];
  for (let r = row; r <= last; r++) parts.push(await read(r));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * The data of a field and of the fields that continue it (segmentation flag X'20' and the same
 * identifier in the next fields, MO:DCA "Structured Field Segmentation"): one logical field
 * (test report 7 findings 6 and 7). For a field that is not segmented its own data.
 * @param {object} file File record.
 * @param {number} row First segment.
 * @param {(row: number) => Promise<Uint8Array>} [read] Field reader.
 * @returns {Promise<Uint8Array>} Data.
 */
export async function segmentedData(file, row, read = (r) => fieldData(file, r)) {
  const { index } = file;
  let last = row;
  while ((index.flags[last] & 0x20) && last + 1 < index.count && index.id[last + 1] === index.id[row]) last++;
  if (last === row) return read(row);
  const parts = [];
  for (let r = row; r <= last; r++) parts.push(await read(r));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * Tells whether a field continues the one before it (that one has the segmentation flag and
 * the same identifier).
 * @param {object} index Field index.
 * @param {number} row Row.
 * @returns {boolean} True for a later segment.
 */
export function isContinuation(index, row) {
  return row > 0 && index.id[row - 1] === index.id[row] && Boolean(index.flags[row - 1] & 0x20);
}

/**
 * Parses the triplets of a field using the registry's layout of the field (where the triplets
 * start); fields without a decoder are assumed to have an 8-byte name followed by triplets.
 * @param {number} id Field identifier.
 * @param {Uint8Array} data Field data.
 * @returns {object[]} Triplets (see parseTriplets).
 */
export function fieldTriplets(id, data) {
  const entry = lookupField(id);
  let ranges = [[8, data.length]];
  if (entry?.decode) {
    try {
      ranges = entry.decode(data).tripletRanges;
    } catch {
      ranges = [];
    }
  }
  return ranges.flatMap(([from, to]) => parseTriplets(data.subarray(from, to)));
}

/**
 * Turns a decoded CGCSGID triplet into a code page id.
 * @param {{ccsid?: number, cpgid?: number}|null} decoded Decoded X'01' triplet.
 * @returns {{id: string|null, number: number|null}} Code page id (null if not supported) and number.
 */
export function codePageOf(decoded) {
  const number = decoded?.ccsid ?? decoded?.cpgid ?? null;
  const out = { id: number === null ? null : codePageIdFromCcsid(number), number };
  // The X'01' content, so the editor can declare the same encoding again (T100).
  if (decoded?.ccsid !== undefined) out.ccsid = decoded.ccsid;
  else if (decoded?.cpgid !== undefined) Object.assign(out, { gcsgid: decoded.gcsgid, cpgid: decoded.cpgid });
  return out;
}

/**
 * The code page that applies to the fields a Begin field encloses: IS/3's CCSID 500, else the
 * last X'01' of the Begin field itself, else the one it inherits.
 * @param {object} file File record.
 * @param {number} beginRow Row of the Begin field.
 * @returns {Promise<{id: string|null, number: number|null}|null>} Code page, or null if none.
 */
export async function codePageWithin(file, beginRow) {
  const { index } = file;
  for (let r = beginRow; r >= 0; r = index.parent[r]) {
    if ((index.id[r] === BDT || index.id[r] === BPF) && (await isIs3(file, r))) return IS3_CODE_PAGE;
  }
  const own = fieldTriplets(index.id[beginRow], await logicalData(file, beginRow)).findLast((t) => t.id === 0x01 && t.decoded);
  return own ? codePageOf(own.decoded) : inheritedCodePage(file, beginRow);
}

/**
 * Returns the code page given by the X'01' triplet of the nearest enclosing Begin field that has
 * one, cached per row.
 * @param {object} file File record.
 * @param {number} row Field row (its own triplets are not considered).
 * @param {(row: number) => Promise<Uint8Array>} [read] Field reader (a sequentialReader in scans).
 * @returns {Promise<{id: string|null, number: number|null}|null>} Code page, or null if none.
 */
export async function inheritedCodePage(file, row, read = (r) => fieldData(file, r)) {
  const { index } = file;
  if (!file.inheritedCodePages) file.inheritedCodePages = new Map();
  const cache = file.inheritedCodePages;
  // IS/3 has no inheritance: an X'01' on a Begin field (also on the BDT) is ignored and the
  // default is CCSID 500 (MO:DCA "IS/3", X'01' rules; test report finding 4).
  for (let r = index.parent[row]; r >= 0; r = index.parent[r]) {
    if ((index.id[r] === BDT || index.id[r] === BPF) && (await isIs3(file, r, read))) return IS3_CODE_PAGE;
  }
  const chain = [];
  let found = null;
  for (let r = index.parent[row]; r >= 0; r = index.parent[r]) {
    if (cache.has(r)) {
      found = cache.get(r);
      break;
    }
    chain.push(r);
    // With several X'01' on a Begin field, the last one applies to the fields it encloses (the
    // first may apply to its own parameters; MO:DCA X'01' semantics, test report finding 4).
    const own = fieldTriplets(index.id[r], await logicalData(file, r, read)).findLast((t) => t.id === 0x01 && t.decoded);
    if (own) {
      found = codePageOf(own.decoded);
      break;
    }
  }
  for (const r of chain) cache.set(r, found);
  return found;
}

/** The IS/3 default encoding: CCSID 500 (CPGID 500, GCSGID 697). */
export const IS3_CODE_PAGE = Object.freeze({ id: codePageIdFromCcsid(500), number: 500, ccsid: 500 });

/**
 * Tells whether a Begin Print File or Begin Document declares the MO:DCA interchange set IS/3
 * (MO:DCA Interchange Set triplet X'18': type X'01', identifier X'0D00'), cached per row.
 * @param {object} file File record.
 * @param {number} row Row of the BPF or BDT.
 * @param {(row: number) => Promise<Uint8Array>} [read] Field reader.
 * @returns {Promise<boolean>} True for IS/3.
 */
export async function isIs3(file, row, read = (r) => fieldData(file, r)) {
  if (!file.is3) file.is3 = new Map();
  if (!file.is3.has(row)) {
    const t = fieldTriplets(file.index.id[row], await logicalData(file, row, read)).find((x) => x.id === 0x18);
    const d = t?.raw;
    file.is3.set(row, Boolean(d && d.length >= 5 && d[2] === 0x01 && d[3] === 0x0d && d[4] === 0x00));
  }
  return file.is3.get(row);
}

/**
 * Describes what a field belongs to: the Begin field that directly encloses it.
 * @param {object} file File record.
 * @param {number} row Field row.
 * @param {(row: number) => Promise<Uint8Array>} [read] Field reader (a sequentialReader in scans).
 * @returns {Promise<{ownerType: string, ownerRef: number|null, ownerName: string|null, pageNumber: number|null}>}
 *   Owner type ('page', 'pageGroup', 'document', 'printFile', 'overlay', 'resource', 'object' for
 *   other Begin fields, 'file' at top level), its row and name, and the page the field is on.
 */
export async function ownerOf(file, row, read = (r) => fieldData(file, r)) {
  const { index } = file;
  const parent = index.parent[row];
  const page = enclosingPage(file, row);
  if (parent < 0) return { ownerType: 'file', ownerRef: null, ownerName: null, pageNumber: null };
  return {
    ownerType: OWNER_TYPES.get(index.id[parent]) ?? 'object',
    ownerRef: parent,
    ownerName: ebcdicName(await read(parent), 0, 8),
    pageNumber: page?.pageNumber ?? null,
  };
}

/**
 * The characters of IBM's invariant character set GCSGID 640 (A–Z, a–z, 0–9, blank and
 * + < = > % & * " ' ( ) , _ - . / : ; ?): the only ones a GCSGID 640 declaration allows.
 */
export const INVARIANT_640 = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 +<=>%&*"\'(),_-./:;?');

/**
 * The characters of IBM's Latin-1 character set GCSGID 697: the printable characters of ISO
 * 8859-1 (U+0020–U+007E, U+00A0–U+00FF), with the required space and the syllable hyphen of its
 * code pages (S544-3802-02, code page 500). It has no euro sign (code review on 2.0.5 F-01, TLE
 * test report on 2.0.5 finding 03).
 * @param {string} c One character.
 * @returns {boolean} True if GCSGID 697 has it.
 */
const inLatin1 = (c) => (c >= ' ' && c <= '~') || (c >= '\u00a0' && c <= '\u00ff');

/**
 * The characters of GCSGID 695: those of 697 with the euro sign in place of the international
 * currency sign (S544-3802-02, code page 1148; CCSIDs 1140–1149).
 * @param {string} c One character.
 * @returns {boolean} True if GCSGID 695 has it.
 */
const inLatin1Euro = (c) => c === '€' || (c !== '¤' && inLatin1(c));

/** Character sets neoAFP checks (640, 695, 697) or that allow every character of the code page. */
export const CHECKED_CHARACTER_SETS = new Set([640, 695, 697, 0xffff]);

/**
 * The first character of a text that the declared character set does not allow (GCSGID 640, 695
 * and 697 are known; test report 8 finding 02).
 * @param {{gcsgid?: number}|null} cp Code page in force.
 * @param {string} text Text.
 * @returns {string|null} The character, or null.
 */
export function outsideCharacterSet(cp, text) {
  if (cp?.gcsgid === 640) return [...text].find((c) => !INVARIANT_640.has(c)) ?? null;
  if (cp?.gcsgid === 697) return [...text].find((c) => !inLatin1(c)) ?? null;
  if (cp?.gcsgid === 695) return [...text].find((c) => !inLatin1Euro(c)) ?? null;
  return null;
}

/**
 * Tells whether a code page declares a character set neoAFP cannot check text against.
 * @param {{gcsgid?: number}|null} cp Code page in force.
 * @returns {boolean} True for a GCSGID other than 640, 695, 697 and X'FFFF' (and not the CCSID form).
 */
export function uncheckedCharacterSet(cp) {
  const g = cp?.gcsgid;
  return g !== undefined && g !== null && g !== 0 && !CHECKED_CHARACTER_SETS.has(g);
}
