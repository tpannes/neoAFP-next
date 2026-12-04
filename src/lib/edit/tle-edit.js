/**
 * TLE editing (feature 002-afp-editor, FR-010–FR-016, research E4/E5/E7).
 *
 * A Tag Logical Element (MO:DCA Reference AFPC-0004-11, "Tag Logical Element (TLE)") holds its
 * attribute name in a Fully Qualified Name triplet X'02' of type X'0B' (format X'00', character
 * string) and its value in an Attribute Value triplet X'36' (2 reserved bytes, then the value),
 * optionally with an Attribute Qualifier X'80' and Coded Graphic Character Set Global Identifier
 * triplets X'01' that give the code page of the strings after them. Name and value are at most
 * 250 bytes each.
 *
 * A changed TLE keeps every triplet of the original and gets a new X'36'. A new TLE is made from
 * the first TLE of the same owner (its X'01' triplets, so it uses the same code page) with a new
 * name and value and without the qualifier. New TLEs are placed where MO:DCA allows TLEs: in a
 * page group directly after Begin Named Page Group and its TLEs (Figure 28), in a page after the
 * Active Environment Group and the page's TLEs (Figure "Page Structure"). TLEs of a document
 * index (no owner row) can be changed and deleted, not added.
 *
 * Text is written in the code page the TLE browser shows the TLE in (the TLE's own code page, or
 * the TLE code page chosen by the user, core FR-037).
 *
 * All functions take a context `{file, store, table, session, override}`: the file record, its
 * TleStore and TleTable, the EditSession and the user's TLE code page choice (or null).
 */

import { parseTriplets } from '../modca/registry/triplets.js';
import { fieldData } from '../modca/access.js';
import { encodeText } from '../codepages/encode.js';
import { structuredField, triplet, join, TooLongError } from './fields.js';
import { TLE_OWNER_TYPES } from '../meta/tle.js';
import { DEFAULT_CODE_PAGE } from '../meta/hex.js';

const TLE = 0xd3a090;
const BAG = 0xd3a8c9;
const BNG = 0xd3a8ad;
const BPG = 0xd3a8af;
const BDT = 0xd3a8a8;
/** Longest TLE name and value in bytes (MO:DCA, triplets X'02' and X'36'). */
export const MAX_TLE_TEXT = 250;
/** Number of samples a search-and-replace preview returns. */
const PREVIEW_SAMPLES = 20;

/** Error for an edit MO:DCA or the editor does not allow (code `notAllowed`). */
export class NotAllowedError extends Error {
  /**
   * @param {string} message What is not allowed.
   * @param {string} [reason] Short reason code for the viewer.
   */
  constructor(message, reason = 'notAllowed') {
    super(message);
    this.code = 'notAllowed';
    this.reason = reason;
  }
}

/**
 * The current state of all TLE edits, folded from the session's changes.
 * @param {import('./session.js').EditSession} session Session.
 * @returns {{values: Map<number, string|null>, added: Map<string, {row: number, name: string, value: string|null}>}}
 *   Changed value per TLE number (null = deleted); added TLEs by key (value null = deleted again).
 */
export function tleEdits(session) {
  const values = new Map();
  const added = new Map();
  for (const change of session.changes) {
    for (const t of change.data?.tles ?? []) {
      if (t.key) {
        const a = added.get(t.key);
        if (t.add) added.set(t.key, { row: t.add.row, name: t.add.name, value: t.add.value });
        else if (a) a.value = t.value;
      } else {
        values.set(t.i, t.value);
      }
    }
  }
  return { values, added };
}

/**
 * The value a TLE has now (with pending edits).
 * @param {object} ctx Context.
 * @param {{values: Map<number, string|null>}} edits Folded edits.
 * @param {number} i TLE number.
 * @returns {string|null} Value, or null if deleted.
 */
function currentValue(ctx, edits, i) {
  return edits.values.has(i) ? edits.values.get(i) : ctx.table.decodeAt(ctx.store, i).value;
}

