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
 * A changed TLE keeps every triplet of the original and gets a new X'36'. A new TLE carries only
 * its name (X'02' type X'0B'), its value (X'36') and the X'01' triplets they need: it is written
 * in the encoding of the first TLE of the same owner (so it fits the table's column), and
 * declares it with X'01' where the place it goes to has another one. References to pages or page
 * groups (allowed in a document index only), a Process Element Name (X'0C') or the qualifier of
 * that TLE are never copied (test report findings 1, 10, 17). New TLEs are placed where MO:DCA
 * allows TLEs: in a page group directly after Begin Named Page Group and its TLEs (Figure 28), in
 * a page after the Active Environment Group and the page's TLEs (Figure "Page Structure"). TLEs
 * of a document index (no owner row) can be changed and deleted, not added.
 *
 * Text is written in the encoding that applies to it in the file (its own X'01', else the one
 * inherited from the enclosing objects); the code page the user chose for showing TLEs (core
 * FR-037) is used only where the file declares none. A TLE whose declared encoding differs from
 * that choice, or is not known to neoAFP, cannot be changed (findings 3, 6). Segmented TLEs (one
 * TLE over several fields) cannot be edited (finding 7, maintainer decision 2026-12-11).
 *
 * All functions take a context `{file, store, table, session, override}`: the file record, its
 * TleStore and TleTable, the EditSession and the user's TLE code page choice (or null).
 */

import { parseTriplets } from '../modca/registry/triplets.js';
import { fieldData } from '../modca/access.js';
import { encodeText } from '../codepages/encode.js';
import { loadCodePage, decode, ccsidOfId } from '../codepages/index.js';
import { structuredField, triplet, join, TooLongError, MAX_FIELD_LENGTH } from './fields.js';
import { TLE_OWNER_TYPES } from '../meta/tle.js';
import { DEFAULT_CODE_PAGE } from '../meta/hex.js';
import { codePageWithin, codePageOf, inheritedCodePage, outsideCharacterSet, logicalData } from '../meta/owner.js';
import { lastSegment, firstSegment } from '../modca/field-index.js';
import { isWellFormed } from '../codepages/well-formed.js';
import { decodeBeginName } from '../modca/structures.js';
import { OID_METADATA } from '../objcontainer/object-types.js';
import { insertGone } from './session.js';

const TLE = 0xd3a090;
const BAG = 0xd3a8c9;
const BOC = 0xd3a892;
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
 * @returns {{values: Map<number, string|null>, added: Map<string, {row: number, name: string, value: string|null}>, damaged: Set<string>}}
 *   Changed value per TLE number (null = deleted); added TLEs by key (value null = deleted again);
 *   ids of those whose new bytes the code page chosen now cannot read (see readPendingTles).
 */
export function tleEdits(session) {
  const values = new Map();
  const added = new Map();
  const damaged = new Set();
  for (const change of session.active) {
    for (const t of change.data?.tles ?? []) {
      const id = t.key ?? `t${t.i}`;
      if (t.damaged) damaged.add(id); else damaged.delete(id);
      if (t.key) {
        const a = added.get(t.key);
        if (t.add) added.set(t.key, { row: t.add.row, name: t.add.name, value: t.add.value });
        else if (a) a.value = t.value;
      } else {
        values.set(t.i, t.value);
      }
    }
  }
  return { values, added, damaged };
}

/**
 * Reads the values and names of pending TLE changes from their new bytes in the code page chosen
 * now, like those of the file: the copy holds these bytes, and the table shows them in the code
 * page chosen, else in the one the file declares (test report, finding 03: after a switch the table
 * went on showing the text as entered, and a name could be added twice).
 * @param {object} file File record.
 * @param {import('./session.js').EditSession} session Session; the texts in its changes are renewed.
 * @param {() => string|null} choice The code page chosen for TLEs, or null.
 * @returns {Promise<void>} Resolves when all pending changes are read in the code page chosen.
 */
export async function readPendingTles(file, session, choice) {
  const after = new Map();
  const scopes = new Map();
  const scopeAt = async (row) => {
    if (!scopes.has(row)) scopes.set(row, await placeCodePage(file, row));
    return scopes.get(row);
  };
  for (const change of session.active) {
    const { ops, data } = change;
    for (const op of ops) if (op.op === 'insert') after.set(op.key, op.after);
    // The choice may change again meanwhile: the texts are set together with the code page they
    // are in.
    while (data?.tles && data.codePage !== choice()) {
      const codePage = choice();
      const texts = [];
      for (const [k, t] of data.tles.entries()) {
        const op = ops[k];
        if (t.value === null || !op) continue;
        // A TLE brought back has the bytes of the file (op `keep`).
        const bytes = op.bytes ?? await file.byteSource.read(file.index.offset[op.row], file.index.header[op.row] + file.index.dataLength[op.row]);
        const scope = t.key ? await scopeAt(after.get(t.key)) : await inheritedCodePage(file, op.row);
        const got = await readBack(bytes, scope, DEFAULT_CODE_PAGE, codePage);
        texts.push([t, got, t.key ? got.nameDamaged || got.valueDamaged : got.valueDamaged]);
      }
      if (choice() !== codePage) continue;
      for (const [t, got, damaged] of texts) {
        if (t.add) Object.assign(t.add, { name: got.name, value: got.value });
        else t.value = got.value;
        t.damaged = damaged;
      }
      data.codePage = codePage;
    }
  }
}

/**
 * The value a TLE has now (with pending edits).
 * @param {object} ctx Context.
 * @param {{values: Map<number, string|null>}} edits Folded edits.
 * @param {number} i TLE number.
 * @returns {string|null} Value, or null if deleted.
 */
function currentValue(ctx, edits, i) {
  if (edits.values.has(i)) return edits.values.get(i);
  return (ctx.table.rawAt ?? ctx.table.decodeAt)(ctx.store, i).value;
}

/**
 * The TLEs of table rows with their current values. The edits are folded once for all rows (test
 * report, finding 17: an action on many rows took four times as long for twice the rows).
 * @param {object} ctx Context.
 * @returns {(row: number) => {id: string, name: string, value: string}[]} Reader: the TLEs of a row
 *   ("t<number>" for TLEs of the file, the key of added ones) in order; deleted ones are left out.
 */
function rowReader(ctx) {
  const edits = tleEdits(ctx.session);
  const addedIn = new Map();
  for (const [id, { row, name, value }] of edits.added) {
    if (value === null) continue;
    if (!addedIn.has(row)) addedIn.set(row, []);
    addedIn.get(row).push({ id, name, value });
  }
  return (row) => {
    const out = [];
    for (const i of ctx.table.tlesOfRow(row)) {
      const value = currentValue(ctx, edits, i);
      if (value !== null) out.push({ id: `t${i}`, name: ctx.table.decodeAt(ctx.store, i).name, value });
    }
    return out.concat(addedIn.get(row) ?? []);
  };
}

/**
 * The TLEs of an attribute in table rows, with their current values.
 * @param {object} ctx Context.
 * @param {number[]} rows Table rows.
 * @param {string} name Attribute name.
 * @returns {{id: string, value: string}[][]} Per row its TLEs of that name (rowReader).
 */
export function columnTles(ctx, rows, name) {
  const tlesOf = rowReader(ctx);
  return rows.map((row) => tlesOf(row).filter((t) => t.name === name).map(({ id, value }) => ({ id, value })));
}

/**
 * Refuses to change a value whose bytes do not read back as they are in its code page.
 * @param {Uint8Array} bytes The value's bytes in the file.
 * @param {string} codePage Code page id.
 * @param {number} offset Offset of the TLE (for the message).
 * @returns {Promise<void>} Resolves when the value can be changed.
 * @throws {NotAllowedError} Reason `damagedValue`.
 */
async function checkReadable(bytes, codePage, offset) {
  // Damaged: bytes the code page does not define (U+FFFD), lone surrogates, unbalanced shift
  // codes. Another valid form of the same characters is fine (report 8 finding 06).
  const damaged = !(await isWellFormed(codePage, bytes));
  if (damaged) throw damagedValue(codePage, offset);
}

/**
 * The error for a TLE whose text its code page cannot read.
 * @param {string} codePage Code page id.
 * @param {number} offset Offset of the TLE; for an added one, of the field it follows.
 * @returns {NotAllowedError} Reason `damagedValue`.
 */
function damagedValue(codePage, offset) {
  return Object.assign(new NotAllowedError(`the TLE at ${offset} has bytes ${codePage} cannot read; it can only be deleted`, 'damagedValue'), { offset });
}

/**
 * Refuses text with a character the declared character set does not allow.
 * @param {object|null} cp Code page the text is written in.
 * @param {string} text Text.
 * @returns {void}
 * @throws {NotAllowedError} Reason `characterSet` (field `char`).
 */
function checkCharacterSet(cp, text) {
  const c = outsideCharacterSet(cp, text);
  if (c !== null) throw Object.assign(new NotAllowedError(`"${c}" is not in character set ${cp.gcsgid}`, 'characterSet'), { char: c, characterSet: cp.gcsgid });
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
 * A changed TLE: the introducer of the original (with its extension and sequence number, test
 * report 2 finding 11; padding is not kept, the length changes) and every triplet of the
 * original with a new value.
 * @param {Uint8Array} head The original's bytes from X'5A' to its data (introducer, extension).
 * @param {Uint8Array} data Field data of the original TLE.
 * @param {Uint8Array} value New value bytes.
 * @returns {Uint8Array} The TLE field with X'5A'.
 */
function changedTle(head, data, value) {
  const plain = changedTleData(data, value);
  const length = head.length - 1 + plain.length;
  // The original introducer always: its extension and its sequence number stay (code review
  // F-17.3); padding is not kept.
  if (length > MAX_FIELD_LENGTH) throw new TooLongError('structured field', length, MAX_FIELD_LENGTH);
  const out = new Uint8Array(1 + length);
  out.set(head);
  out[1] = length >> 8;
  out[2] = length & 0xff;
  out[6] = head[6] & 0x80; // extension kept; padding and segmentation not
  out.set(plain, head.length);
  return out;
}

/**
 * The data of a changed TLE: every triplet of the original, with a new value (X'36').
 * @param {Uint8Array} data Field data of the original TLE.
 * @param {Uint8Array} value New value bytes.
 * @returns {Uint8Array} The new field data.
 */
function changedTleData(data, value) {
  const out = [];
  let hasValue = false;
  for (const t of parseTriplets(data)) {
    if (t.id === 0x36) {
      if (!hasValue) out.push(triplet(0x36, join([Uint8Array.of(0, 0), value])));
      hasValue = true;
    } else out.push(t.raw);
  }
  if (!hasValue) out.push(triplet(0x36, join([Uint8Array.of(0, 0), value])));
  return join(out);
}

/**
 * The X'01' triplet that declares a code page.
 * @param {{number: number, ccsid?: number, gcsgid?: number, cpgid?: number}} cp Code page.
 * @returns {Uint8Array} Triplet: X'0000' and the CCSID, or GCSGID and CPGID as read.
 */
function codePageTriplet(cp) {
  const two = (n) => [(n >> 8) & 0xff, n & 0xff];
  const body = cp.ccsid === undefined && cp.cpgid !== undefined ? [...two(cp.gcsgid), ...two(cp.cpgid)] : [0, 0, ...two(cp.ccsid ?? cp.number)];
  return triplet(0x01, Uint8Array.from(body));
}

/**
 * Tells whether two code pages are the same declaration.
 * @param {object|null} a Code page.
 * @param {object|null} b Code page.
 * @returns {boolean} True if both are given and declare the same CCSID or GCSGID/CPGID pair
 *   (code pages without a number: the same id).
 */
function sameCodePage(a, b) {
  if (!a?.id || !b?.id) return false;
  if (a.number === null || a.number === undefined || b.number === null || b.number === undefined) return a.id === b.id;
  // The declarations themselves (report 7 finding 1: CCSID 1252 and 5348 differ even where a
  // decoder may treat them alike); two forms of one code page only cost an extra X'01'.
  const key = (cp) => (cp.ccsid !== undefined ? `c${cp.ccsid}` : cp.cpgid !== undefined ? `g${cp.gcsgid}/${cp.cpgid}` : `n${cp.number}`);
  return key(a) === key(b);
}

/**
 * A new TLE: the X'01' triplets it needs, its name and its value (findings 1, 5, 10, 17).
 * @param {{name: {id: string}, value: {id: string}}} enc Code pages name and value are written in.
 * @param {object|null} scope Code page that applies where the TLE goes (null: none declared).
 * @param {{name: Uint8Array, value: Uint8Array}} parts Name and value bytes.
 * @param {string} fallback Code page id a reader uses where none is declared.
 * @returns {Uint8Array} The TLE field with X'5A'.
 * @throws {NotAllowedError} Reason `unknownCodePage` when a part needs a declaration and no
 *   CCSID is known for its code page.
 */
function newTleField(enc, scope, parts, fallback) {
  const out = [];
  let current = scope;
  for (const [cp, t] of [[enc.name, triplet(0x02, join([Uint8Array.of(0x0b, 0x00), parts.name]))], [enc.value, triplet(0x36, join([Uint8Array.of(0, 0), parts.value]))]]) {
    const declared = cp.number !== null && cp.number !== undefined;
    // In force here without a new X'01': the last one written, else the place's, else the
    // fallback a reader uses. A part written in another code page declares it, also one that
    // has no declaration of its own (code review F-01).
    const inForce = current?.id ?? fallback;
    if (declared ? !sameCodePage(cp, current) : cp.id !== inForce) {
      const number = declared ? null : ccsidOfId(cp.id);
      if (!declared && number === null) throw new NotAllowedError(`no CCSID is known for ${cp.id}`, 'unknownCodePage');
      const decl = declared ? cp : { id: cp.id, number, ccsid: number };
      out.push(codePageTriplet(decl));
      current = decl;
    }
    out.push(t);
  }
  return structuredField(TLE, join(out));
}

/**
 * Reads name and value back from a written TLE, each in the code page in force at it (the
 * place's, then the X'01' triplets in the field, else the fallback), so what was written is
 * checked against what the user entered (code review F-01–F-03, test report 8 finding 13).
 * @param {Uint8Array} field The TLE field with X'5A'.
 * @param {object|null} scope Code page in force at the place.
 * @param {string} fallback Code page id a reader uses where none is declared.
 * @param {string|null} [chosen] Code page id to read it in, whatever is declared.
 * @returns {Promise<{name: string|null, value: string|null, nameDamaged?: boolean, valueDamaged?: boolean}>}
 *   Texts, and whether their code page cannot read the bytes as they are.
 */
async function readBack(field, scope, fallback, chosen = null) {
  const ext = field[6] & 0x80 ? field[9] : 0;
  const d = field.subarray(9 + ext);
  let cp = scope;
  const out = { name: null, value: null };
  for (let at = 0; at + 2 <= d.length && d[at] >= 2 && at + d[at] <= d.length; at += d[at]) {
    const id = d[at + 1];
    const body = d.subarray(at + 2, at + d[at]);
    if (id === 0x01 && body.length >= 4) cp = codePageOf(body[0] === 0 && body[1] === 0 ? { ccsid: (body[2] << 8) | body[3] } : { gcsgid: (body[0] << 8) | body[1], cpgid: (body[2] << 8) | body[3] });
    const part = id === 0x02 && body[0] === 0x0b ? 'name' : id === 0x36 ? 'value' : null;
    if (!part) continue;
    const cpId = chosen ?? cp?.id ?? fallback;
    await loadCodePage(cpId);
    out[part] = decode(cpId, body.subarray(2));
    out[`${part}Damaged`] = !(await isWellFormed(cpId, body.subarray(2)));
  }
  return out;
}

/**
 * Refuses a written TLE whose name or value does not read back as entered.
 * @param {Uint8Array} field Written TLE.
 * @param {object|null} scope Code page in force at its place.
 * @param {string} fallback Reader's fallback code page.
 * @param {{name?: string, value: string}} expected What the user entered.
 * @returns {Promise<void>} Resolves when it matches.
 * @throws {NotAllowedError} Reason `readBack`.
 */
async function checkWritten(field, scope, fallback, expected) {
  const got = await readBack(field, scope, fallback);
  if (got.value !== expected.value || (expected.name !== undefined && got.name !== expected.name)) {
    throw new NotAllowedError(`the TLE would read back as "${got.name}" = "${got.value}"`, 'readBack');
  }
}

/**
 * Refuses a change of a TLE whose triplets do not end exactly at its end, or that has more than
 * one value (test report 8 finding 10, code review F-03): which value and which code page the
 * change would apply to is not clear. Deleting it stays possible.
 * @param {Uint8Array} data Field data.
 * @param {number} offset Offset of the TLE (for the message).
 * @returns {void}
 * @throws {NotAllowedError} Reason `damagedTle`.
 */
function checkTleShape(data, offset) {
  let values = 0;
  let at = 0;
  // Too short is damaged too: a triplet has at least 3 bytes, an Attribute Value at least 4
  // (MO:DCA X'36'; TLE test report on 2.0.5 finding 07). Never repaired silently.
  let short = false;
  while (at + 2 <= data.length && data[at] >= 2 && at + data[at] <= data.length) {
    if (data[at] < 3 || (data[at + 1] === 0x36 && data[at] < 4)) short = true;
    if (data[at + 1] === 0x36) values++;
    at += data[at];
  }
  if (at !== data.length || values > 1 || short) {
    const e = new NotAllowedError(`the TLE at ${offset} has ${values > 1 ? 'more than one value' : 'an incomplete triplet'}`, 'damagedTle');
    e.offset = offset;
    throw e;
  }
}

/**
 * Tells whether a TLE is part of a segmented one (segmentation flag X'20' on it or on the TLE
 * field before it, MO:DCA "Structured Field Segmentation").
 * @param {object} ctx Context.
 * @param {number} i TLE number.
 * @returns {boolean} True if segmented.
 */
function isSegmented(ctx, i) {
  const { index } = ctx.file;
  const row = ctx.store.row[i];
  return Boolean(index.flags[row] & 0x20) || (row > 0 && index.id[row - 1] === TLE && Boolean(index.flags[row - 1] & 0x20));
}

/**
 * Refuses edits of segmented TLEs (finding 7).
 * @param {object} ctx Context.
 * @param {number} i TLE number.
 * @returns {void}
 * @throws {NotAllowedError} Reason `segmented`.
 */
function checkNotSegmented(ctx, i) {
  if (isSegmented(ctx, i)) throw new NotAllowedError('a segmented TLE (one TLE over several fields) cannot be edited', 'segmented');
}

/**
 * Where a new TLE of an owner goes. An owner that already has TLEs of its own gets the new one
 * directly after the last of them, wherever the file put them (maintainer decision 2026-12-03).
 * Otherwise the place MO:DCA gives: after Begin Named Page Group (Figure 28) or after the Active
 * Environment Group of a page and the Metadata Objects right after it. Documents carry TLEs only
 * when the file already puts them there (not in MO:DCA Figure 24, but written by some producers).
 * @param {object} ctx Context.
 * @param {number} row Table row of the owner.
 * @returns {Promise<number>} Field row to insert after.
 * @throws {NotAllowedError} For other owners (document index TLEs, documents without TLEs of
 *   their own; reason `noOwner`), a page or page group the index names that cannot be found
 *   (`unresolvedOwner`), a page whose environment group has no end (`openEnvironment`).
 */
async function insertionRow(ctx, row) {
  const { index } = ctx.file;
  const owner = ctx.table.ownerRef[row];
  const type = TLE_OWNER_TYPES[ctx.table.ownerType[row]];
  const kind = owner >= 0 ? index.id[owner] : -1;
  if (kind === BDT || kind === BNG || kind === BPG) {
    const own = index.children(owner).filter((r) => index.id[r] === TLE);
    if (own.length) return own[own.length - 1];
  }
  // A page or page group the index names that cannot be found (no name match, or a name in a
  // code page neoAFP cannot read): never a guess (TLE test report on 2.0.5 finding 01).
  if (kind < 0 && (type === 'page' || type === 'pageGroup')) {
    throw new NotAllowedError(`the ${type} this index entry names cannot be found`, 'unresolvedOwner');
  }
  if (kind !== BNG && kind !== BPG) {
    throw new NotAllowedError(`TLEs cannot be added to a ${type} without a page group or page`, 'noOwner');
  }
  if (kind === BPG) {
    const bag = index.children(owner).find((r) => index.id[r] === BAG);
    // An Active Environment Group without its end: no place in the page is certain (code review
    // on 2.0.5 F-02).
    if (bag !== undefined && index.end[bag] < 0) throw new NotAllowedError('the page\'s environment group has no end', 'openEnvironment');
    if (bag !== undefined) {
      // After the environment group and the Metadata Objects that directly follow it: they must
      // come right after it, or receivers ignore them (MO:DCA Figure 27, note 13; F-02). A
      // segmented Begin Object Container is read with all its segments: its object
      // classification may be in a later one (code review on 2.0.6 finding 01).
      let at = index.end[bag];
      while (at + 1 < index.count && index.parent[at + 1] === owner && index.id[at + 1] === BOC && index.end[at + 1] >= 0
        && decodeBeginName(await logicalData(ctx.file, at + 1), 8).oid === OID_METADATA) at = index.end[at + 1];
      return at;
    }
  }
  // After the whole Begin field: a segmented one continues in the fields after it (test report 4
  // finding 1).
  return lastSegment(index, owner);
}

/**
 * The code pages a TLE's name and value are written in: the ones the file gives (its own X'01'
 * or inherited), else the code page the user chose for TLEs, else the default (findings 3, 6).
 * @param {object} ctx Context.
 * @param {number} i TLE number.
 * @returns {{name: object, value: object}} Code pages ({id, number, …}).
 * @throws {NotAllowedError} Reason `unknownCodePage` for a declared code page neoAFP does not
 *   know, `codePageChoice` when the chosen code page differs from the declared one.
 */
function writeCodePages(ctx, i) {
  const { store } = ctx;
  const fallback = { id: ctx.override ?? DEFAULT_CODE_PAGE, number: null };
  const pick = (cp) => {
    if (!cp) return fallback;
    if (!cp.id) {
      const e = new NotAllowedError(`the TLE declares code page ${cp.number}, which neoAFP cannot write`, 'unknownCodePage');
      e.codePage = cp.number;
      throw e;
    }
    if (ctx.override && ctx.override !== cp.id) {
      throw new NotAllowedError(`the TLE is written in ${cp.id}, but shown in ${ctx.override}`, 'codePageChoice');
    }
    return cp;
  };
  const name = store.codePages[store.nameCp[i]] ?? null;
  return { name: pick(name), value: pick(store.codePages[store.valueCp[i]] ?? null) };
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
  // Each TLE once per change: two orders for the same TLE would be judged against the state
  // before the change and contradict each other (test report 3 finding 8).
  const ids = sets.map((x) => x.id);
  if (new Set(ids).size !== ids.length) throw new NotAllowedError('the same TLE is given more than once', 'duplicateTle');
  for (const s of sets) {
    if (/^t\d+$/.test(s.id)) {
      // Only the id as neoAFP gives it ("t0", not "t00"): two spellings of one TLE would pass the
      // check above (test report 4 finding 11).
      if (!/^t(0|[1-9]\d*)$/.test(s.id)) throw new NotAllowedError(`no TLE ${s.id}`, 'unknownTle');
      const i = Number(s.id.slice(1));
      if (i >= ctx.store.count) throw new NotAllowedError(`no TLE ${s.id}`, 'unknownTle');
      // A deleted TLE of the file is gone; undo brings it back, its id does not (finding 11).
      if (s.value !== null && edits.values.get(i) === null) throw new NotAllowedError(`TLE ${s.id} was deleted`, 'unknownTle');
      const fieldRow = ctx.store.row[i];
      rows.add(ctx.table.rowOfTle[i]);
      tles.push({ i, value: s.value });
      checkNotSegmented(ctx, i);
      // Deleting needs the same agreement between shown and declared code page as changing: the
      // user must see the TLE as it is (test report 2 finding 5).
      const enc = writeCodePages(ctx, i);
      if (s.value === null) {
        ops.push({ op: 'remove', row: fieldRow });
      } else {
        // A value whose bytes its code page cannot read as they are (cut-off or invalid
        // sequences) is not changed: a change would rewrite the parts the user did not touch
        // (test report 7 finding 5). Deleting it stays possible.
        await checkReadable(ctx.store.valueBytes(i), enc.value.id, ctx.file.index.offset[fieldRow]);
        if (edits.damaged.has(s.id)) throw damagedValue(enc.value.id, ctx.file.index.offset[fieldRow]);
        const { index, byteSource } = ctx.file;
        const data = await fieldData(ctx.file, fieldRow);
        checkTleShape(data, index.offset[fieldRow]);
        const bytes = await encodeTleText(s.value, enc.value.id, 'TLE value');
        checkCharacterSet(enc.value, s.value);
        const head = await byteSource.read(index.offset[fieldRow], index.header[fieldRow]);
        const field = changedTle(head, data, bytes);
        await checkWritten(field, await inheritedCodePage(ctx.file, fieldRow), ctx.override ?? DEFAULT_CODE_PAGE, { value: s.value });
        ops.push({ op: 'replace', row: fieldRow, bytes: field });
      }
    } else {
      const a = edits.added.get(s.id);
      // An added TLE that was deleted again is gone: its key cannot bring it back (finding 12).
      if (!a || a.value === null) throw new NotAllowedError(`no TLE ${s.id}`, 'unknownTle');
      // The same code page rule as for TLEs of the file, also for deleting (report 5 finding 10):
      // an added TLE is written in the encoding of its row's first TLE.
      const enc = writeCodePages(ctx, ctx.table.firstInRow[a.row]);
      rows.add(a.row);
      tles.push({ key: s.id, value: s.value });
      if (s.value === null) ops.push({ op: 'removeInsert', key: s.id });
      else {
        const after = await insertionRow(ctx, a.row);
        if (edits.damaged.has(s.id)) throw damagedValue(enc.value.id, ctx.file.index.offset[after]);
        ops.push({ op: 'replaceInsert', key: s.id, bytes: await newTle(ctx, a.row, a.name, s.value, after) });
      }
    }
  }
  for (const a of adds) {
    const after = await insertionRow(ctx, a.row);
    // A page or page group removed in this session takes no new TLEs (the copy would drop them).
    if (inRemoved(ctx, after)) throw new NotAllowedError('the place is removed', 'removedPlace');
    const key = ctx.session.newKey();
    rows.add(a.row);
    tles.push({ key, add: { row: a.row, name: a.name, value: a.value } });
    ops.push({ op: 'insert', after, key, bytes: await newTle(ctx, a.row, a.name, a.value, after) });
  }
  return { tles, ops, rows };
}

/**
 * The code page that applies where a new TLE goes.
 * @param {object} file File record.
 * @param {number} after Field row the TLE follows.
 * @returns {Promise<object|null>} Code page, or null if none is declared.
 */
async function placeCodePage(file, after) {
  const { index } = file;
  const begin = firstSegment(index, after);
  const owner = index.id[begin] === BDT || index.id[begin] === BNG || index.id[begin] === BPG ? begin : index.parent[after];
  return owner >= 0 ? codePageWithin(file, owner) : null;
}

/**
 * Builds a new TLE for an owner, in the encoding of the owner's first TLE.
 * @param {object} ctx Context.
 * @param {number} row Table row.
 * @param {string} name Attribute name.
 * @param {string} value Attribute value.
 * @param {number} after Field row the new TLE follows (its owner sets the encoding in force).
 * @returns {Promise<Uint8Array>} The TLE field.
 * @throws {NotAllowedError} Reason `noName` for an empty name (finding 12).
 */
async function newTle(ctx, row, name, value, after) {
  if (!name) throw new NotAllowedError('a TLE needs an attribute name', 'noName');
  const template = ctx.table.firstInRow[row];
  checkNotSegmented(ctx, template);
  const fromTemplate = writeCodePages(ctx, template);
  const { index } = ctx.file;
  const scope = await placeCodePage(ctx.file, after);
  // Refused now rather than when saving (code review F-13): a place whose declared code page
  // neoAFP cannot read, and a place right after a field that says it continues.
  const ownDeclarations = [fromTemplate.name, fromTemplate.value].every((cp) => cp.number !== null && cp.number !== undefined);
  if (!ownDeclarations && scope && scope.number !== null && scope.number !== undefined && !scope.id) {
    const e = new NotAllowedError(`the place declares code page ${scope.number}, which neoAFP cannot write`, 'unknownCodePage');
    e.codePage = scope.number;
    throw e;
  }
  if (index.flags[after] & 0x20) throw new NotAllowedError('a new TLE cannot go after a field that continues in the next one', 'segmented');
  // A part the template gives no code page for is written in the one its new place has (test
  // report 2 finding 6), else in the chosen or default one.
  const declared = (cp) => cp.number !== null && cp.number !== undefined;
  // The place declares a code page other than the one chosen for showing TLEs: the new TLE
  // would be shown wrongly at once, as a declared TLE is locked then (maintainer decision, way
  // 1; code review on 2.0.5 F-10).
  if ((!declared(fromTemplate.name) || !declared(fromTemplate.value)) && scope?.id && declared(scope) && ctx.override && ctx.override !== scope.id) {
    throw new NotAllowedError(`the place is written in ${scope.id}, but TLEs are shown in ${ctx.override}`, 'codePageChoice');
  }
  const enc = {
    name: declared(fromTemplate.name) ? fromTemplate.name : scope?.id ? scope : fromTemplate.name,
    value: declared(fromTemplate.value) ? fromTemplate.value : scope?.id ? scope : fromTemplate.value,
  };
  const nameBytes = await encodeTleText(name, enc.name.id, 'TLE name');
  const valueBytes = await encodeTleText(value, enc.value.id, 'TLE value');
  checkCharacterSet(enc.name, name);
  checkCharacterSet(enc.value, value);
  const fallback = ctx.override ?? DEFAULT_CODE_PAGE;
  const field = newTleField(enc, scope, { name: nameBytes, value: valueBytes }, fallback);
  await checkWritten(field, scope, fallback, { name, value });
  return field;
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
  if (ctx.isCurrent && !ctx.isCurrent()) throw Object.assign(new Error('the edit session ended'), { code: 'notEditing' });
  ctx.session.apply({ kind, label, ops, data: { tles, codePage: ctx.override } });
  ctx.table.applyEdits(tleEdits(ctx.session), rows);
  return tles.length;
}

/**
 * Brings deleted TLEs of the file back as one change, with the value and bytes they have in the
 * file (a deleted TLE's id stays refused for setting a value, finding 11: bringing it back is
 * asked for on its own). TLEs that are not deleted are skipped. The field becomes the file's
 * again as it is (op `keep`: its padding stays and it is not checked anew, test report on
 * 3.0.0-beta.18 F-06); a TLE inside a removed page, page group or document comes back with that.
 * @param {object} ctx Context.
 * @param {string[]} ids TLEs ("t<number>").
 * @param {string} label Short description.
 * @returns {Promise<number>} Number of TLEs brought back.
 * @throws {NotAllowedError} Reasons `unknownTle`, `insideRemoved`.
 */
export async function restoreTles(ctx, ids, label) {
  const edits = tleEdits(ctx.session);
  const tles = [];
  const ops = [];
  const rows = new Set();
  const { ranges = [] } = ctx.session.fold();
  for (const id of new Set(ids)) {
    if (!/^t(0|[1-9]\d*)$/.test(id) || Number(id.slice(1)) >= ctx.store.count) throw new NotAllowedError(`no TLE ${id}`, 'unknownTle');
    const i = Number(id.slice(1));
    if (edits.values.get(i) !== null) continue;
    const row = ctx.store.row[i];
    if (ranges.some(([a, b]) => row >= a && row <= b)) throw new NotAllowedError(`TLE ${id} lies in a removed part`, 'insideRemoved');
    ops.push({ op: 'keep', row });
    tles.push({ i, value: (ctx.table.rawAt ?? ctx.table.decodeAt)(ctx.store, i).value });
    rows.add(ctx.table.rowOfTle[i]);
  }
  if (!tles.length) return 0;
  if (ctx.isCurrent && !ctx.isCurrent()) throw Object.assign(new Error('the edit session ended'), { code: 'notEditing' });
  ctx.session.apply({ kind: 'tle.restore', label, ops, data: { tles, codePage: ctx.override } });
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
  columnTles(ctx, rows, name).forEach((cell, k) => {
    if (cell.length) for (const t of cell) { if (t.value !== value) sets.push({ id: t.id, value }); }
    else adds.push({ row: rows[k], name, value });
  });
  // Rows of removed pages and page groups are left out (their TLEs are deleted already).
  const kept = [];
  for (const a of adds) if (!inRemoved(ctx, await insertionRow(ctx, a.row))) kept.push(a);
  return applyTleChange(ctx, 'tle.set', `${name} = ${value}`, sets, kept);
}

/**
 * Whether a new field after a row would lie in a removed part (session.js applyRanges drops it).
 * @param {object} ctx Context.
 * @param {number} after Row the field would follow.
 * @returns {boolean} True if it would.
 */
function inRemoved(ctx, after) {
  return insertGone(ctx.session.fold().ranges ?? [], after, ctx.session.ownerOf);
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
  const tlesOf = rowReader(ctx);
  const sets = [];
  const samples = [];
  let empty = 0;
  const consider = (id, row, name, before) => {
    if (columns && !columns.has(name)) return;
    // A function as replacement: "$1" or "$&" in the text are characters like any other.
    const after = before.replace(re, () => spec.replacement);
    if (after === before) return;
    sets.push({ id, value: after });
    if (after === '') empty++;
    if (samples.length < PREVIEW_SAMPLES) samples.push({ row, owner: ctx.table.ownerNames[row], name, before, after });
  };
  for (const row of spec.rows) for (const t of tlesOf(row)) consider(t.id, row, t.name, t.value);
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
