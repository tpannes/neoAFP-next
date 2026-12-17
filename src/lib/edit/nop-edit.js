/**
 * NOP editing (feature 002-afp-editor, FR-020–FR-023, version 3.0).
 *
 * A No Operation field (MO:DCA Reference AFPC-0004-11, "No Operation (NOP)", X'D3EEEE') carries
 * data the receiver ignores (UNDF), so the file gives no code page for it. Its text is written in
 * the encoding the NOP browser shows for it (core FR-036/FR-037): the code page the user chose
 * for NOPs, else the one written by an earlier edit, else the one detected for the NOP
 * (meta/nop.js). A new NOP is written in the code page the user picks.
 *
 * A changed NOP keeps the introducer of the original (extension and sequence number; padding is
 * dropped, the length changes). Its data is at most 32,759 bytes, less an extension. Segmented
 * NOPs (one NOP over several fields) are not changed, and nothing is added after a field that
 * continues in the next one.
 *
 * New NOPs go after a NOP (of the file or added), at the start of a page (directly after Begin
 * Page) or at the start of a document (directly after Begin Document); MO:DCA allows a NOP
 * between any two structured fields. A NOP added at a page or document start goes before the
 * NOPs added there earlier, one added after a NOP directly after it.
 *
 * NOPs are named by their field row (NOPs of the file) or by the key of the change that added
 * them ("i7"). Each change keeps, besides its field operations, per NOP what it wrote (`data.nops`),
 * so the NOP browser shows the edited list with marks (nopEdits, editedNops).
 */

import { encodeText } from '../codepages/encode.js';
import { loadCodePage, decode } from '../codepages/index.js';
import { structuredField, TooLongError, MAX_FIELD_LENGTH } from './fields.js';
import { NotAllowedError } from './tle-edit.js';
import { detectNopCodePage, isIsisTag } from '../meta/nop.js';
import { decodePrintable, DEFAULT_CODE_PAGE } from '../meta/hex.js';
import { enclosingPage } from '../meta/owner.js';
import { lastSegment } from '../modca/field-index.js';
import { documentRows } from './remove.js';
import { fieldData } from '../modca/access.js';

const NOP = 0xd3eeee;
const BDT = 0xd3a8a8;
const BPG = 0xd3a8af;
const BNG = 0xd3a8ad;
/** Introducer size without X'5A'. */
const INTRODUCER = 8;

/**
 * @typedef {object} NopEdits
 * @property {Map<number, {text: string, codePage: string, data: Uint8Array}|null>} rows Per NOP
 *   of the file its new text (null = deleted).
 * @property {Map<string, {after: number, pageNumber: number|null, text: string, codePage: string,
 *   data: Uint8Array}|null>} added Added NOPs by key (null = deleted again).
 */

/**
 * The current state of all NOP edits, folded from the session's changes.
 * @param {import('./session.js').EditSession} session Session.
 * @returns {NopEdits} Edits.
 */
export function nopEdits(session) {
  const rows = new Map();
  const added = new Map();
  for (const change of session.active) {
    for (const n of change.data?.nops ?? []) {
      const value = n.text === null ? null : { text: n.text, codePage: n.codePage, data: n.data };
      if (n.add) added.set(n.key, { ...n.add, ...value });
      // A change to an added NOP counts only while it is there (test report on 3.0.0-beta.18 F-13).
      else if (n.key) {
        if (added.get(n.key)) added.set(n.key, value && { ...added.get(n.key), ...value });
      }
      else rows.set(n.row, value);
    }
  }
  return { rows, added };
}

/**
 * Tells whether a field is part of a segmented NOP.
 * @param {object} index Field index.
 * @param {number} row Row.
 * @returns {boolean} True if the NOP continues in the next field or continues the one before.
 */
function isSegmented(index, row) {
  return Boolean(index.flags[row] & 0x20) || (row > 0 && index.id[row - 1] === NOP && Boolean(index.flags[row - 1] & 0x20));
}

