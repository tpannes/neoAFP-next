/**
 * TLE table for the TLE browser (FR-035): the Tag Logical Elements of a file arranged as a
 * table with one row per owner and one column per attribute name. In print files the index
 * values usually sit on named page groups (MO:DCA Begin Named Page Group, one mail piece each),
 * so a row is normally a page group; TLEs placed directly on a page or on the document level
 * form rows of their own. Attribute names become columns in the order they first occur; an
 * owner with the same attribute more than once shows its values joined with "; ".
 */

import { tableCsv } from '../export/csv.js';
import { words, wordFilter } from '../search/text-filter.js';
import { TLE_OWNER_TYPES as OWNER_TYPES } from './tle.js';
import { printable } from './hex.js';

/**
 * @typedef {object} TleRow
 * @property {string} key Owner key: "<ownerType>:<ownerRef>".
 * @property {'pageGroup'|'page'|'document'} ownerType Owner kind.
 * @property {string|null} ownerName Name of the page group, page or document.
 * @property {number|null} firstPage First page of the owner (1-based), null if it has none.
 * @property {number|null} lastPage Last page of the owner.
 * @property {number} fieldIndex Field row of the owner's first TLE.
 * @property {Record<string, string>} values Attribute name → value.
 */

/**
 * Arranges decoded TLEs as rows and columns.
 * @param {{index: number, name: string, value: string, ownerType: string, ownerRef: number|null,
 *   ownerName: string|null, pageNumber: number|null}[]} tles Decoded TLEs in file order.
 * @param {(ownerRef: number) => [number, number]|null} pagesOf Returns the first and last page of
 *   an owner's Begin field row, or null if it contains no page.
 * @returns {{columns: string[], rows: TleRow[]}} Columns in first-seen order, rows in file order.
 */
export function tleTable(tles, pagesOf) {
  const columns = [];
  const seen = new Set();
  const rows = new Map();
  for (const t of tles) {
    if (!seen.has(t.name)) {
      seen.add(t.name);
      columns.push(t.name);
    }
    const key = `${t.ownerType}:${t.ownerRef ?? ''}`;
    let row = rows.get(key);
    if (!row) {
      const pages = t.ownerRef === null || t.ownerRef === undefined ? null : pagesOf(t.ownerRef);
      row = {
        key, ownerType: t.ownerType, ownerName: t.ownerName ?? null,
        firstPage: pages?.[0] ?? t.pageNumber ?? null, lastPage: pages?.[1] ?? t.pageNumber ?? null,
        fieldIndex: t.index, values: Object.create(null),
      };
      rows.set(key, row);
    }
    row.values[t.name] = t.name in row.values ? `${row.values[t.name]}; ${t.value}` : t.value;
  }
  return { columns, rows: [...rows.values()] };
}

/**
 * Finds the pages inside a Begin field.
 * @param {{pages: number[], end: Int32Array|number[]}} index Field index (pages: Begin Page rows
 *   in file order; end: matching End row per Begin row, or −1).
 * @param {number} row Begin field row.
 * @returns {[number, number]|null} First and last page number (1-based), or null if none.
 */
export function pagesWithin(index, row) {
  const end = index.end[row] >= 0 ? index.end[row] : row;
  const { pages } = index;
  let lo = 0;
  let hi = pages.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pages[mid] < row) lo = mid + 1; else hi = mid;
  }
  if (lo >= pages.length || pages[lo] > end) return null;
  let last = lo;
  let top = pages.length - 1;
  while (last < top) {
    const mid = (last + top + 1) >> 1;
    if (pages[mid] <= end) last = mid; else top = mid - 1;
  }
  return [lo + 1, last + 1];
}

/** Natural, case-insensitive comparison ("A2" before "A10"), as the viewer's tables sort. */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * The TLE table of a file kept in the library (worker) rather than sent to the viewer whole
 * (T230): mass output has hundreds of thousands of rows (440,000 for 2 GB in the measurement).
 * Rows are stored in columns; the viewer asks for a window of rows of a view (filter and sort)
 * with `query`, finds a page's row with `positionOfPage` and exports a view with `export`.
 * Values per attribute name are kept column by column; an owner with the same name more than
 * once gets its values joined with "; " (as tleTable).
 */
