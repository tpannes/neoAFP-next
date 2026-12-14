/**
 * Include Page (IPG, MO:DCA "Include Page", T280): PgName (8), reserved (8), IPgFlgs (1), then
 * triplets — Fully Qualified Name type X'83' (the document that holds the page; mandatory), type
 * X'01' (replaces PgName), Object Offset X'5A' with ObjTpe X'AF' (number of pages before the page
 * in that document; PgName is then ignored). The page is carried in a document in the print
 * file's resource group. An IPG in page state makes the included page part of the containing
 * page (drawn into it); an IPG in document or page-group state adds a page to the page sequence,
 * which neoAFP does not do — workspace reports such IPGs instead of ignoring them.
 */

import { childRows } from '../modca/access.js';
import { u, ebcdicName } from '../modca/bytes.js';
import { readCommonTriplets } from '../modca/structures.js';
import { beginNameText, fqnText, nameText } from '../modca/index-target.js';
import { fieldTriplets, segmentedData } from '../meta/owner.js';

const BRG = 0xd3a8c6;
const BDT = 0xd3a8a8;
const BPG = 0xd3a8af;
const IPG = 0xd3afaf;

/**
 * Reads an Include Page field.
 * @param {Uint8Array} d IPG data.
 * @returns {{name: string, document: string|null, offset: number|null}} Page name, document name
 *   and page offset (null when not given).
 */
export function decodeIncludePage(d) {
  const triplets = d.subarray(17);
  const t = readCommonTriplets(triplets);
  let offset = null;
  for (let i = 0; i + 1 < triplets.length;) {
    const tl = triplets[i];
    if (tl < 2) break;
    // The 12-byte form adds ObjOffHi, the high 32 bits (code review on 2.0.6 finding 07).
    if (triplets[i + 1] === 0x5a && tl >= 8 && triplets[i + 2] === 0xaf) offset = (tl >= 12 ? u(triplets, i + 8, 4) * 2 ** 32 : 0) + u(triplets, i + 4, 4);
    i += tl;
  }
  return { name: t.names[0x01] ?? ebcdicName(d, 0, 8), document: t.names[0x83] ?? null, offset };
}

/**
 * Lists the Begin Page rows of a document in order (inside its page groups too).
 * @param {object} index Field index.
 * @param {number} bdt Begin Document row.
 * @returns {number[]} Begin Page rows.
 */
function pagesOf(index, bdt) {
  const out = [];
  const walk = (row) => {
    for (const c of childRows(index, row)) {
      if (index.id[c] === BPG) out.push(c);
      else if (index.end[c] >= 0) walk(c);
    }
  };
  walk(bdt);
  return out;
}

/**
 * Tells whether a Begin field goes by a name: its replacing name (FQN X'01') exactly, else its
 * token without padding blanks (as findIndexed compares).
 * @param {object} file File record.
 * @param {number} row Begin row.
 * @param {string} name Name.
 * @returns {Promise<boolean>} True if it does.
 */
async function goesBy(file, row, name) {
  const key = await beginNameText(file, row);
  return key !== null && (key === `F:${name}` || key === `T:${nameText(name)}`);
}

/**
 * Finds the page an IPG refers to: a document in a resource group of the file, by name (any
 * document when the IPG names none), then the page by offset or by name.
 * @param {object} file File record.
 * @param {{name: string, document: string|null, offset: number|null}} ipg Include Page values.
 * @param {number|null} [ipgRow] Row of the IPG: its names are then read in the code page in force
 *   at each of them (TLE test report on 2.0.5 finding 10).
 * @returns {Promise<number|null>} Begin Page row, or null.
 */
export async function findIncludedPage(file, ipg, ipgRow = null) {
  const { index } = file;
  let pageName = ipg.name;
  let documentName = ipg.document;
  if (ipgRow !== null) {
    // The page name the IPG goes by (its FQN X'01', else its token) and the document name (FQN
    // X'83'), each in its code page; a name in a code page neoAFP cannot read finds nothing.
    const key = await beginNameText(file, ipgRow);
    pageName = key === null ? null : key.slice(2);
    const doc = await fqnText(file, ipgRow, fieldTriplets(IPG, await segmentedData(file, ipgRow)), [0x83]);
    if (doc && doc.text === null) return null;
    documentName = doc ? doc.text : null;
  }
  if (pageName === null && ipg.offset === null) return null;
  for (let row = 0; row < index.count; row++) {
    if (index.id[row] !== BDT) continue;
    let inGroup = false;
    for (let p = index.parent[row]; p >= 0; p = index.parent[p]) if (index.id[p] === BRG) inGroup = true;
    if (!inGroup) continue;
    // A document or page goes by its name: the FQN X'01' when it has one, which replaces the
    // token, else the token (MO:DCA BPG/BDT; TLE test report on 2.0.5 finding 09).
    if (documentName && !(await goesBy(file, row, documentName))) continue;
    const pages = pagesOf(index, row);
    if (ipg.offset !== null) return pages[ipg.offset] ?? null;
    for (const p of pages) if (await goesBy(file, p, pageName)) return p;
  }
  return null;
}