/**
 * A NOP the user names, checked.
 * @param {object} ctx Context ({file, session}).
 * @param {NopEdits} edits Folded edits.
 * @param {number|string} id Field row or key of an added NOP.
 * @returns {{row?: number, key?: string, entry?: object}} The NOP.
 * @throws {NotAllowedError} Reason `unknownNop` or `segmented`.
 */
function nopOf(ctx, edits, id) {
  const { index } = ctx.file;
  const { ranges = [] } = ctx.session.fold();
  if (typeof id === 'string') {
    const entry = edits.added.get(id);
    // Inside a removed page or document (US4), it is gone with it.
    if (!entry || ranges.some(([a, b]) => entry.after >= a && entry.after < b)) throw new NotAllowedError(`no NOP ${id}`, 'unknownNop');
    // A NOP over several fields, moved from a removed document: as one of the file (F-03).
    if (entry.parts) throw new NotAllowedError('a NOP over several fields cannot be changed', 'segmentedNop');
    return { key: id, entry };
  }
  if (!Number.isInteger(id) || id < 0 || id >= index.count || index.id[id] !== NOP || edits.rows.get(id) === null
    || ranges.some(([a, b]) => id >= a && id <= b)) {
    throw new NotAllowedError(`no NOP ${id}`, 'unknownNop');
  }
  if (isSegmented(index, id)) throw new NotAllowedError('a NOP over several fields cannot be changed', 'segmentedNop');
  return { row: id };
}

/**
 * Encodes a NOP text and checks that it fits.
 * @param {string} text Text.
 * @param {string} codePage Code page id.
 * @param {number} room Largest data length.
 * @returns {Promise<Uint8Array>} Bytes.
 * @throws {TooLongError|import('../codepages/encode.js').NotEncodableError} Too long, or a
 *   character the code page lacks.
 */
async function encodeNop(text, codePage, room) {
  const bytes = await encodeText(codePage, text);
  if (bytes.length > room) throw new TooLongError('NOP text', bytes.length, room);
  return bytes;
}

/**
 * The code page a NOP of the file is shown in now.
 * @param {object} ctx Context.
 * @param {NopEdits} edits Folded edits.
 * @param {number} row Field row.
 * @returns {Promise<string>} Code page id.
 */
async function shownCodePage(ctx, edits, row) {
  if (ctx.override) return ctx.override;
  const edited = edits.rows.get(row);
  if (edited) return edited.codePage;
  await loadCodePage(DEFAULT_CODE_PAGE);
  await loadCodePage('windows-1252');
  return detectNopCodePage(await fieldData(ctx.file, row));
}

/**
 * A changed NOP of the file: its introducer (with extension and sequence number, without the
 * padding and segmentation flags) and the new data.
 * @param {object} file File record.
 * @param {number} row Field row.
 * @param {Uint8Array} data New data.
 * @returns {Promise<Uint8Array>} The field with X'5A'.
 */
async function changedNop(file, row, data) {
  const { index, byteSource } = file;
  const head = await byteSource.read(index.offset[row], index.header[row]);
  const out = new Uint8Array(head.length + data.length);
  out.set(head);
  out.set(data, head.length);
  const length = out.length - 1;
  out[1] = length >> 8;
  out[2] = length & 0xff;
  out[6] &= ~0x28;
  return out;
}

/**
 * Largest data length of a NOP of the file (its extension stays).
 * @param {object} file File record.
 * @param {number} row Field row.
 * @returns {number} Bytes.
 */
function roomOf(file, row) {
  return MAX_FIELD_LENGTH - (file.index.header[row] - 1);
}

/**
 * Checks that the session is still the file's before a change is applied.
 * @param {object} ctx Context.
 * @returns {void}
 */
function checkCurrent(ctx) {
  if (ctx.isCurrent && !ctx.isCurrent()) throw Object.assign(new Error('the edit session ended'), { code: 'notEditing' });
}

/**
 * Each id once, in the given order.
 * @param {(number|string)[]} ids Ids.
 * @returns {(number|string)[]} Ids without repeats.
 */
const unique = (ids) => [...new Set(ids)];