export class TleTable {
  /**
   * Builds the table from collected TLEs.
   * @param {import('./tle.js').TleStore} store TLEs in file order.
   * @param {(store: import('./tle.js').TleStore, i: number) => {name: string, value: string}} decodeAt
   *   Decodes TLE i (with the current code page choice).
   * @param {(ownerRef: number) => [number, number]|null} pagesOf First and last page of an owner row.
   */
  constructor(store, decodeAt, pagesOf) {
    /** @type {string[]} */
    this.columns = [];
    const columnOf = new Map();
    const rowOf = new Map();
    const ownerType = [];
    const ownerRef = [];
    const firstPage = [];
    const lastPage = [];
    const fieldIndex = [];
    this.ownerNames = [];
    /** @type {string[][]} column → row → value */
    this.values = [];
    // For editing (feature 002): the TLEs of each row as a chain (first TLE of a row, next TLE
    // of the same row), and the row of each TLE.
    this.store = store;
    this.decodeAt = decodeAt;
    /** Cells with more than one TLE of their name ("name\0row"): edited in a dialog. */
    this.multi = new Set();
    this.rowOfTle = new Int32Array(store.count);
    this.nextInRow = new Int32Array(store.count).fill(-1);
    const firstInRow = [];
    const lastInRow = [];
    for (let i = 0; i < store.count; i++) {
      const { name, value } = decodeAt(store, i);
      let c = columnOf.get(name);
      if (c === undefined) {
        c = this.columns.length;
        columnOf.set(name, c);
        this.columns.push(name);
        this.values.push([]);
      }
      const type = store.ownerType[i];
      const ref = store.ownerRef[i];
      // Owners with a row are keyed by it; document-level TLEs without one share a row; an index
      // TLE whose page or page group is not found (or not unique) gets a row of its own, so TLEs
      // of different pages or documents never share a row (test reports: findings 2 and 3).
      const key = ref >= 0 ? ref * 4 + type : store.inIndex?.[i] ? `t${i}` : -1 - type;
      let r = rowOf.get(key);
      if (r === undefined) {
        r = ownerType.length;
        rowOf.set(key, r);
        const pages = ref >= 0 ? pagesOf(ref) : null;
        const page = store.pageNumber[i] || 0;
        ownerType.push(type);
        ownerRef.push(ref);
        firstPage.push(pages?.[0] ?? page);
        lastPage.push(pages?.[1] ?? page);
        fieldIndex.push(store.row[i]);
        this.ownerNames.push(store.ownerName(i));
        firstInRow.push(i);
        lastInRow.push(i);
      } else {
        this.nextInRow[lastInRow[r]] = i;
        lastInRow[r] = i;
      }
      this.rowOfTle[i] = r;
      const column = this.values[c];
      if (column[r] !== undefined) this.multi.add(`${name}\u0000${r}`);
      column[r] = column[r] === undefined ? value : `${column[r]}; ${value}`;
    }
    this.count = ownerType.length;
    this.ownerType = Uint8Array.from(ownerType);
    this.ownerRef = Int32Array.from(ownerRef);
    this.firstPage = Int32Array.from(firstPage);
    this.lastPage = Int32Array.from(lastPage);
    this.fieldIndex = Int32Array.from(fieldIndex);
    this.firstInRow = Int32Array.from(firstInRow);
    /** Number of columns from the file (columns after them come from added TLEs). */
    this.baseColumns = this.columns.length;
    /** @type {Map<number, Record<string, {state: 'changed'|'added'|'deleted', before: string}>>} row → marks */
    this.marks = new Map();
    /** Rows any edit has touched (they are recomputed on every edit, also after undo). */
    this.touched = new Set();
    /** @type {string[]|null} per row: its normalized value words joined by blanks (built on first filter) */
    this.words = null;
    this.view = null;
  }

  /**
   * One row as a TleRow object.
   * @param {number} r Row number.
   * @returns {TleRow & {row: number}} Row.
   */
  row(r) {
    const type = OWNER_TYPES[this.ownerType[r]];
    const values = Object.create(null); // TLE names are any text, also "__proto__" (finding 15)
    this.columns.forEach((name, c) => {
      const v = this.values[c][r];
      if (v !== undefined) values[name] = v;
    });
    const marks = this.marks.get(r);
    const multi = this.columns.filter((name) => this.multi.has(`${name}\u0000${r}`));
    return {
      row: r, key: `${type}:${this.ownerRef[r] >= 0 ? this.ownerRef[r] : ''}`, ownerType: type, ownerName: this.ownerNames[r],
      firstPage: this.firstPage[r] || null, lastPage: this.lastPage[r] || null, fieldIndex: this.fieldIndex[r], values,
      ...(marks ? { edits: marks } : {}),
      ...(multi.length ? { multi } : {}),
    };
  }

  /**
   * The TLEs of a row (store numbers, file order).
   * @param {number} r Row number.
   * @returns {number[]} TLE numbers.
   */
  tlesOfRow(r) {
    const out = [];
    for (let i = this.firstInRow[r]; i >= 0; i = this.nextInRow[i]) out.push(i);
    return out;
  }

