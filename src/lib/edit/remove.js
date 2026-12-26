/**
 * Removing pages and documents (feature 002-afp-editor, US4, FR-030–FR-035, research E8).
 *
 * A removed page leaves the copy from Begin Page to End Page, a removed document from Begin
 * Document to End Document (session op `removeRange`). A page group whose pages are all removed
 * goes too, with its TLEs, NOPs and other fields, except the Invoke Medium Map, Link Logical
 * Element and Resource Environment Group fields in it, which stay where they are (then outside a group): they still apply to the
 * pages after them (FR-032). Index Elements of a document index that name a removed page or page
 * group leave the index (task T043, first part). The last page and the last document of the
 * file cannot be removed (`lastPage`, `lastDocument`), nor a page an Include Page field still
 * refers to (`includedPage`, FR-035).
 *
 * Resources (FR-033, E8): an inline resource of the file is offered for removal when the
 * original used it and the copy no longer does. "Used" is decided conservatively by name: a
 * resource counts as used when its name (EBCDIC, padded or not; ASCII; UTF-16BE; in upper or lower
 * case, as the lookup does not tell them apart) occurs in a field of the kept file that can refer
 * to resources (all fields except Begin, End, data, NOP and TLE fields; the segments of a segmented
 * field are one field), or in such a field of another used resource (fonts of an overlay, objects of a page
 * segment, overlays of a form definition). Form definitions are always kept and always count as
 * users. A name that happens to occur elsewhere only keeps a resource: nothing in use is offered.
 */

import { ebcdicName } from '../modca/bytes.js';
import { lastSegment } from '../modca/field-index.js';
import { isContinuation, logicalData, segmentedData } from '../meta/owner.js';
import { NotAllowedError, tleEdits } from './tle-edit.js';
import { indexTargets } from './doc-index.js';
import { decodeIncludePage, findIncludedPage } from '../render/include-page.js';
import { documentOfIndex } from '../modca/index-target.js';
import { encodeText } from '../codepages/encode.js';
import { insertGone } from './session.js';
import { carriedNops } from './nop-edit.js';

const BDT = 0xd3a8a8;
const BNG = 0xd3a8ad;
const BPG = 0xd3a8af;
const BRG = 0xd3a8c6;
const BRS = 0xd3a8ce;
/** Begin Document Index. */
const BDI = 0xd3a8a7;
const IMM = 0xd3abcc;
const LLE = 0xd3b490;
/** Begin Resource Environment Group. */
const BSG = 0xd3a8d9;
const IPG = 0xd3afaf;
const NOP = 0xd3eeee;
const TLE = 0xd3a090;

/**
 * The End row of a Begin field (its last segment's End), or the field itself.
 * @param {object} index Field index.
 * @param {number} row Begin row.
 * @returns {number} Row.
 */
function endOf(index, row) {
  const end = index.end[row];
  return end >= 0 ? end : lastSegment(index, row);
}

/**
 * Tells whether a row lies in the file's resource groups.
 * @param {object} index Field index.
 * @param {number} row Row.
 * @returns {boolean} True inside a Begin Resource Group.
 */
function inResourceGroup(index, row) {
  for (let r = index.parent[row]; r >= 0; r = index.parent[r]) if (index.id[r] === BRG) return true;
  return false;
}

/**
 * The documents of the file in order, numbered as getFileDetails lists them (also those kept in
 * resource groups for Include Page, which cannot be removed).
 * @param {object} index Field index.
 * @returns {number[]} Begin Document rows.
 */
export function allDocumentRows(index) {
  const out = [];
  for (let r = 0; r < index.count; r++) if (index.id[r] === BDT && !isContinuation(index, r)) out.push(r);
  return out;
}

/**
 * The documents of the file's page sequence (not those kept in resource groups), in order.
 * @param {object} index Field index.
 * @returns {number[]} Begin Document rows.
 */
export function documentRows(index) {
  return allDocumentRows(index).filter((r) => !inResourceGroup(index, r));
}

/**
 * The ranges a session removes, as a test per row.
 * @param {{ranges?: [number, number][]}} state Folded state.
 * @returns {(row: number) => boolean} True for a removed row.
 */