/**
 * Sets one text for NOPs (FR-020, FR-021), each in the encoding it is shown in.
 * @param {object} ctx Context ({file, session, override, isCurrent}).
 * @param {(number|string)[]} ids NOPs (field rows or keys of added NOPs).
 * @param {string} text New text.
 * @param {string} [label] Text for the change list.
 * @returns {Promise<number>} Number of NOPs changed.
 */
export async function setNopText(ctx, ids, text, label = 'NOP') {
  const edits = nopEdits(ctx.session);
  const nops = [];
  const ops = [];
  for (const id of unique(ids)) {
    const n = nopOf(ctx, edits, id);
    if (n.key) {
      const codePage = ctx.override ?? n.entry.codePage;
      const data = await encodeNop(text, codePage, MAX_FIELD_LENGTH - INTRODUCER);
      ops.push({ op: 'replaceInsert', key: n.key, bytes: structuredField(NOP, data) });
      nops.push({ key: n.key, text, codePage, data });
    } else {
      const codePage = await shownCodePage(ctx, edits, n.row);
      const data = await encodeNop(text, codePage, roomOf(ctx.file, n.row));
      ops.push({ op: 'replace', row: n.row, bytes: await changedNop(ctx.file, n.row, data) });
      nops.push({ row: n.row, text, codePage, data });
    }
  }
  if (!nops.length) return 0;
  checkCurrent(ctx);
  ctx.session.apply({ kind: 'nop.set', label, ops, data: { nops } });
  return nops.length;
}

/**
 * Deletes NOPs (FR-021).
 * @param {object} ctx Context.
 * @param {(number|string)[]} ids NOPs.
 * @param {string} [label] Text for the change list.
 * @returns {Promise<number>} Number of NOPs deleted.
 */
export async function deleteNops(ctx, ids, label = 'NOP ✕') {
  const edits = nopEdits(ctx.session);
  const nops = [];
  const ops = [];
  for (const id of unique(ids)) {
    const n = nopOf(ctx, edits, id);
    if (n.key) ops.push({ op: 'removeInsert', key: n.key });
    else ops.push({ op: 'remove', row: n.row });
    nops.push(n.key ? { key: n.key, text: null } : { row: n.row, text: null });
  }
  if (!nops.length) return 0;
  checkCurrent(ctx);
  ctx.session.apply({ kind: 'nop.delete', label, ops, data: { nops } });
  return nops.length;
}

/**
 * The text of a NOP as it is, for editing (FR-020): decoded in the code page it is shown in,
 * control characters included (ISIS Papyrus separates the fields of its $ISIS_TAG records with
 * X'00'). `exact` tells whether writing this text gives the NOP's bytes back unchanged; it is
 * false where the code page cannot read some bytes (shown as "·" without a character behind it).
 * @param {object} ctx Context.
 * @param {number|string} id NOP.
 * @returns {Promise<{text: string, exact: boolean, codePage: string}>} Text and code page.
 */
export async function nopEditText(ctx, id) {
  const edits = nopEdits(ctx.session);
  const n = nopOf(ctx, edits, id);
  const codePage = n.key ? ctx.override ?? n.entry.codePage : await shownCodePage(ctx, edits, n.row);
  const bytes = n.key ? n.entry.data : edits.rows.get(n.row)?.data ?? await fieldData(ctx.file, n.row);
  await loadCodePage(codePage);
  const text = decode(codePage, bytes);
  let exact = false;
  try {
    const again = await encodeText(codePage, text);
    exact = again.length === bytes.length && again.every((b, k) => b === bytes[k]);
  } catch {
    exact = false;
  }
  return { text, exact, codePage };
}

/**
 * @typedef {{after: number|string}|{pageStart: number}|{documentStart: number|null}} NopPlace
 *   After a NOP (field row or key), at the start of a page (page number), or at the start of the
 *   document that holds a page (page number; null: the file's first document).
 */

/**
 * Tells whether a row lies in a removed page or document (US4).
 * @param {object} ctx Context.
 * @param {number} row Row.
 * @returns {boolean} True when removed.
 */
function removedRow(ctx, row) {
  return (ctx.session.fold().ranges ?? []).some(([a, b]) => row >= a && row <= b);
}

