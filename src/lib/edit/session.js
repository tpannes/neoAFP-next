/**
 * Edit session of one AFP file (feature 002-afp-editor, data-model.md "EditSession", research E1).
 *
 * The original file and its field index are never changed. A session keeps the user's changes
 * as an ordered list; each change holds field operations:
 *   - `{op: 'replace', row, bytes, keepGap?}`: the field at `row` is written as `bytes` (X'5A'
 *     included; `keepGap`: the padding after it stays, for a field of the same length);
 *   - `{op: 'remove', row}`: the field at `row` is left out;
 *   - `{op: 'keep', row}`: the field at `row` is the file's again, whatever earlier changes said
 *     (its bytes, padding included, are copied as they are: bringing back a TLE or activating an
 *     element, test report on 3.0.0-beta.18 F-06);
 *   - `{op: 'insert', after, key, bytes, first?, afterKey?}`: a new field after the field at row
 *     `after` (several inserts after the same row keep their order; `first` puts it before the
 *     fields inserted there earlier, `afterKey` right after the inserted field with that key;
 *     `part`: it carries on the text of the field at `after`, and is in the copy only while that
 *     field is, as text: not when it is deleted or deactivated);
 *   - `{op: 'replaceInsert', key, bytes}` and `{op: 'removeInsert', key}`: change or drop a field
 *     an earlier change inserted;
 *   - `{op: 'removeRange', from, to}`: the fields from row `from` to row `to` (a page, page group,
 *     document or resource, Begin to End) are left out, whatever other changes say about them, and
 *     so are the fields inserted inside it (after rows `from` to `to` − 1).
 * Later changes win over earlier ones for the same field. Undo moves the last change to the redo
 * list, Redo moves it back; a new change clears the redo list. The state is always folded again
 * from the pending changes.
 *
 * A change may rewrite the changes before it (`rewrite`: a Map from a change to the change that
 * takes its place, or null to drop it): restoring a removed page, document, page element or NOP
 * computes each removal from the first one it concerns again, at its own place in the history and
 * without what comes back (test report on 3.0.0-beta.18, re-check 01: so later removals see the
 * state they were made in). The rewritten history counts while the rewriting change is pending
 * (`active`); undoing it brings the old one back. A rewriting change has no field operations.
 *
 * Besides its field operations a change may carry `data` for the views (e.g. the TLE values it
 * sets), so the TLE browser can show the edited values without reading the copy.
 */

/**
 * @typedef {object} Change
 * @property {string} kind E.g. 'tle.set', 'tle.add', 'tle.delete', 'tle.replace'.
 * @property {string} label Short description for the change list.
 * @property {object[]} ops Field operations (see the module comment).
 * @property {*} [data] Data for the views.
 * @property {Map<Change, Change|null>} [rewrite] Earlier changes and what takes their place.
 */

import { firstSegment, isBegin } from '../modca/field-index.js';

export class EditSession {
  /**
   * Starts a session.
   * @param {string} fileId The file being edited.
   */
  constructor(fileId) {
    this.fileId = fileId;
    /** @type {Change[]} */
    this.changes = [];
    /** @type {Change[]} Undone changes, the last undone at the end. */
    this.undone = [];
    this.nextKey = 1;
    this.folded = null;
    /** @type {((after: number) => number)|null} Owner of an inserted field (set with the file's index). */
    this.ownerOf = null;
  }

  /**
   * A key for a field a change inserts.
   * @returns {string} E.g. "i7".
   */
  newKey() {
    return `i${this.nextKey++}`;
  }

  /**
   * Adds a change.
   * @param {Change} change The change.
   * @returns {void}
   */
  apply(change) {
    this.changes.push(change);
    this.undone = [];
    this.folded = null;
  }

  /**
   * Takes back the last change (it can be redone).
   * @returns {Change|null} The undone change, or null if there was none.
   */
  undo() {
    const change = this.changes.pop() ?? null;
    if (change) this.undone.push(change);
    this.folded = null;
    return change;
  }

  /**
   * Applies the last undone change again.
   * @returns {Change|null} The redone change, or null if there was none.
   */
  redo() {
    const change = this.undone.pop() ?? null;
    if (change) this.changes.push(change);
    this.folded = null;
    return change;
  }

  /** Drops all changes (they cannot be redone). */
  discard() {
    this.changes = [];
    this.undone = [];
    this.folded = null;
  }

  /**
   * The pending changes that count: all but those a pending change voids.
   * @returns {Change[]} Changes in order.
   */
  get active() {
    let list = [];
    for (const c of this.changes) {
      if (c.rewrite) list = list.map((x) => (c.rewrite.has(x) ? c.rewrite.get(x) : x)).filter(Boolean);
      else list.push(c);
    }
    return list;
  }

  /**
   * Every change the session holds: pending, undone and those rewrites put in place.
   * @returns {Change[]} Changes.
   */
  get all() {
    const out = [];
    const add = (c) => {
      if (!c) return;
      out.push(c);
      for (const r of c.rewrite?.values() ?? []) add(r);
    };
    for (const c of [...this.changes, ...this.undone]) add(c);
    return out;
  }

  /** @returns {number} Number of changes that can be redone. */
  get redoCount() {
    return this.undone.length;
  }