function removedTest(state) {
  // Overlapping ranges joined first: a document's range encloses ranges of its pages removed
  // before, and the binary search needs disjoint ranges (re-review on 3.0.0-beta.12, 01).
  const ranges = [];
  for (const [from, to] of [...(state.ranges ?? [])].sort((a, b) => a[0] - b[0])) {
    const last = ranges.at(-1);
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else ranges.push([from, to]);
  }
  return (row) => {
    let lo = 0;
    let hi = ranges.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ranges[mid][0] > row) hi = mid - 1;
      else if (ranges[mid][1] < row) lo = mid + 1;
      else return true;
    }
    return false;
  };
}

/**
 * The pages (numbers, 1-based) the session removes, with those of removed documents.
 * @param {object} file File record.
 * @param {{ranges?: [number, number][]}} state Folded state.
 * @returns {number[]} Page numbers, ascending.
 */
export function removedPages(file, state) {
  if (!state.ranges?.length) return [];
  const removed = removedTest(state);
  const out = [];
  file.index.pages.forEach((row, i) => { if (removed(row)) out.push(i + 1); });
  return out;
}

/**
 * The documents (numbers, 1-based, in file order) the session removes.
 * @param {object} file File record.
 * @param {{ranges?: [number, number][]}} state Folded state.
 * @returns {number[]} Document numbers.
 */
export function removedDocuments(file, state) {
  if (!state.ranges?.length) return [];
  const removed = removedTest(state);
  return allDocumentRows(file.index).flatMap((row, i) => (removed(row) ? [i + 1] : []));
}

/**
 * The pages Include Page fields of the kept file refer to (FR-035): found as the renderer finds
 * them (findIncludedPage: a document of a resource group by its replacing name or token, the page
 * by offset or name), so a page of another document with the same names is not taken for it
 * (re-review on 3.0.0-beta.12, 06). An IPG that finds no page there holds the pages of the
 * file's documents it names, by name or by document and position, as before.
 * @param {object} file File record.
 * @param {(row: number) => boolean} removed Removed rows.
 * @returns {Promise<Set<number>>} Begin Page rows.
 */
async function includedPages(file, removed) {
  const { index } = file;
  const out = new Set();
  const targets = [];
  for (let r = 0; r < index.count; r++) {
    if (index.id[r] !== IPG || removed(r) || isContinuation(index, r)) continue;
    const ipg = decodeIncludePage(await segmentedData(file, r));
    const page = await findIncludedPage(file, ipg, r);
    if (page !== null && page !== undefined) out.add(page);
    else targets.push(ipg);
  }
  if (!targets.length) return out;
  const nameOf = async (row) => ebcdicName(await logicalData(file, row), 0, 8);
  for (const bdt of documentRows(index)) {
    const docName = await nameOf(bdt);
    const end = endOf(index, bdt);
    const pages = index.pages.filter((p) => p > bdt && p < end);
    for (const [i, p] of pages.entries()) {
      const name = await nameOf(p);
      const hit = targets.some(({ document: inDoc, offset, name: target }) => (inDoc
        ? inDoc.trim() === docName && (offset !== null ? offset === i : target?.trim() === name)
        : target?.trim() === name));
      if (hit) out.add(p);
    }
  }
  return out;
}

/**
 * The ranges a removal of pages adds: the pages, page groups left without pages (without their
 * IMM and LLE fields), and the Index Elements naming them.
 * @param {object} file File record.
 * @param {number[]} pageRows Begin Page rows to remove.
 * @param {(row: number) => boolean} removed Rows removed already.
 * @returns {Promise<[number, number][]>} Ranges.
 */