/**
 * Where a new NOP goes.
 * @param {object} ctx Context.
 * @param {NopEdits} edits Folded edits.
 * @param {NopPlace} place Place.
 * @returns {{after: number, first?: boolean, afterKey?: string, pageNumber: number|null}} The
 *   insert position and the page the NOP is on.
 * @throws {NotAllowedError} Reasons `unknownNop`, `unknownPage`, `noDocument`, `segmented`, `removedPlace`.
 */
function placeOf(ctx, edits, place) {
  const { file } = ctx;
  const { index } = file;
  if (place && 'after' in place) {
    const n = nopOf(ctx, edits, place.after);
    if (n.key) return { after: n.entry.after, afterKey: n.key, pageNumber: n.entry.pageNumber };
    return { after: n.row, first: true, pageNumber: enclosingPage(file, n.row)?.pageNumber ?? null };
  }
  if (place && 'pageStart' in place) {
    const begin = index.pages[place.pageStart - 1];
    if (!Number.isInteger(place.pageStart) || begin === undefined) throw new NotAllowedError(`no page ${place.pageStart}`, 'unknownPage');
    if (removedRow(ctx, begin)) throw new NotAllowedError(`page ${place.pageStart} is removed`, 'removedPlace');
    return { after: lastSegment(index, begin), first: true, pageNumber: place.pageStart };
  }
  if (place && 'documentStart' in place) {
    let begin = -1;
    if (place.documentStart !== null && place.documentStart !== undefined) {
      const pageRow = index.pages[place.documentStart - 1];
      if (!Number.isInteger(place.documentStart) || pageRow === undefined) throw new NotAllowedError(`no page ${place.documentStart}`, 'unknownPage');
      for (let r = pageRow; r >= 0; r = index.parent[r]) if (index.id[r] === BDT) begin = r;
    } else {
      // The first document of the page sequence, not one kept in a resource group (test report
      // on 3.0.0-beta.12 F-09).
      begin = documentRows(index)[0] ?? -1;
    }
    if (begin < 0) throw new NotAllowedError('the file has no document', 'noDocument');
    if (removedRow(ctx, begin)) throw new NotAllowedError('the document is removed', 'removedPlace');
    return { after: lastSegment(index, begin), first: true, pageNumber: null };
  }
  throw new NotAllowedError('no place for the NOP', 'unknownNop');
}

/**
 * Adds a NOP (FR-022).
 * @param {object} ctx Context.
 * @param {NopPlace} place Where it goes.
 * @param {string} text Text.
 * @param {string} [codePage] Code page to write it in (default: the one chosen for NOPs, else
 *   EBCDIC 273).
 * @param {string} [label] Text for the change list.
 * @returns {Promise<string>} Key of the new NOP.
 */
export async function addNop(ctx, place, text, codePage, label = '+ NOP') {
  const edits = nopEdits(ctx.session);
  const at = placeOf(ctx, edits, place);
  if (ctx.file.index.flags[at.after] & 0x20) throw new NotAllowedError('a NOP cannot go after a field that continues in the next one', 'segmentedNop');
  const cp = codePage || ctx.override || DEFAULT_CODE_PAGE;
  const data = await encodeNop(text, cp, MAX_FIELD_LENGTH - INTRODUCER);
  checkCurrent(ctx);
  const key = ctx.session.newKey();
  const op = { op: 'insert', after: at.after, key, bytes: structuredField(NOP, data) };
  if (at.first) op.first = true;
  if (at.afterKey) op.afterKey = at.afterKey;
  ctx.session.apply({
    kind: 'nop.add', label, ops: [op],
    data: { nops: [{ key, text, codePage: cp, data, add: { after: at.after, pageNumber: at.pageNumber } }] },
  });
  return key;
}

/**
 * The NOP list with the pending edits (NOP browser, FR-023): changed NOPs with their new text
 * and `state: 'changed'`, deleted ones with `state: 'deleted'` (still listed, with their text),
 * added ones (`state: 'added'`, no offset) where they go, NOPs moved from the start of a removed
 * document (`state: 'moved'`) where they go instead of where they were. Every row has `id` (field row or key),
 * and `before` (the text in the file) when changed or deleted.
 * @param {object[]} nops NOPs of the file (meta/nop.js readNops).
 * @param {import('./session.js').EditSession} session Session.
 * @param {string|null} override Code page chosen for NOPs.
 * @returns {Promise<object[]>} Rows in the order of the copy.
 */