  /** @returns {number} Number of pending changes. */
  get count() {
    return this.changes.length;
  }

  /**
   * The combined effect of all changes on the fields.
   * @returns {{rows: Map<number, {op: 'replace'|'remove', bytes?: Uint8Array}>,
   *   inserts: Map<number, {key: string, bytes: Uint8Array}[]>}} Per original row its new state;
   *   per row the fields inserted after it, in order.
   */
  fold() {
    if (this.folded) return this.folded;
    const rows = new Map();
    const inserts = new Map();
    const byKey = new Map();
    const active = this.active;
    for (const change of active) {
      for (const o of change.ops) {
        // `keepGap`: a field of the same length keeps the padding after it (FR-042).
        if (o.op === 'replace') rows.set(o.row, { op: 'replace', bytes: o.bytes, ...(o.keepGap ? { keepGap: true } : {}) });
        else if (o.op === 'remove') rows.set(o.row, { op: 'remove' });
        else if (o.op === 'keep') rows.delete(o.row);
        else if (o.op === 'insert') {
          const entry = { key: o.key, bytes: o.bytes, ...(o.part ? { part: true } : {}) };
          if (!inserts.has(o.after)) inserts.set(o.after, []);
          const list = inserts.get(o.after);
          // Placed right after another inserted field (`afterKey`), first after the row
          // (`first`), else after the fields inserted there before (NOP editing, FR-022).
          const at = o.afterKey ? list.indexOf(byKey.get(o.afterKey)?.entry) : -1;
          if (at >= 0) list.splice(at + 1, 0, entry);
          else if (o.first) list.unshift(entry);
          else list.push(entry);
          byKey.set(o.key, { after: o.after, entry });
        } else if (o.op === 'replaceInsert') {
          const found = byKey.get(o.key);
          if (found) found.entry.bytes = o.bytes;
        } else if (o.op === 'removeInsert') {
          const found = byKey.get(o.key);
          if (found) {
            const list = inserts.get(found.after);
            list.splice(list.indexOf(found.entry), 1);
            if (!list.length) inserts.delete(found.after);
            byKey.delete(o.key);
          }
        }
      }
    }
    const ranges = [];
    for (const change of active) for (const o of change.ops) if (o.op === 'removeRange') ranges.push([o.from, o.to]);
    applyRanges({ rows, inserts }, ranges, this.ownerOf);
    dropParts({ rows, inserts });
    this.folded = { rows, inserts, ranges };
    return this.folded;
  }
}

/**
 * Leaves out the parts a text correction split off a field (inserts with `part`) while the field
 * itself is deleted or deactivated (test report on 3.0.0-beta.19, 03).
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded state (changed in place).
 * @returns {void}
 */
function dropParts({ rows, inserts }) {
  for (const [after, list] of [...inserts]) {
    if (!list.some((x) => x.part)) continue;
    const c = rows.get(after);
    const isNop = c?.op === 'replace' && c.bytes[3] === 0xd3 && c.bytes[4] === 0xee && c.bytes[5] === 0xee;
    if (c?.op !== 'remove' && !isNop) continue;
    const kept = list.filter((x) => !x.part);
    if (kept.length) inserts.set(after, kept);
    else inserts.delete(after);
  }
}

/**
 * The Begin field a field inserted after a row belongs to: the row itself when it begins an
 * object or group, else the row's parent (the parent of an End field is outside its group).
 * @param {object} index Field index.
 * @param {number} after Row the field follows.
 * @returns {number} Begin row, or -1 at the top level.
 */
export function insertOwner(index, after) {
  const first = firstSegment(index, after);
  return isBegin(index.id[first]) ? first : index.parent[after];
}

/**
 * Whether a field inserted after a row goes with removed ranges: it lies inside one, or the
 * object or group it belongs to is removed (test report on 3.0.0-beta.12, re-review 02: a range
 * that ends before a kept IMM must not keep a TLE added to its group).
 * @param {[number, number][]} ranges Ranges [from, to] (both included).
 * @param {number} after Row the field follows.
 * @param {((after: number) => number)|null} [ownerOf] Its owner (insertOwner), if known.
 * @returns {boolean} True if it is left out.
 */
export function insertGone(ranges, after, ownerOf = null) {
  const owner = ownerOf ? ownerOf(after) : -1;
  return ranges.some(([from, to]) => (after >= from && after < to) || (owner >= 0 && owner >= from && owner <= to));
}

/**
 * Leaves out whole ranges of fields (op `removeRange`): every row in them is removed, also one an
 * earlier or later change replaced, and fields inserted inside a range or into an object or group
 * it removes are dropped.
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded state (changed in place).
 * @param {[number, number][]} ranges Ranges [from, to] (rows, both included).
 * @param {((after: number) => number)|null} [ownerOf] Owner of an insert (insertOwner), if known.
 * @returns {void}
 */
export function applyRanges(state, ranges, ownerOf = null) {
  for (const [from, to] of ranges) for (let r = from; r <= to; r++) state.rows.set(r, { op: 'remove' });
  for (const after of [...state.inserts.keys()]) if (insertGone(ranges, after, ownerOf)) state.inserts.delete(after);
}