/**
 * The TLEs of one cell (row and name), with their current values.
 * @param {object} ctx Context.
 * @param {number} row Table row.
 * @param {string} name Attribute name.
 * @returns {{id: string, value: string}[]} TLEs ("t<number>" for TLEs of the file, the key of
 *   added ones) in order; deleted ones are left out.
 */
export function cellTles(ctx, row, name) {
  const edits = tleEdits(ctx.session);
  const out = [];
  for (const i of ctx.table.tlesOfRow(row)) {
    if (ctx.table.decodeAt(ctx.store, i).name !== name) continue;
    const value = currentValue(ctx, edits, i);
    if (value !== null) out.push({ id: `t${i}`, value });
  }
  for (const [key, a] of edits.added) if (a.row === row && a.name === name && a.value !== null) out.push({ id: key, value: a.value });
  return out;
}

/**
 * Encodes a TLE name or value and checks its length.
 * @param {string} text Text.
 * @param {string} codePage Code page id.
 * @param {string} what "TLE name" or "TLE value" (for the message).
 * @returns {Promise<Uint8Array>} Bytes.
 */
async function encodeTleText(text, codePage, what) {
  const bytes = await encodeText(codePage, text);
  if (bytes.length > MAX_TLE_TEXT) throw new TooLongError(what, bytes.length, MAX_TLE_TEXT);
  return bytes;
}

/**
 * Builds a TLE field from the triplets of another TLE.
 * @param {Uint8Array} data Field data of the original or template TLE.
 * @param {{name?: Uint8Array, value: Uint8Array, dropQualifier?: boolean}} parts New name (if
 *   any) and value bytes; whether to leave out the Attribute Qualifier X'80'.
 * @returns {Uint8Array} The TLE field with X'5A'.
 */
function tleField(data, parts) {
  const out = [];
  let hasValue = false;
  for (const t of parseTriplets(data)) {
    const body = t.raw.subarray(2);
    if (t.id === 0x02 && body[0] === 0x0b && parts.name) out.push(triplet(0x02, join([Uint8Array.of(0x0b, 0x00), parts.name])));
    else if (t.id === 0x36) {
      if (!hasValue) out.push(triplet(0x36, join([Uint8Array.of(0, 0), parts.value])));
      hasValue = true;
    } else if (t.id === 0x80 && parts.dropQualifier) continue;
    else out.push(t.raw);
  }
  if (!hasValue) out.push(triplet(0x36, join([Uint8Array.of(0, 0), parts.value])));
  return structuredField(TLE, join(out));
}

/**
 * Where a new TLE of an owner goes. An owner that already has TLEs of its own gets the new one
 * directly after the last of them, wherever the file put them (maintainer decision 2026-12-03).
 * Otherwise the place MO:DCA gives: after Begin Named Page Group (Figure 28) or after the Active
 * Environment Group of a page. Documents carry TLEs only when the file already puts them there
 * (not in MO:DCA Figure 24, but written by some producers).
 * @param {object} ctx Context.
 * @param {number} row Table row of the owner.
 * @returns {number} Field row to insert after.
 * @throws {NotAllowedError} For other owners (document index TLEs, documents without TLEs of
 *   their own).
 */
function insertionRow(ctx, row) {
  const { index } = ctx.file;
  const owner = ctx.table.ownerRef[row];
  const type = TLE_OWNER_TYPES[ctx.table.ownerType[row]];
  const kind = owner >= 0 ? index.id[owner] : -1;
  if (kind === BDT || kind === BNG || kind === BPG) {
    const own = index.children(owner).filter((r) => index.id[r] === TLE);
    if (own.length) return own[own.length - 1];
  }
  if (kind !== BNG && kind !== BPG) {
    throw new NotAllowedError(`TLEs cannot be added to a ${type} without a page group or page`, 'noOwner');
  }
  if (kind === BPG) {
    const bag = index.children(owner).find((r) => index.id[r] === BAG);
    if (bag !== undefined && index.end[bag] >= 0) return index.end[bag];
  }
  return owner;
}