async function pageRanges(file, pageRows, removed) {
  const { index } = file;
  const gone = new Set(pageRows);
  const isGone = (row) => removed(row) || gone.has(row);
  const ranges = pageRows.map((p) => [p, endOf(index, p)]);
  // Page groups, innermost first: removed when no page in them stays.
  const groups = new Set();
  for (const p of pageRows) for (let r = index.parent[p]; r >= 0; r = index.parent[r]) if (index.id[r] === BNG) groups.add(r);
  const goneGroups = new Set();
  for (const g of [...groups].sort((a, b) => b - a)) {
    const end = endOf(index, g);
    const keeps = index.pages.some((p) => p > g && p < end && !isGone(p));
    if (keeps) continue;
    goneGroups.add(g);
  }
  // Outermost removed groups: each one range, except the IMM, LLE and REG fields directly or
  // deeper in it outside pages, which stay.
  for (const g of goneGroups) {
    let outer = false;
    for (let r = index.parent[g]; r >= 0; r = index.parent[r]) if (goneGroups.has(r)) outer = true;
    if (outer) continue;
    const end = endOf(index, g);
    let from = g;
    for (let r = g; r <= end; r++) {
      const kept = index.id[r] === IMM || index.id[r] === LLE || index.id[r] === BSG;
      if (kept && !inPage(index, r)) {
        if (r > from) ranges.push([from, r - 1]);
        from = (index.id[r] === BSG ? endOf(index, r) : lastSegment(index, r)) + 1;
        r = from - 1;
      }
    }
    if (from <= end) ranges.push([from, end]);
  }
  // Index Elements of removed pages and groups.
  const objects = new Set([...pageRows, ...goneGroups]);
  for (const t of await indexTargets(file)) if (objects.has(t.begin) && !removed(t.row)) ranges.push([t.row, lastSegment(index, t.row)]);
  return ranges;
}

/**
 * Tells whether a row lies inside a page.
 * @param {object} index Field index.
 * @param {number} row Row.
 * @returns {boolean} True inside Begin Page … End Page.
 */
function inPage(index, row) {
  for (let r = index.parent[row]; r >= 0; r = index.parent[r]) if (index.id[r] === BPG) return true;
  return false;
}

/**
 * Removes pages (FR-030, FR-032, FR-035) as one change.
 * @param {object} ctx Context ({file, session, isCurrent}).
 * @param {number[]} pageNumbers Pages (1-based).
 * @param {string} [label] Text for the change list.
 * @returns {Promise<number>} Number of pages removed.
 * @throws {NotAllowedError} Reasons `unknownPage`, `lastPage`, `includedPage` (field `page`).
 */
export async function removePages(ctx, pageNumbers, label) {
  const { file } = ctx;
  const { index } = file;
  const state = ctx.session.fold();
  const removed = removedTest(state);
  const rows = [];
  for (const n of [...new Set(pageNumbers)].sort((a, b) => a - b)) {
    const row = index.pages[n - 1];
    if (!Number.isInteger(n) || row === undefined) throw Object.assign(new NotAllowedError(`no page ${n}`, 'unknownPage'), { page: n });
    if (!removed(row)) rows.push(row);
  }
  if (!rows.length) return 0;
  if (index.pages.every((p) => removed(p) || rows.includes(p))) throw new NotAllowedError('the last page cannot be removed', 'lastPage');
  // Include Page fields on pages removed with these do not hold them (test report on
  // 3.0.0-beta.12 F-10).
  const goingNow = rows.map((p) => [p, endOf(index, p)]);
  const included = await includedPages(file, (r) => removed(r) || goingNow.some(([a, b]) => r >= a && r <= b));
  const hit = rows.find((r) => included.has(r));
  if (hit !== undefined) throw Object.assign(new NotAllowedError('an Include Page field refers to this page', 'includedPage'), { page: index.pages.indexOf(hit) + 1 });
  const ranges = await pageRanges(file, rows, removed);
  checkCurrent(ctx);
  const pages = rows.map((r) => index.pages.indexOf(r) + 1);
  const tles = tlesIn(ctx, ranges);
  ctx.session.apply({ kind: 'pages.remove', label: label ?? `− ${pages.join(', ')}`, ops: ranges.map(([from, to]) => ({ op: 'removeRange', from, to })), data: { pages, tles } });
  showTles(ctx, tles);
  return rows.length;
}

/**
 * Removes documents (FR-031) as one change, with the Index Elements of other documents' indexes
 * that name their pages (an index inside a removed document goes with it).
 * @param {object} ctx Context.
 * @param {number[]} documentNumbers Documents (1-based, in the order getFileDetails lists them).
 * @param {string} [label] Text for the change list.
 * @returns {Promise<number>} Number of documents removed.
 * @throws {NotAllowedError} Reasons `unknownDocument`, `lastDocument`, `includedPage`.
 */