  /**
   * Shows pending edits (feature 002, FR-016): recomputes the values of every row an edit has
   * touched from the file's TLEs, the changed values and the added TLEs, and marks the cells.
   * @param {{values: Map<number, string|null>, added: Map<string, {row: number, name: string, value: string|null}>}} edit
   *   Changed value per TLE number (null = deleted) and added TLEs by key (value null = deleted again).
   * @param {Iterable<number>} rows Rows the latest edit touched (added to `touched`).
   * @returns {void}
   */
  applyEdits(edit, rows) {
    for (const r of rows) this.touched.add(r);
    const addedByRow = new Map();
    for (const a of edit.added.values()) {
      if (a.value === null) continue;
      if (!addedByRow.has(a.row)) addedByRow.set(a.row, []);
      addedByRow.get(a.row).push(a);
    }
    const columnOf = (name) => {
      let c = this.columns.indexOf(name);
      if (c < 0) {
        c = this.columns.length;
        this.columns.push(name);
        this.values.push([]);
      }
      return c;
    };
    for (const r of this.touched) {
      for (const column of this.values) column[r] = undefined;
      for (const name of this.columns) this.multi.delete(`${name}\u0000${r}`);
      const marks = Object.create(null);
      const before = Object.create(null);
      const put = (name, value) => {
        const c = columnOf(name);
        const column = this.values[c];
        if (column[r] !== undefined) this.multi.add(`${name}\u0000${r}`);
        column[r] = column[r] === undefined ? value : `${column[r]}; ${value}`;
      };
      for (const i of this.tlesOfRow(r)) {
        const { name, value } = this.decodeAt(this.store, i);
        before[name] = before[name] === undefined ? value : `${before[name]}; ${value}`;
        // Compared as they are, not as shown: a tab replaced by a real "·" is a change too (test
        // report 7 finding 9).
        const raw = this.rawAt ? this.rawAt(this.store, i).value : value;
        const edited = edit.values.has(i) ? edit.values.get(i) : raw;
        if (edited === null) {
          marks[name] ??= 'deleted';
          continue;
        }
        if (edited !== raw) marks[name] = 'changed';
        else if (marks[name] === 'deleted') marks[name] = 'changed';
        // Shown like values read from the file (report 4 finding 10: table and export the same
        // before and after saving).
        put(name, printable(edited));
      }
      for (const a of addedByRow.get(r) ?? []) {
        put(a.name, printable(a.value));
        marks[a.name] = before[a.name] === undefined ? 'added' : 'changed';
      }
      // A deleted cell keeps a mark only while nothing else is left in it.
      const out = Object.create(null);
      for (const [name, state] of Object.entries(marks)) {
        const now = this.values[this.columns.indexOf(name)][r];
        if (state === 'deleted' && now !== undefined) out[name] = { state: 'changed', before: before[name] ?? '' };
        else out[name] = { state, before: before[name] ?? '' };
      }
      if (Object.keys(out).length) this.marks.set(r, out); else this.marks.delete(r);
    }
    // Columns that only added TLEs had and that are empty again go away.
    for (let c = this.columns.length - 1; c >= this.baseColumns; c--) {
      if (this.values[c].some((v) => v !== undefined)) continue;
      this.columns.splice(c, 1);
      this.values.splice(c, 1);
    }
    this.words = null;
    this.view = null;
  }

  /**
   * A cell's value for sorting, as the TLE browser shows it.
   * @param {number} r Row number.
   * @param {string} key Column key: 'owner', 'level', 'pages' or 'tle:<name>'.
   * @returns {string|number|null} Value.
   */
  cell(r, key) {
    if (key === 'owner') return this.ownerNames[r];
    if (key === 'level') return OWNER_TYPES[this.ownerType[r]];
    if (key === 'pages') return this.firstPage[r] || null;
    const c = this.columns.indexOf(key.slice(4));
    return c < 0 ? null : this.values[c][r] ?? null;
  }