/**
 * The code pages a TLE is shown (and written) in.
 * @param {object} ctx Context.
 * @param {number} i TLE number.
 * @returns {{name: string, value: string}} Code page ids.
 */
function codePagesOf(ctx, i) {
  const cp = ctx.store.codePagesOf(i, ctx.override);
  return { name: cp.name ?? DEFAULT_CODE_PAGE, value: cp.value ?? DEFAULT_CODE_PAGE };
}

/**
 * Builds the TLE parts of a change (data for the views) and its field operations.
 * @param {object} ctx Context.
 * @param {{id: string, value: string|null}[]} sets New values (null = delete) of existing or
 *   added TLEs ("t<number>" or an added TLE's key).
 * @param {{row: number, name: string, value: string}[]} adds New TLEs.
 * @returns {Promise<{tles: object[], ops: object[], rows: Set<number>}>} View data, operations
 *   and touched table rows.
 */
async function buildChange(ctx, sets, adds) {
  const edits = tleEdits(ctx.session);
  const tles = [];
  const ops = [];
  const rows = new Set();
  for (const s of sets) {
    if (s.id.startsWith('t')) {
      const i = Number(s.id.slice(1));
      const fieldRow = ctx.store.row[i];
      rows.add(ctx.table.rowOfTle[i]);
      tles.push({ i, value: s.value });
      if (s.value === null) {
        ops.push({ op: 'remove', row: fieldRow });
      } else {
        const bytes = await encodeTleText(s.value, codePagesOf(ctx, i).value, 'TLE value');
        ops.push({ op: 'replace', row: fieldRow, bytes: tleField(await fieldData(ctx.file, fieldRow), { value: bytes }) });
      }
    } else {
      const a = edits.added.get(s.id);
      if (!a) continue;
      rows.add(a.row);
      tles.push({ key: s.id, value: s.value });
      if (s.value === null) ops.push({ op: 'removeInsert', key: s.id });
      else ops.push({ op: 'replaceInsert', key: s.id, bytes: await newTle(ctx, a.row, a.name, s.value) });
    }
  }
  for (const a of adds) {
    const key = ctx.session.newKey();
    rows.add(a.row);
    tles.push({ key, add: { row: a.row, name: a.name, value: a.value } });
    ops.push({ op: 'insert', after: insertionRow(ctx, a.row), key, bytes: await newTle(ctx, a.row, a.name, a.value) });
  }
  return { tles, ops, rows };
}

/**
 * Builds a new TLE for an owner from its first TLE.
 * @param {object} ctx Context.
 * @param {number} row Table row.
 * @param {string} name Attribute name.
 * @param {string} value Attribute value.
 * @returns {Promise<Uint8Array>} The TLE field.
 */
async function newTle(ctx, row, name, value) {
  const template = ctx.table.firstInRow[row];
  const cp = codePagesOf(ctx, template);
  const nameBytes = await encodeTleText(name, cp.name, 'TLE name');
  const valueBytes = await encodeTleText(value, cp.value, 'TLE value');
  return tleField(await fieldData(ctx.file, ctx.store.row[template]), { name: nameBytes, value: valueBytes, dropQualifier: true });
}

/**
 * Applies TLE edits as one change.
 * @param {object} ctx Context.
 * @param {string} kind Change kind ('tle.set', 'tle.delete', 'tle.add', 'tle.replace').
 * @param {string} label Short description.
 * @param {{id: string, value: string|null}[]} sets Changed or deleted TLEs.
 * @param {{row: number, name: string, value: string}[]} [adds] New TLEs.
 * @returns {Promise<number>} Number of TLEs the change touches.
 */