export async function removeDocuments(ctx, documentNumbers, label) {
  const { file } = ctx;
  const { index } = file;
  const state = ctx.session.fold();
  const removed = removedTest(state);
  const all = allDocumentRows(index);
  const docs = documentRows(index);
  const rows = [];
  for (const n of [...new Set(documentNumbers)].sort((a, b) => a - b)) {
    const row = all[n - 1];
    if (!Number.isInteger(n) || row === undefined || !docs.includes(row)) throw new NotAllowedError(`no document ${n}`, 'unknownDocument');
    if (!removed(row)) rows.push(row);
  }
  if (!rows.length) return 0;
  if (docs.every((d) => removed(d) || rows.includes(d))) throw new NotAllowedError('the last document cannot be removed', 'lastDocument');
  const ranges = rows.map((r) => [r, endOf(index, r)]);
  const inRemoved = (row) => ranges.some(([a, b]) => row >= a && row <= b);
  // No page left: refused as for pages.
  if (index.pages.every((p) => removed(p) || inRemoved(p))) throw new NotAllowedError('the last page cannot be removed', 'lastPage');
  const included = await includedPages(file, (r) => removed(r) || inRemoved(r));
  const hit = index.pages.find((p) => inRemoved(p) && included.has(p));
  if (hit !== undefined) throw Object.assign(new NotAllowedError('an Include Page field refers to a page of this document', 'includedPage'), { page: index.pages.indexOf(hit) + 1 });
  for (const t of await indexTargets(file)) if (inRemoved(t.begin) && !inRemoved(t.row) && !removed(t.row)) ranges.push([t.row, lastSegment(index, t.row)]);
  // A document index before its document (MO:DCA print file: BDI … EDI right before the BDT it
  // indexes) goes with it, with its index TLEs (test report on 3.0.0-beta.12 F-05).
  for (let bdi = 0; bdi < index.count; bdi++) {
    if (index.id[bdi] !== BDI || removed(bdi) || inRemoved(bdi)) continue;
    if (rows.includes(await documentOfIndex(file, bdi))) ranges.push([bdi, endOf(index, bdi)]);
  }
  // NOPs at the start of the document stay with the file (maintainer decision 2026-12-16).
  const carried = await carriedNops(ctx, rows, (r) => removed(r) || inRemoved(r));
  checkCurrent(ctx);
  const documents = rows.map((r) => all.indexOf(r) + 1);
  const tles = tlesIn(ctx, ranges);
  ctx.session.apply({
    kind: 'documents.remove', label: label ?? `− ${documents.join(', ')}`,
    ops: [...ranges.map(([from, to]) => ({ op: 'removeRange', from, to })), ...carried.ops],
    data: { documents, tles, ...(carried.nops.length ? { nops: carried.nops } : {}) },
  });
  showTles(ctx, tles);
  return rows.length;
}

/**
 * Whether removed pages change which pages share a sheet (FR-034): some sheet holds removed and
 * kept pages.
 * @param {{count: number, firstPage: Int32Array}} layout Sheet layout (workspace getSheetLayout).
 * @param {number} pageCount Pages of the file.
 * @param {Set<number>} removed Removed page numbers.
 * @returns {boolean} True when the sheets of the copy differ.
 */
export function sheetLayoutChanges(layout, pageCount, removed) {
  if (!removed.size) return false;
  for (let s = 0; s < layout.count; s++) {
    const first = layout.firstPage[s];
    const next = s + 1 < layout.count ? layout.firstPage[s + 1] : pageCount + 1;
    if (next - first < 2) continue;
    let gone = 0;
    for (let p = first; p < next; p++) if (removed.has(p)) gone++;
    if (gone && gone < next - first) return true;
  }
  return false;
}

/**
 * The TLEs of the file in removed ranges, as deletions (the TLE browser shows them deleted; undo
 * brings them back with their values).
 * @param {object} ctx Context (with `store`, the file's TLEs, when known).
 * @param {[number, number][]} ranges Removed ranges.
 * @returns {{i: number, value: null}[]} Deleted TLEs.
 */
