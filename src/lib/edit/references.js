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
import { documentOfIndex, documentRows, objectsNamed, beginNameText, nameText, BPG, BNG } from '../modca/index-target.js';
import { fieldData } from '../modca/access.js';
import { tagScope, fieldId, PTOCA_CONTROLS } from '../meta/afp-tagging.js';
import { inheritedCodePage, codePageOf } from '../meta/owner.js';
import { uncheckedCharacterSets } from './check.js';
import { loadCodePage, decode } from '../codepages/index.js';
import { DEFAULT_CODE_PAGE } from '../meta/hex.js';

const TLE = 0xd3a090;
const LLE = 0xd3b490;
const BDI = 0xd3a8a7;
const BOC = 0xd3a892;
const BDT = 0xd3a8a8;
const PTX = 0xd3ee9b;

/**
 * @typedef {object} Reference
 * @property {'afpTag'|'link'|'documentTle'|'damagedInput'|'characterSetUnchecked'|'separateIndex'} kind What it is.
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
 * AFPTags the changes affect: TLE changes (2.0), and removed pages and documents, deleted or
 * deactivated content and changed text (3.0, T043; rewriting the pointers is T094).
 * @param {object} file File record.
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded changes.
 * @param {() => Promise<object[]>} packets Reads the file's XMP packets (metadata.js), of
 *   which the AFP Tagging ones carry `tagging` with resolved targets.
 * @returns {Promise<Reference[]>} One entry per affected tag.
 */