  /**
   * The rows of a view: those matching the filter, in the given order (cached for the last view).
   * @param {{filter?: string, sort?: {key: string, direction: 'asc'|'desc'}|null}} [options] View.
   * @returns {Int32Array} Row numbers.
   */
  rowsOf({ filter = '', sort = null } = {}) {
    const id = JSON.stringify([filter.trim(), sort?.key ?? null, sort?.direction ?? null]);
    if (this.view?.id === id) return this.view.rows;
    let rows;
    const test = wordFilter(filter);
    if (test) {
      if (!this.words) {
        this.words = new Array(this.count);
        for (let r = 0; r < this.count; r++) this.words[r] = words(this.values.map((col) => col[r] ?? '').join(' ')).join(' ');
      }
      const list = [];
      for (let r = 0; r < this.count; r++) if (test(this.words[r].split(' '))) list.push(r);
      rows = Int32Array.from(list);
    } else {
      rows = new Int32Array(this.count);
      for (let r = 0; r < this.count; r++) rows[r] = r;
    }
    if (sort) {
      const sign = sort.direction === 'desc' ? -1 : 1;
      const keys = new Array(this.count);
      for (const r of rows) keys[r] = this.cell(r, sort.key);
      const empty = (v) => v === null || v === undefined || v === '';
      rows = Int32Array.from([...rows].sort((a, b) => {
        const av = keys[a];
        const bv = keys[b];
        if (empty(av) || empty(bv)) return empty(av) === empty(bv) ? a - b : empty(av) ? 1 : -1;
        const c = typeof av === 'number' && typeof bv === 'number' ? av - bv : collator.compare(String(av), String(bv));
        return c * sign || a - b;
      }));
    }
    this.view = { id, rows };
    return rows;
  }

  /**
   * The column names in the order the browser shows them: names added in the edit session
   * first, the newest first, so a new TLE is in view at once (maintainer request 2026-12-03);
   * then the names of the file in first-seen order. In the file a new TLE follows the owner's
   * TLEs (research E5); this order is only the display.
   * @returns {string[]} Column names.
   */
  shownColumns() {
    if (this.columns.length === this.baseColumns) return this.columns;
    return [...this.columns.slice(this.baseColumns).reverse(), ...this.columns.slice(0, this.baseColumns)];
  }

  /**
   * A window of rows of a view.
   * @param {{filter?: string, sort?: object|null, start?: number, count?: number}} [options] View and window.
   * @returns {{columns: string[], total: number, shown: number, start: number, rows: (TleRow & {row: number})[]}}
   *   Columns (see `shownColumns`), number of all rows and of rows in the view, and the rows
   *   from `start`.
   */
  query({ filter = '', sort = null, start = 0, count = 200 } = {}) {
    const rows = this.rowsOf({ filter, sort });
    const from = Math.max(0, Math.min(start, rows.length));
    return { columns: this.shownColumns(), total: this.count, shown: rows.length, start: from, rows: [...rows.subarray(from, from + count)].map((r) => this.row(r)) };
  }

  /**
   * Position in a view of the row a page belongs to: the innermost page group around it, else the
   * page's own row.
   * @param {{filter?: string, sort?: object|null}} options View.
   * @param {number} page Page number.
   * @returns {number} Position, or −1.
   */
  positionOfPage(options, page) {
    const rows = this.rowsOf(options);
    let best = -1;
    let bestSpan = Infinity;
    let fallback = -1;
    for (let p = 0; p < rows.length; p++) {
      const r = rows[p];
      if (!this.firstPage[r] || this.firstPage[r] > page || this.lastPage[r] < page) continue;
      if (OWNER_TYPES[this.ownerType[r]] === 'pageGroup') {
        const span = this.lastPage[r] - this.firstPage[r];
        if (span < bestSpan) { best = p; bestSpan = span; }
      } else if (fallback < 0) {
        fallback = p;
      }
    }
    return best >= 0 ? best : fallback;
  }

  /**
   * Exports a view as CSV or JSON (the TLE browser's export, FR-035).
   * @param {{filter?: string, sort?: object|null}} options View.
   * @param {'csv'|'json'} format Format.
   * @param {{key: string, label: string}[]} columns Columns shown, in order.
   * @param {Record<string, string>} levelLabels Owner type → label (CSV level column).
   * @returns {string} File content.
   */
  export(options, format, columns, levelLabels = {}) {
    const rows = this.rowsOf(options);
    if (format === 'csv') {
      const cell = (r, key) => {
        if (key === 'level') return levelLabels[OWNER_TYPES[this.ownerType[r]]] ?? OWNER_TYPES[this.ownerType[r]];
        if (key === 'pages') return !this.firstPage[r] ? null : this.firstPage[r] === this.lastPage[r] ? this.firstPage[r] : `${this.firstPage[r]}–${this.lastPage[r]}`;
        return this.cell(r, key);
      };
      return tableCsv(columns.map((c) => c.label), [...rows].map((r) => columns.map((c) => cell(r, c.key))));
    }
    const names = columns.filter((c) => c.key.startsWith('tle:')).map((c) => c.key.slice(4));
    const out = [...rows].map((r) => {
      const values = Object.create(null);
      for (const name of names) values[name] = this.cell(r, `tle:${name}`);
      return { owner: this.ownerNames[r], level: OWNER_TYPES[this.ownerType[r]], firstPage: this.firstPage[r] || null, lastPage: this.lastPage[r] || null, values };
    });
    return JSON.stringify(out, null, 2);
  }
}