function tlesIn(ctx, ranges) {
  const { store } = ctx;
  if (!store) return [];
  const edits = tleEdits(ctx.session);
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out = [];
  for (let i = 0; i < store.count; i++) {
    const row = store.row[i];
    if (edits.values.get(i) === null) continue;
    if (sorted.some(([a, b]) => row >= a && row <= b)) out.push({ i, value: null });
  }
  // TLEs added in the removed parts go with them (the copy drops inserts there, session.js
  // applyRanges): the table shows them deleted instead of keeping them until saving.
  const after = addedTlePlaces(ctx.session);
  for (const [key, a] of edits.added) {
    const row = after.get(key);
    if (a.value !== null && row !== undefined && insertGone(sorted, row, ctx.session.ownerOf)) out.push({ key, value: null });
  }
  return out;
}

/**
 * The field rows the pending added TLEs follow.
 * @param {import('./session.js').EditSession} session Session.
 * @returns {Map<string, number>} Key → row.
 */
export function addedTlePlaces(session) {
  const out = new Map();
  for (const change of session.active) for (const o of change.ops ?? []) if (o.op === 'insert' && o.key) out.set(o.key, o.after);
  return out;
}

/**
 * Updates the TLE table shown for deleted TLEs.
 * @param {object} ctx Context (with `table` when the TLE table is built).
 * @param {{i?: number, key?: string}[]} tles Deleted TLEs (of the file, or added ones by key).
 * @returns {void}
 */
function showTles(ctx, tles) {
  if (!ctx.table || !tles.length) return;
  const edits = tleEdits(ctx.session);
  ctx.table.applyEdits(edits, new Set(tles.map((t) => (t.key ? edits.added.get(t.key)?.row : ctx.table.rowOfTle[t.i])).filter((r) => r !== undefined)));
}

/**
 * Checks that the session is still the file's before a change is applied.
 * @param {object} ctx Context.
 * @returns {void}
 */
function checkCurrent(ctx) {
  if (ctx.isCurrent && !ctx.isCurrent()) throw Object.assign(new Error('the edit session ended'), { code: 'notEditing' });
}

// ------------------------------------------------------------------ resources (FR-033)

/**
 * Tells whether a field can refer to resources by name: not a Begin, End or data field, no NOP or TLE.
 * @param {number} id Field identifier.
 * @returns {boolean} True for descriptors, maps, includes and the like.
 */
function mayRefer(id) {
  // A Begin Resource names the fonts linked to its font (FQN X'7E'; test report on
  // 3.0.0-beta.12 F-07).
  if (id === BRS) return true;
  const type = (id >> 8) & 0xff;
  return type !== 0xa8 && type !== 0xa9 && type !== 0xee && id !== NOP && id !== TLE;
}

/** Bytes with the small letters of EBCDIC and ASCII made capital ones; the others as they are. */
const CAPITAL = Uint8Array.from({ length: 256 }, (_, b) => {
  if (b >= 0x61 && b <= 0x7a) return b - 0x20;
  if ((b >= 0x81 && b <= 0x89) || (b >= 0x91 && b <= 0x99) || (b >= 0xa2 && b <= 0xa9)) return b + 0x40;
  return b;
});

/**
 * The byte forms a resource name may be written in, with capital letters (see CAPITAL).
 * @param {string[]} names Names (lookup name, shown name, Begin name).
 * @returns {Promise<Uint8Array[]>} Encodings.
 */
async function nameForms(names) {
  const out = [];
  for (const name of new Set(names.filter(Boolean).flatMap((n) => [n.trim().toUpperCase(), n.trim().toLowerCase()]))) {
    if (!name) continue;
    try {
      const e = await encodeText('ebcdic-500', name);
      out.push(e);
      if (e.length < 8) out.push(Uint8Array.from([...e, ...new Array(8 - e.length).fill(0x40)]));
    } catch { /* not EBCDIC */ }
    out.push(new TextEncoder().encode(name));
    const utf16 = new Uint8Array(name.length * 2);
    for (let i = 0; i < name.length; i++) {
      utf16[2 * i] = name.charCodeAt(i) >> 8;
      utf16[2 * i + 1] = name.charCodeAt(i) & 0xff;
    }
    out.push(utf16);
  }
  return out.map((form) => form.map((b) => CAPITAL[b]));
}