export async function applyTleChange(ctx, kind, label, sets, adds = []) {
  if (!sets.length && !adds.length) return 0;
  const { tles, ops, rows } = await buildChange(ctx, sets, adds);
  ctx.session.apply({ kind, label, ops, data: { tles } });
  ctx.table.applyEdits(tleEdits(ctx.session), rows);
  return tles.length;
}

/**
 * Sets one value for an attribute in many rows (FR-011): each TLE of that name in a row gets the
 * value; rows without one get a new TLE.
 * @param {object} ctx Context.
 * @param {number[]} rows Table rows.
 * @param {string} name Attribute name.
 * @param {string} value Value.
 * @returns {Promise<number>} Number of TLEs changed or added.
 */
export async function setTleColumn(ctx, rows, name, value) {
  const sets = [];
  const adds = [];
  for (const row of rows) {
    const cell = cellTles(ctx, row, name);
    if (cell.length) for (const t of cell) { if (t.value !== value) sets.push({ id: t.id, value }); }
    else adds.push({ row, name, value });
  }
  return applyTleChange(ctx, 'tle.set', `${name} = ${value}`, sets, adds);
}

/**
 * Escapes text for use inside a regular expression, so every character means itself.
 * @param {string} text Text.
 * @returns {string} Escaped text.
 */
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Finds what a search and replace changes (FR-014): plain text, no placeholders and no regular
 * expressions; every occurrence in a value is replaced.
 * @param {object} ctx Context.
 * @param {{search: string, replacement: string, ignoreCase?: boolean, columns?: string[]|null, rows: number[]}} spec
 *   Text to find, text to put in, case, columns (null = all) and table rows.
 * @returns {{sets: {id: string, value: string}[], samples: object[], empty: number}} Changes,
 *   the first samples and how many values become empty.
 * @throws {NotAllowedError} If the search text is empty (reason `noSearch`).
 */
function findReplacements(ctx, spec) {
  if (!spec.search) throw new NotAllowedError('nothing to search for', 'noSearch');
  const re = new RegExp(literal(spec.search), `gu${spec.ignoreCase ? 'i' : ''}`);
  const columns = spec.columns?.length ? new Set(spec.columns) : null;
  const edits = tleEdits(ctx.session);
  const sets = [];
  const samples = [];
  let empty = 0;
  const consider = (id, row, name, before) => {
    if (before === null || (columns && !columns.has(name))) return;
    // A function as replacement: "$1" or "$&" in the text are characters like any other.
    const after = before.replace(re, () => spec.replacement);
    if (after === before) return;
    sets.push({ id, value: after });
    if (after === '') empty++;
    if (samples.length < PREVIEW_SAMPLES) samples.push({ row, owner: ctx.table.ownerNames[row], name, before, after });
  };
  for (const row of spec.rows) {
    for (const i of ctx.table.tlesOfRow(row)) consider(`t${i}`, row, ctx.table.decodeAt(ctx.store, i).name, currentValue(ctx, edits, i));
    for (const [key, a] of edits.added) if (a.row === row) consider(key, row, a.name, a.value);
  }
  return { sets, samples, empty };
}

/**
 * Previews a search and replace.
 * @param {object} ctx Context.
 * @param {object} spec See findReplacements.
 * @returns {{count: number, empty: number, samples: {row: number, owner: string|null, name: string, before: string, after: string}[]}}
 *   Number of values that change, how many become empty, and the first changes.
 */
export function previewTleReplace(ctx, spec) {
  const { sets, samples, empty } = findReplacements(ctx, spec);
  return { count: sets.length, empty, samples };
}

/**
 * Applies a search and replace as one change (one undo reverts it all).
 * @param {object} ctx Context.
 * @param {object} spec See findReplacements.
 * @returns {Promise<number>} Number of values changed.
 */
export async function applyTleReplace(ctx, spec) {
  const { sets } = findReplacements(ctx, spec);
  return applyTleChange(ctx, 'tle.replace', `${spec.search} → ${spec.replacement}`, sets);
}