export async function editedNops(nops, session, override) {
  const edits = nopEdits(session);
  const { inserts, rows } = session.fold();
  const present = (key, a) => (inserts.get(a.after)?.findIndex((x) => x.key === key) ?? -1);
  // NOPs of removed documents that moved to a kept one are listed once, where they go now.
  const moved = new Set();
  for (const [key, a] of edits.added) if (a?.carried && present(key, a) >= 0) moved.add(a.from);
  const out = [];
  for (const n of nops) {
    if (moved.has(n.index) && rows.get(n.index)?.op === 'remove') continue;
    // A NOP in a removed page or document is deleted too.
    const e = rows.get(n.index)?.op === 'remove' ? null : edits.rows.get(n.index);
    if (e === undefined) out.push({ ...n, id: n.index, sortKey: [n.index, 0] });
    else if (e === null) out.push({ ...n, id: n.index, state: 'deleted', before: n.text, sortKey: [n.index, 0] });
    else {
      const codePage = override ?? e.codePage;
      out.push({
        ...n, id: n.index, codePage, text: await decodePrintable(codePage, e.data), rawBytes: e.data,
        isisTag: isIsisTag(e.data), state: 'changed', before: n.text, sortKey: [n.index, 0],
      });
    }
  }
  for (const [key, a] of edits.added) {
    if (!a) continue;
    const position = present(key, a);
    if (position < 0) continue;
    const codePage = override ?? a.codePage;
    out.push({
      id: key, index: null, offset: null, ownerRef: null, pageNumber: a.pageNumber, rawBytes: a.data, fileCodePage: null,
      codePage, text: await decodePrintable(codePage, a.data), isisTag: isIsisTag(a.data), state: a.carried ? 'moved' : 'added', sortKey: [a.after, 1 + position],
    });
  }
  out.sort((x, y) => x.sortKey[0] - y.sortKey[0] || x.sortKey[1] - y.sortKey[1]);
  for (const r of out) delete r.sortKey;
  return out;
}

/**
 * @typedef {object} LeadingNop
 * @property {number|string} from Where it was: the row of a NOP of the file, or the key of an
 *   added one.
 * @property {Uint8Array[]} parts The data of its fields (several for a NOP over several fields).
 * @property {Uint8Array} data All its data, for comparing.
 * @property {string|null} codePage The code page it is shown in (null: detect).
 * @property {boolean} [carried] Moved there from a removed document.
 */

/**
 * The NOPs a document starts with in the copy, in their order: its own NOPs before its first page
 * or page group as pending changes leave them (changed text, deleted ones left out) and the NOPs
 * added or moved there (test report on 3.0.0-beta.18, re-check 04 and 05). A NOP over several
 * fields is one entry (F-03).
 * @param {object} ctx Context ({file, session}).
 * @param {NopEdits} edits Folded edits.
 * @param {number} bdt BDT row.
 * @returns {Promise<LeadingNop[]>} NOPs.
 */
async function leadingInCopy(ctx, edits, bdt) {
  const { file, session } = ctx;
  const { index } = file;
  const { inserts, rows } = session.fold();
  const out = [];
  const addedAfter = (row) => {
    for (const x of inserts.get(row) ?? []) {
      const a = edits.added.get(x.key);
      if (!a) continue;
      const parts = a.parts ?? [a.data];
      out.push({ from: a.from ?? x.key, parts, data: concat(parts), codePage: a.codePage ?? null, carried: Boolean(a.carried) });
    }
  };
  const begin = lastSegment(index, bdt);
  addedAfter(begin);
  const end = index.end[bdt] >= 0 ? index.end[bdt] : index.count;
  for (let r = begin + 1; r < end; r++) {
    if (index.parent[r] !== bdt) continue;
    if (index.id[r] === BPG || index.id[r] === BNG) break;
    if (index.id[r] === NOP && !(r > 0 && index.id[r - 1] === NOP && index.flags[r - 1] & 0x20)) {
      // A NOP over several fields: all its segments, as one.
      let last = r;
      while (index.flags[last] & 0x20 && last + 1 < end && index.id[last + 1] === NOP) last++;
      const e = edits.rows.get(r);
      if (e !== null && rows.get(r)?.op !== 'remove') {
        const parts = [];
        if (e) parts.push(e.data);
        else for (let k = r; k <= last; k++) parts.push(await fieldData(file, k));
        out.push({ from: r, parts, data: concat(parts), codePage: e?.codePage ?? null });
      }
      addedAfter(last);
      r = last;
      continue;
    }
    addedAfter(r);
  }
  return out;
}