/**
 * Finds which of a set of resources the fields of a range name. Bytes that only look like a name
 * count too: they keep a resource that could go.
 * @param {object} file File record.
 * @param {number} from First row.
 * @param {number} to Last row.
 * @param {(row: number) => boolean} removed Removed rows.
 * @param {Map<number, {bytes: Uint8Array, owner: *}[]>} byPrefix Name forms by their first two bytes.
 * @param {(owner: *, row: number) => void} hit Called with the owner of each form found.
 * @returns {Promise<void>} Resolves when done.
 */
async function scanNames(file, from, to, removed, byPrefix, hit) {
  const { index } = file;
  for (let row = from; row <= to; row++) {
    // The segments of a field are read with the first one: a name can be split between them.
    if (!mayRefer(index.id[row]) || removed(row) || isContinuation(index, row)) continue;
    const data = await segmentedData(file, row);
    for (let i = 0; i + 1 < data.length; i++) {
      const list = byPrefix.get((CAPITAL[data[i]] << 8) | CAPITAL[data[i + 1]]);
      if (!list) continue;
      for (const { bytes, owner } of list) {
        if (i + bytes.length > data.length) continue;
        let k = 2;
        while (k < bytes.length && CAPITAL[data[i + k]] === bytes[k]) k++;
        if (k >= bytes.length) hit(owner, row);
      }
    }
  }
}

/**
 * Name forms by their first two bytes.
 * @param {{forms: Uint8Array[]}[]} resources Resources.
 * @param {(resource: object, i: number) => *} ownerOf What stands for a resource in the result.
 * @returns {Map<number, {bytes: Uint8Array, owner: *}[]>} Forms.
 */
function formsByPrefix(resources, ownerOf) {
  const out = new Map();
  resources.forEach((r, i) => {
    for (const bytes of r.forms) {
      if (bytes.length < 2) continue;
      const key = (bytes[0] << 8) | bytes[1];
      if (!out.has(key)) out.set(key, []);
      out.get(key).push({ bytes, owner: ownerOf(r, i) });
    }
  });
  return out;
}

/**
 * The inline resources of a file used by its kept part.
 * @param {object} file File record.
 * @param {{beginRow: number, from: number, to: number, forms: Uint8Array[], formdef: boolean}[]} resources
 *   Inline resources with their ranges and name forms.
 * @param {(row: number) => boolean} removed Removed rows.
 * @returns {Promise<Set<number>>} Positions in `resources` of the used ones.
 */
async function usedResources(file, resources, removed) {
  const { index } = file;
  const byPrefix = formsByPrefix(resources, (r, k) => k);
  const sorted = resources.map((r, k) => [r.from, r.to, k]).sort((a, b) => a[0] - b[0]);
  const ownerOf = (row) => {
    for (const [from, to, k] of sorted) if (row >= from && row <= to) return k;
    return -1;
  };
  const used = new Set();
  const queue = [];
  const mark = (k) => {
    if (used.has(k)) return;
    used.add(k);
    queue.push(k);
  };
  // Form definitions always count as users.
  resources.forEach((r, k) => { if (r.formdef) mark(k); });
  const scanRows = (from, to) => scanNames(file, from, to, removed, byPrefix, (k, row) => { if (ownerOf(row) !== k) mark(k); });
  // The kept file outside the inline resources.
  let row = 0;
  for (const [from, to] of sorted) {
    if (from > row) await scanRows(row, from - 1);
    row = Math.max(row, to + 1);
  }
  if (row < index.count) await scanRows(row, index.count - 1);
  // Resources used by used resources.
  while (queue.length) {
    const k = queue.shift();
    await scanRows(resources[k].from, resources[k].to);
  }
  return used;
}

/**
 * The inline resources only removed parts used (FR-033): used by the original, not by the copy.
 * @param {object} file File record.
 * @param {{ranges?: [number, number][]}} state Folded state.
 * @param {{id: string, type: string, name: string, displayName?: string|null, beginRow: number}[]} entries
 *   Inline resources of the file (catalog entries).
 * @returns {Promise<{id: string, type: string, name: string, from: number, to: number}[]>} Resources
 *   that may be removed, with the rows they take (their Begin Resource … End Resource).
 */
