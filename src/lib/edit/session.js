/**
 * Edit session of one AFP file (feature 002-afp-editor, data-model.md "EditSession", research E1).
 *
 * The original file and its field index are never changed. A session keeps the user's changes
 * as an ordered list; each change holds field operations:
 *   - `{op: 'replace', row, bytes}`: the field at `row` is written as `bytes` (X'5A' included);
 *   - `{op: 'remove', row}`: the field at `row` is left out;
 *   - `{op: 'insert', after, key, bytes, first?, afterKey?}`: a new field after the field at row
 *     `after` (several inserts after the same row keep their order; `first` puts it before the
 *     fields inserted there earlier, `afterKey` right after the inserted field with that key);
 *   - `{op: 'replaceInsert', key, bytes}` and `{op: 'removeInsert', key}`: change or drop a field
 *     an earlier change inserted;
 *   - `{op: 'removeRange', from, to}`: the fields from row `from` to row `to` (a page, page group,
 *     document or resource, Begin to End) are left out, whatever other changes say about them, and
 *     so are the fields inserted inside it (after rows `from` to `to` − 1).
 * Later changes win over earlier ones for the same field. Undo moves the last change to the redo
 * list, Redo moves it back; a new change clears the redo list. The state is always folded again
 * from the pending changes.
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
 */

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
    for (const change of this.changes) {
      for (const o of change.ops) {
        if (o.op === 'replace') rows.set(o.row, { op: 'replace', bytes: o.bytes });
        else if (o.op === 'remove') rows.set(o.row, { op: 'remove' });
        else if (o.op === 'insert') {
          const entry = { key: o.key, bytes: o.bytes };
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
    for (const change of this.changes) for (const o of change.ops) if (o.op === 'removeRange') ranges.push([o.from, o.to]);
    applyRanges({ rows, inserts }, ranges);
    this.folded = { rows, inserts, ranges };
    return this.folded;
  }
}

/**
 * Leaves out whole ranges of fields (op `removeRange`): every row in them is removed, also one an
 * earlier or later change replaced, and fields inserted inside a range are dropped.
 * @param {{rows: Map<number, object>, inserts: Map<number, object[]>}} state Folded state (changed in place).
 * @param {[number, number][]} ranges Ranges [from, to] (rows, both included).
 * @returns {void}
 */
export function applyRanges(state, ranges) {
  for (const [from, to] of ranges) {
    for (let r = from; r <= to; r++) state.rows.set(r, { op: 'remove' });
    for (const after of [...state.inserts.keys()]) if (after >= from && after < to) state.inserts.delete(after);
  }
}