/**
 * Joins byte arrays.
 * @param {Uint8Array[]} parts Arrays.
 * @returns {Uint8Array} All of them.
 */
function concat(parts) {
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
 * The NOPs at the start of removed documents that move to the start of the next document the copy
 * keeps (maintainer decision 2026-12-16: notes about the whole file, e.g. which program wrote it,
 * stay with the file). Only the first removed document (in file order) gives its own NOPs (those
 * it starts with in the copy, added ones included), so several removed documents do not pile up
 * copies; NOPs moved before into a document removed now move on. A NOP the target starts with in
 * the copy is not repeated. Each moved NOP is written new (without the extension and padding of
 * the file's field); a NOP over several fields moves as a whole and cannot be changed on its own.
 * @param {object} ctx Context ({file, session}; `nopOverride`: code page chosen for NOPs;
 *   `carriedKeys`: keys to use again, by where a NOP came from, when a removal is computed again).
 * @param {number[]} docs BDT rows removed now.
 * @param {(row: number) => boolean} gone Rows removed before or now.
 * @returns {Promise<{ops: object[], nops: object[]}>} Inserts and their NOP edit data.
 */
export async function carriedNops(ctx, docs, gone) {
  const { file, session } = ctx;
  const { index } = file;
  const none = { ops: [], nops: [] };
  if (!docs.length) return none;
  const sorted = [...docs].sort((a, b) => a - b);
  const source = sorted[0];
  const all = documentRows(index);
  const target = all.find((d) => d > source && !gone(d)) ?? all.findLast((d) => d < source && !gone(d));
  if (target === undefined) return none;
  const edits = nopEdits(session);
  const moving = await leadingInCopy(ctx, edits, source);
  // Moved before into another document that goes now.
  for (const d of sorted.slice(1)) for (const n of await leadingInCopy(ctx, edits, d)) if (n.carried) moving.push(n);
  const have = (await leadingInCopy(ctx, edits, target)).map((n) => n.data);
  const same = (a, b) => a.length === b.length && a.every((v, k) => v === b[k]);
  const ops = [];
  const nops = [];
  const after = lastSegment(index, target);
  const reuse = ctx.carriedKeys ?? new Map();
  for (const n of moving) {
    if (have.some((h) => same(h, n.data))) continue;
    have.push(n.data);
    const codePage = ctx.nopOverride || n.codePage
      || (typeof n.from === 'number' ? await shownCodePage({ file }, edits, n.from) : DEFAULT_CODE_PAGE);
    const keys = reuse.get(n.from) ?? [];
    const segmentKeys = [];
    n.parts.forEach((part, k) => {
      const bytes = structuredField(NOP, part);
      if (k < n.parts.length - 1) bytes[6] |= 0x20;
      const key = keys[k] && !edits.added.has(keys[k]) ? keys[k] : session.newKey();
      segmentKeys.push(key);
      ops.push({ op: 'insert', after, key, bytes, ...(ops.length ? { afterKey: ops.at(-1).key } : { first: true }) });
    });
    nops.push({
      key: segmentKeys[0], text: await decodePrintable(codePage, n.data), codePage, data: n.data,
      add: { after, pageNumber: null, carried: true, from: n.from, ...(n.parts.length > 1 ? { parts: n.parts, segmentKeys } : {}) },
    });
  }
  return { ops, nops };
}