export async function orphanResources(file, state, entries) {
  if (!state.ranges?.length || !entries.length) return [];
  const removed = removedTest(state);
  const resources = await inlineResources(file, entries);
  const before = await usedResources(file, resources, () => false);
  const after = await usedResources(file, resources, removed);
  const offered = resources
    .filter((r, k) => before.has(k) && !after.has(k) && !r.formdef && !removed(r.from))
    .map((r) => ({ id: r.entry.id, type: r.entry.type, name: r.entry.displayName ?? r.entry.name, from: r.from, to: r.to }));
  // Not one a resource that stays anyway refers to (e.g. an overlay no page uses).
  return removableResources(file, state, entries, offered);
}

/**
 * The inline resources of the catalog entries with the rows they take and the forms their names
 * appear in.
 * @param {object} file File record.
 * @param {object[]} entries Catalog entries of the file's inline resources.
 * @returns {Promise<object[]>} Resources ({entry, beginRow, from, to, forms, formdef}).
 */
async function inlineResources(file, entries) {
  const { index } = file;
  const resources = [];
  for (const e of entries) {
    const parent = index.parent[e.beginRow];
    const from = parent >= 0 && index.id[parent] === BRS ? parent : e.beginRow;
    const to = endOf(index, from);
    const names = [e.name, e.displayName, ebcdicName(await logicalData(file, e.beginRow), 0, 8)];
    if (index.id[from] === BRS) names.push(ebcdicName(await logicalData(file, from), 0, 8));
    resources.push({ entry: e, beginRow: e.beginRow, from, to, forms: await nameForms(names), formdef: e.type === 'formDefinition' });
  }
  return resources;
}

/**
 * Of the resources chosen to leave out, those no kept resource needs (FR-033): a resource that
 * stays in the copy keeps the resources it refers to, also one that was offered (an overlay kept
 * keeps its page segment; re-review on 3.0.0-beta.12, 05).
 * @param {object} file File record.
 * @param {{ranges?: [number, number][]}} state Folded state.
 * @param {object[]} entries Catalog entries of the file's inline resources.
 * @param {{id: string, from: number, to: number}[]} chosen Chosen orphan resources.
 * @returns {Promise<{id: string, from: number, to: number}[]>} Those that may go.
 */
export async function removableResources(file, state, entries, chosen) {
  if (!chosen.length) return chosen;
  const resources = await inlineResources(file, entries);
  const removed = removedTest(state);
  const going = new Set(chosen.map((c) => c.id));
  let changed = true;
  while (changed) {
    changed = false;
    const byPrefix = formsByPrefix(resources.filter((r) => going.has(r.entry.id)), (r) => r.entry.id);
    for (const r of resources) {
      if (going.has(r.entry.id) || removed(r.from)) continue;
      await scanNames(file, r.from, r.to, removed, byPrefix, (id) => { if (id !== r.entry.id && going.delete(id)) changed = true; });
    }
  }
  return chosen.filter((c) => going.has(c.id));
}

/**
 * Resource groups that would be left empty in the copy: every resource in them is removed
 * (unused resources left out on saving, FR-033). Only NOPs may remain in such a group.
 * @param {object} file File record.
 * @param {number[][]} ranges Removed rows [from, to] (inclusive).
 * @returns {number[][]} Ranges of those groups, Begin through End Resource Group.
 */
export function emptiedResourceGroups(file, ranges) {
  const { index } = file;
  const gone = (r) => ranges.some(([a, b]) => r >= a && r <= b);
  const out = [];
  for (let g = 0; g < index.count; g++) {
    if (index.id[g] !== BRG || gone(g)) continue;
    const end = endOf(index, g);
    let resources = 0;
    let kept = false;
    // The group's members: a Begin field with everything through its End, or a single field.
    for (let r = lastSegment(index, g) + 1; r < end && !kept; r = endOf(index, r) + 1) {
      if (index.id[r] === BRS) {
        resources++;
        kept = !gone(r);
      } else if (index.id[r] !== NOP) {
        kept = true;
      }
    }
    if (resources && !kept) out.push([g, end]);
  }
  return out;
}