async function taggingRefs(file, state, packets) {
  const { index } = file;
  const removed = new Set();
  /** Replaced rows → the id they get (a deactivated field becomes a NOP). */
  const changed = new Map();
  for (const [row, c] of state.rows) {
    if (c.op === 'remove') removed.add(row);
    else changed.set(row, c.bytes ? idOf(c.bytes) : index.id[row]);
  }
  /** Rows new fields follow → their ids. */
  const inserted = new Map();
  for (const [after, list] of state.inserts) inserted.set(after, list.map((x) => idOf(x.bytes)));
  if (!removed.size && !changed.size && !inserted.size) return [];
  let hasContainer = false;
  for (let r = 0; r < index.count && !hasContainer; r++) hasContainer = index.id[r] === BOC;
  if (!hasContainer) return [];

  const out = [];
  for (const packet of await packets()) {
    if (!packet.tagging) continue;
    const moRow = packet.index;
    // A Metadata Object that is itself left out takes its tags with it.
    if (removed.has(moRow)) continue;
    const visit = (nodes) => {
      for (const n of nodes) {
        for (const tag of n.tags) {
          const reason = tagReason(file, moRow, tag, { removed, changed, inserted });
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
 * Why the changes affect an AFPTag, if they do: its target is gone or no longer of its kind
 * ('target'), bytes inside it changed ('bytes'), a field or control of a kind it counts comes or
 * goes before it ('count'), or a page before its page is removed ('page').
 * @param {object} file File record.
 * @param {number} moRow Row of the Metadata Object.
 * @param {object} tag AFPTag with `target` (afp-tagging.js).
 * @param {{removed: Set<number>, changed: Map<number, number>, inserted: Map<number, number[]>}} ch
 *   Removed rows, replaced rows with their new ids, rows new fields follow with their ids.
 * @returns {'count'|'target'|'bytes'|'page'|null} Reason, or null.
 */
function tagReason(file, moRow, tag, ch) {
  const { index } = file;
  const t = tag.target ?? {};
  const rows = [t.row, t.fromRow, t.toRow].filter((r) => r !== undefined);
  if (rows.some((r) => ch.removed.has(r))) return 'target';
  for (const r of rows) {
    if (!ch.changed.has(r)) continue;
    return ch.changed.get(r) !== index.id[r] ? 'target' : 'bytes';
  }
  const range = tagScope(file, moRow, tag.page);
  if (!range) return null;
  // The page attribute counts pages from the Metadata Object on.
  for (let r = moRow + 1; r < range.from; r++) if (index.id[r] === BPG && ch.removed.has(r)) return 'page';
  // Counting runs from the scope's start to the (last) target. Without a resolved target: the
  // whole scope.
  const last = rows.length ? Math.max(...rows) : range.to + 1;
  const kinds = [tag.begin, tag.end, tag.index].map((x) => x?.id).filter(Boolean);
  for (const kind of new Set(kinds)) {
    if (PTOCA_CONTROLS[kind]) {
      // Controls in text: any removed or changed text before the target may change their count.
      for (const r of ch.removed) if (r >= range.from && r < last && index.id[r] === PTX) return 'count';
      for (const r of ch.changed.keys()) if (r >= range.from && r < last && index.id[r] === PTX) return 'count';
      continue;
    }
    const id = fieldId(kind);
    if (id === null) continue;
    for (const r of ch.removed) if (r >= range.from && r < last && index.id[r] === id) return 'count';
    for (const [r, now] of ch.changed) if (r >= range.from && r < last && (index.id[r] === id) !== (now === id)) return 'count';
    for (const [r, ids] of ch.inserted) if (r >= range.from - 1 && r < last && ids.includes(id)) return 'count';
  }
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
    if (d[at + 1] === 0x02 && length > 4 && d[at + 2] === 0x0c) out.push(await processKey(cp, d[at + 3], d.subarray(at + 4, at + length)));
    at += length;
  }
  return out;
}

/**
 * A process name as a key: a character name (FQN format X'00') as its exact text in the code
 * page in force (report 7 finding 11: no blanks removed); any other format (e.g. X'10', an
 * object identifier) as its bytes (report 7 finding 13).
 * @param {object|null} cp Code page in force.
 * @param {number} format FQN format byte.
 * @param {Uint8Array} bytes Name bytes.
 * @returns {Promise<string>} Key.
 */
async function processKey(cp, format, bytes) {
  // Format first, so a text name never equals the spelling of a binary one (report 8 f. 08).
  if (format !== 0x00) return `${format.toString(16)}:${Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join('')}`;
  // A declared code page neoAFP cannot read: the name cannot be compared (report 8 f. 04).
  if (cp && cp.number !== null && cp.number !== undefined && !cp.id) return UNREADABLE;
  const id = cp?.id ?? DEFAULT_CODE_PAGE;
  await loadCodePage(id);
  return `0:${decode(id, bytes)}`;
}

/** Key of a process name in a code page neoAFP cannot read: it may name any deleted TLE. */
const UNREADABLE = '?';

/**
 * What a link group names, each name decoded in the code page in force at it: process names
 * (FQN X'0C') and the document (X'83'), page (X'87') and page group (X'0D') that qualify them.
 * @param {Uint8Array} d Bytes.
 * @param {number} from First triplet.
 * @param {number} to End of the triplets.
 * @param {object|null} start Code page in force at the start.
 * @returns {Promise<{names: string[], doc: string|null, page: string|null, group: string|null}>} Names.
 */
async function groupNames(d, from, to, start) {
  const out = { names: [], doc: null, page: null, group: null };
  let cp = start;
  for (let at = from; at + 2 <= to && d[at] >= 2 && at + d[at] <= to; at += d[at]) {
    const length = d[at];
    if (d[at + 1] === 0x01 && length >= 6) cp = codePageOf(d[at + 2] === 0 && d[at + 3] === 0 ? { ccsid: (d[at + 4] << 8) | d[at + 5] } : { gcsgid: (d[at + 2] << 8) | d[at + 3], cpgid: (d[at + 4] << 8) | d[at + 5] });
    if (d[at + 1] !== 0x02 || length <= 4) continue;
    const type = d[at + 2];
    if (type === 0x0c) {
      out.names.push(await processKey(cp, d[at + 3], d.subarray(at + 4, at + length)));
      continue;
    }
    if (d[at + 3] !== 0x00) continue;
    const id = cp?.id ?? DEFAULT_CODE_PAGE;
    await loadCodePage(id);
    const text = decode(id, d.subarray(at + 4, at + length));
    if (type === 0x83) out.doc = text;
    else if (type === 0x87) out.page = text;
    else if (type === 0x0d) out.group = text;
  }
  return out;
}

/**
 * The data of a field and of the segments that continue it (segmentation flag X'20', the same
 * identifier in the next fields; test report 5 finding 6).
 * @param {object} file File record.
 * @param {number} row First segment.
 * @returns {Promise<Uint8Array>} Joined data.
 */
async function joinedData(file, row) {
  const { index } = file;
  const parts = [await fieldData(file, row)];
  for (let r = row; (index.flags[r] & 0x20) && r + 1 < index.count && index.id[r + 1] === index.id[row]; r++) parts.push(await fieldData(file, r + 1));
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * Link Logical Elements that name a deleted TLE by its Process Element Name. Each source or
 * target group is resolved with its own qualifiers (test report 5 findings 5 and 8): the
 * document it names (else the LLE's own), the page or page group it names (else any), and the
 * process name; only a deleted TLE that matches all of them counts.
 * @param {object} file File record.
 * @param {{rows: Map<number, object>}} state Folded changes.
 * @param {((row: number) => Promise<number>)|null} tleOwner The table's owner row of a TLE.
 * @returns {Promise<Reference[]>} One entry per LLE and name.
 */
async function linkRefs(file, state, tleOwner) {
  const { index } = file;
  const deleted = [];
  const ancestors = (row, set) => {
    for (let p = row; p >= 0; p = index.parent[p]) if (index.id[p] === BPG || index.id[p] === BNG) set.add(p);
  };
  for (const [row, c] of state.rows) {
    if (c.op !== 'remove' || index.id[row] !== TLE) continue;
    const d = await fieldData(file, row);
    const names = await processNames(d, 0, d.length, await inheritedCodePage(file, row));
    if (!names.length) continue;
    // The pages and page groups the TLE belongs to: where it stands, and for a TLE in a document
    // index the page or group the index assigns it (test report 6 finding 3).
    const owners = new Set();
    ancestors(index.parent[row], owners);
    const logical = tleOwner ? await tleOwner(row) : -1;
    if (logical >= 0) {
      // Also an Include Page the index assigns the TLE to (report 7 finding 2).
      owners.add(logical);
      ancestors(logical, owners);
    }
    deleted.push({ doc: await documentOfField(file, row), owners, names });
  }
  // Removed pages, page groups and documents a link may name (3.0, T043).
  const gone = (row) => state.rows.get(row)?.op === 'remove';
  let objectsGone = false;
  for (const [row, c] of state.rows) if (c.op === 'remove' && [BPG, BNG, BDT].includes(index.id[row])) { objectsGone = true; break; }
  if (!deleted.length && !objectsGone) return [];
  const out = [];
  for (let row = 0; row < index.count; row++) {
    if (index.id[row] !== LLE) continue;
    if (row > 0 && index.id[row - 1] === LLE && (index.flags[row - 1] & 0x20)) continue; // a later segment
    const d = await joinedData(file, row);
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
    const own = await documentOfField(file, row);
    const found = new Set();
    for (const g of groups) {
      if (g.fn !== 0x02 && g.fn !== 0x03) continue;
      const q = await groupNames(d, g.from, g.to, start);
      if (!q.names.length && q.doc === null && q.group === null && q.page === null) continue;
      // null: the group names something this file does not resolve, or more than one object;
      // then any matches (the warning errs on the safe side).
      const doc = q.doc === null ? own : await documentNamed(file, q.doc);
      // Document, page group, page, in this order (MO:DCA LLE): a named group narrows the pages
      // of that name down to the ones inside it (report 6 finding 4); a level the group does not
      // name comes from where the LLE is, one level at a time (report 7 finding 10).
      const only = (rows) => (rows.length === 1 ? rows[0] : null);
      let enclosingGroup = null;
      for (let p = index.parent[row]; p >= 0 && enclosingGroup === null; p = index.parent[p]) if (index.id[p] === BNG) enclosingGroup = p;
      let group = q.group !== null && doc !== null && doc >= 0 ? only(await objectsNamed(file, doc, BNG, q.group)) : q.doc === null ? enclosingGroup : null;
      let page = null;
      if (q.page !== null && doc !== null && doc >= 0) {
        const pages = await objectsNamed(file, doc, BPG, q.page);
        const inside = (g) => pages.filter((r) => r > g && r < (index.end[g] >= 0 ? index.end[g] : index.count));
        // The group of the LLE's place narrows the pages only when one of them lies in it; a page
        // outside it is named as well (code review F-11).
        if (group !== null && q.group === null && !inside(group).length) group = null;
        page = only(group === null ? pages : inside(group));
      }
      // A group that names no document, page group or page refers to the page (or page group)
      // the LLE is in (MO:DCA LLE; report 6 finding 8).
      if (q.doc === null && q.page === null && q.group === null) {
        for (let p = index.parent[row]; p >= 0 && page === null; p = index.parent[p]) if (index.id[p] === BPG) page = p;
      }
      // The link names a page, page group or document the copy no longer has.
      if (objectsGone) {
        const named = q.page !== null ? page : q.group !== null ? group : q.doc !== null ? doc : null;
        const what = q.page ?? q.group ?? q.doc;
        if (named !== null && named >= 0 && gone(named) && !gone(row)) found.add(what);
      }
      for (const x of deleted) {
        if (doc !== null && doc >= 0 && x.doc >= 0 && x.doc !== doc) continue;
        if (page !== null && !x.owners.has(page)) continue;
        if (group !== null && !x.owners.has(group)) continue;
        for (const n of q.names) {
          if (x.names.includes(n)) found.add(n.startsWith('0:') ? n.slice(2) : n);
          else if (n === UNREADABLE) found.add('?');
          // A deleted TLE whose process name neoAFP cannot read may be the one a text name
          // names (TLE test report on 2.0.5 finding 04, code review F-09).
          else if (n.startsWith('0:') && x.names.includes(UNREADABLE)) found.add(n.slice(2));
        }
      }
    }
    for (const n of found) out.push({ kind: 'link', row, name: n });
  }
  return out;
}

/**
 * The document of a file with a name (its replacing FQN X'01' exactly, or its token).
 * @param {object} file File record.
 * @param {string} name Name as text.
 * @returns {Promise<number|null>} BDT row, or null when no document of this file has the name.
 */
async function documentNamed(file, name) {
  const keys = [`F:${name}`, `T:${nameText(name)}`];
  for (const r of documentRows(file)) if (keys.includes(await beginNameText(file, r))) return r;
  return null;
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
 * @param {((row: number) => Promise<number>)|null} [tleOwner] The page or page group row a TLE
 *   belongs to in the TLE table (for TLEs in a document index), or −1.
 * @returns {Promise<Reference[]>} References, AFP Tagging first, then links, new document
 *   TLEs, and the note on a separate document index.
 */
export async function findUnsatisfiedRefs(file, state, packets, tleOwner = null) {
  if (!state.rows.size && !state.inserts.size) return [];
  const { index } = file;
  const out = [...(await taggingRefs(file, state, packets)), ...(await linkRefs(file, state, tleOwner))];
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
  // Written text under a declared character set neoAFP has no list of (report 8 finding 02).
  const unchecked = await uncheckedCharacterSets(file, state);
  if (unchecked) out.push({ kind: 'characterSetUnchecked', count: unchecked });
  // The file itself is damaged (cut off, or Begin and End fields that do not pair): the copy
  // keeps that damage (test report 6, "further limits"; a warning, maintainer decision
  // 2026-12-13).
  if (index.truncatedAt !== null || index.pairingProblems.length) out.push({ kind: 'damagedInput' });
  let hasIndex = false;
  for (let r = 0; r < index.count && !hasIndex; r++) hasIndex = index.id[r] === BDI;
  if (!hasIndex && (await copyLayout(file, state)).moves) out.push({ kind: 'separateIndex' });
  return out;
}
