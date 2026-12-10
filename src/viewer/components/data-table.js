/**
 * <data-table>: a table for the TLE and NOP browsers (FR-035, FR-036): a header row whose
 * column titles sort the table (ascending, then descending), and rows drawn with the virtual list
 * so tables with hundreds of thousands of rows stay fast (FR-082). Wide tables scroll sideways;
 * the header moves with them.
 *
 * Set `columns` ({ key, label, width, className? }) and `rows`; `cell(row, key)` returns a cell's
 * text; an optional `decorate(span, row, key)` may change a drawn cell (the editor's marks and
 * selection boxes, feature 002). Each row element keeps its row as `dataRow`, each cell its
 * column key as `data-key`. Sorting compares numbers numerically and text naturally ("A2" before "A10"), ignoring
 * case; empty values come last.
 * Events: `select` (detail: { row }) and `activate` (detail: { row }, double click or Enter; the
 * double click is taken at its second mousedown, see connectedCallback).
 *
 * Column widths: the grip at the right edge of a column title changes the width by dragging (or
 * the arrow keys when it has the focus); a double click on it fits the width to the title and
 * the loaded rows. Both fire `columnresize` (detail: { key, width }) so the owner can keep it.
 *
 * Remote rows (T230): with `setRemote({ total, load })` the table holds only the rows it has
 * shown; `load(start, count)` fetches a block of rows (from the library worker) when the user
 * scrolls to rows not yet loaded, which show empty meanwhile. Sorting is then done by the owner:
 * a click on a column title fires `sortchange` (detail: { sort }) and the owner calls
 * `setRemote` again with the sorted rows.
 *
 * Cell editing (the editor, feature 002): the owner sets `canEdit(row, key)` ('inline', 'dialog'
 * or false), `commitEdit(row, key, text)` (async; throws an Error whose message is shown at the
 * cell), `openDialog(row, key)` and `deleteCell(row, key)`, and turns `cellCursor` on. Then a
 * double click, Enter or F2 edits a cell in place: Enter saves, Tab and Shift+Tab save and move
 * to the next or previous editable cell, Escape cancels, a click elsewhere saves, and a cell
 * that scrolls out of view is saved. Left and Right move the cell cursor, Delete deletes the
 * cell's content through `deleteCell`. Cells that need more than one field open `openDialog`.
 * While a cell that has content is edited, a small floating toolbar next to it offers Clear (save
 * an empty value) and Delete (through `deleteCell`), like the text tools of office programs.
 */

/** Rows fetched at once in remote mode. */
const BLOCK = 200;

import './virtual-list.js';
import { t, applyTranslations } from '../i18n/i18n.js';
import { iconButton } from '../icons.js';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
/** Narrowest column a drag leaves. */
const MIN_COLUMN = 48;
/** Horizontal space of a cell besides its text (padding 2 × 8 px, a little air). */
export const CELL_PADDING = 20;
/** Space of a column title besides its text (padding, sort arrow, grip). */
export const HEAD_PADDING = 36;

let measureContext = null;

/**
 * Widths of texts in a font, in CSS pixels (measured on a canvas, nothing is drawn).
 * @param {string[]} texts Texts.
 * @param {string} font CSS font, e.g. getComputedStyle(element).font.
 * @returns {number[]} Widths.
 */
export function textWidths(texts, font) {
  measureContext ??= document.createElement('canvas').getContext('2d');
  measureContext.font = font;
  return texts.map((text) => measureContext.measureText(text).width);
}

/**
 * The selected text range in an editable element, as character positions.
 * @param {HTMLElement} el Editable element (one text node).
 * @returns {[number, number]|null} Start and end, or null if the selection is elsewhere.
 */
function caretOf(el) {
  const sel = getSelection();
  if (!sel?.rangeCount || !el.contains(sel.anchorNode)) return null;
  const r = sel.getRangeAt(0);
  const at = (node, offset) => (node === el ? [...el.childNodes].slice(0, offset).reduce((n, c) => n + c.textContent.length, 0) : offset);
  return [at(r.startContainer, r.startOffset), at(r.endContainer, r.endOffset)];
}

/**
 * Selects a text range in an editable element.
 * @param {HTMLElement} el Editable element (one text node).
 * @param {[number, number]} range Start and end positions.
 * @returns {void}
 */
function setCaret(el, [from, to]) {
  const text = el.firstChild;
  const r = document.createRange();
  if (text?.nodeType === Node.TEXT_NODE) {
    r.setStart(text, Math.min(from, text.length));
    r.setEnd(text, Math.min(to, text.length));
  } else {
    r.selectNodeContents(el);
  }
  const sel = getSelection();
  sel.removeAllRanges();
  sel.addRange(r);
}

let hints = 0;

export class DataTable extends HTMLElement {
  /** Whether the cell cursor is on (edit mode). */
  #cursor = false;

  /** @returns {boolean} Whether the cell cursor is on: arrow keys choose a cell to edit. */
  get cellCursor() {
    return this.#cursor;
  }

  /**
   * Turns the cell cursor on or off; while it is on, the list tells screen readers its keys.
   * @param {boolean} on On.
   */
  set cellCursor(on) {
    this.#cursor = Boolean(on);
    if (!this.list) return;
    if (this.#cursor) this.list.setAttribute('aria-describedby', this.cursorHint.id);
    else this.list.removeAttribute('aria-describedby');
  }

  /**
   * Tells screen readers the active cell: column, value and, through the `describe` hook, its
   * edit mark (e.g. "changed, before: …").
   * @returns {void}
   */
  #announceCell() {
    const index = this.list.selectedIndex;
    const row = index >= 0 ? (this.remote ? this.remote.rows.get(index) : this.list.items[index]) : null;
    if (!row) return;
    const keys = this.columns.map((c) => c.key).filter((k) => this.canEdit(row, k));
    if (!keys.length) return;
    if (!keys.includes(this.activeKey)) this.activeKey = keys[0];
    const column = this.columns.find((c) => c.key === this.activeKey);
    const v = this.cell(row, this.activeKey);
    const value = v === null || v === undefined || v === '' ? t('table.emptyCell') : String(v);
    const mark = this.describe?.(row, this.activeKey);
    this.announce(`${column?.label ?? this.activeKey}: ${value}${mark ? ` (${mark})` : ''}`);
  }

  /**
   * Gives screen readers a message (polite).
   * @param {string} text Message.
   * @returns {void}
   */
  announce(text) {
    // The same text twice in a row is read again only if the region changes in between.
    this.announcer.textContent = '';
    requestAnimationFrame(() => {
      this.announcer.textContent = text;
    });
  }

  /** Builds header and body. */
  connectedCallback() {
    if (this.list) return;
    this.className = 'data-table';
    this.columns = [];
    this.allRows = [];
    this.sort = null;
    this.cell = (row, key) => row[key];
    this.scroller = document.createElement('div');
    this.scroller.className = 'data-table-scroll';
    this.header = document.createElement('div');
    this.header.className = 'data-table-header';
    this.header.setAttribute('role', 'row');
    this.list = document.createElement('virtual-list');
    this.remote = null;
    this.list.renderRow = (row, el) => this.#renderRow(this.remote ? this.#remoteRow(row) : row, el);
    this.canEdit = () => false;
    this.#cursor = false;
    this.activeKey = null;
    // Screen readers (T088): the list announces only its rows; the active cell, refused values
    // and the keys of the cell cursor and of the cell editor are told through these elements.
    this.announcer = document.createElement('span');
    this.announcer.className = 'visually-hidden';
    this.announcer.setAttribute('aria-live', 'polite');
    this.cursorHint = document.createElement('span');
    this.cursorHint.className = 'visually-hidden';
    this.cursorHint.id = `data-table-cursor-${++hints}`;
    this.cursorHint.dataset.i18n = 'table.cursorKeys';
    this.editorHint = document.createElement('span');
    this.editorHint.className = 'visually-hidden';
    this.editorHint.id = `data-table-editor-${hints}`;
    this.editorHint.dataset.i18n = 'table.editorKeys';
    this.editor = null;
    // Cell editing: these listeners run before the list's own (capture), so Enter edits a cell
    // instead of opening the page.
    // A double click edits a cell. Every click selects the row and redraws its cells, so by the
    // time of the dblclick event the clicked cell is gone; Safari then sends no dblclick at all.
    // Editing therefore starts at the second mousedown, while the cell is still there.
    // The same holds for opening a row (event `activate`) with a double click on other cells.
    this.addEventListener('mousedown', (e) => {
      if (e.detail !== 2 || e.button !== 0 || this.editor?.input.contains(e.target)) return;
      const at = this.#cellAt(e.target);
      if (!at) return;
      if (this.canEdit(at.row, at.key)) {
        e.preventDefault(); // keeps the focus in the editor
        this.startEdit(at.index, at.key);
      } else if (!this.editor) {
        this.list.select(at.index);
        this.dispatchEvent(new CustomEvent('activate', { detail: { row: at.row } }));
      }
    }, true);
    // The list's own double click would open the row a second time (where the browser sends it).
    this.addEventListener('dblclick', (e) => e.stopPropagation(), true);
    this.addEventListener('click', (e) => {
      const at = this.#cellAt(e.target);
      if (at && this.cellCursor && this.canEdit(at.row, at.key)) this.activeKey = at.key;
    }, true);
    this.list.addEventListener('keydown', (e) => this.#onCursorKey(e), true);
    const rowOf = (item) => (this.remote ? this.remote.rows.get(item) ?? null : item);
    this.list.addEventListener('select', (e) => e.detail && this.dispatchEvent(new CustomEvent('select', { detail: { row: rowOf(e.detail.item) } })));
    this.list.addEventListener('activate', (e) => e.detail && this.dispatchEvent(new CustomEvent('activate', { detail: { row: rowOf(e.detail.item) } })));
    this.list.addEventListener('select', () => {
      if (this.#cursor && !this.editor) this.#announceCell();
    });
    this.scroller.append(this.header, this.list);
    this.append(this.scroller, this.announcer, this.cursorHint, this.editorHint);
    applyTranslations(this.cursorHint);
    applyTranslations(this.editorHint);
    // The floating tools follow the edited cell when the table scrolls.
    this.addEventListener('scroll', () => this.#placeTools(), true);
  }

  /**
   * Builds the floating tools of the edited cell (once).
   * @returns {HTMLElement} Toolbar.
   */
  #cellTools() {
    if (this.tools) return this.tools;
    const bar = document.createElement('div');
    bar.className = 'cell-tools';
    bar.setAttribute('role', 'toolbar');
    bar.dataset.i18nAttr = 'aria-label:edit.cellTools';
    bar.setAttribute('aria-label', t('edit.cellTools'));
    const clear = iconButton('eraser', 'edit.clearCell', { iconOnly: true });
    clear.addEventListener('click', () => {
      if (!this.editor) return;
      this.editor.input.textContent = '';
      this.finishEdit('save');
    });
    const remove = iconButton('trash', 'edit.deleteCell', { iconOnly: true, className: 'danger' });
    remove.addEventListener('click', async () => {
      const editor = this.editor;
      if (!editor) return;
      await this.finishEdit('cancel');
      await this.deleteCell?.(editor.row, editor.key);
    });
    bar.append(clear, remove);
    // A click on the tools must not take the focus from the field (that would save it first).
    bar.addEventListener('pointerdown', (e) => e.preventDefault());
    for (const type of ['click', 'dblclick']) bar.addEventListener(type, (e) => e.stopPropagation());
    applyTranslations(bar);
    bar.hidden = true;
    this.append(bar);
    this.tools = bar;
    return bar;
  }

  /** Puts the floating tools above the edited cell (below it near the top of the table). */
  #placeTools() {
    const bar = this.tools;
    if (!bar || bar.hidden || !this.editor) return;
    const cell = this.editor.input.getBoundingClientRect();
    const area = this.list.getBoundingClientRect();
    if (!this.editor.input.isConnected || cell.bottom < area.top || cell.top > area.bottom) {
      bar.style.visibility = 'hidden';
      return;
    }
    bar.style.visibility = '';
    const { width, height } = bar.getBoundingClientRect();
    const above = cell.top - height - 6;
    bar.style.top = `${above >= area.top ? above : cell.bottom + 6}px`;
    bar.style.left = `${Math.max(area.left + 4, Math.min(cell.right - width, area.right - width - 4))}px`;
  }

  /**
   * Sets the columns.
   * @param {{key: string, label: string, width: number, className?: string}[]} columns Columns.
   * @returns {void}
   */
  setColumns(columns) {
    this.columns = columns;
    if (this.sort && !columns.some((c) => c.key === this.sort.key)) this.sort = null;
    this.#applyWidths();
    this.header.replaceChildren(...columns.map((c) => {
      const cell = document.createElement('div');
      cell.className = 'data-table-headcell';
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `data-table-head ${c.className ?? ''}`.trim();
      b.setAttribute('role', 'columnheader');
      b.textContent = c.label;
      b.title = c.label;
      const state = this.sort?.key === c.key ? this.sort.direction : 'none';
      b.setAttribute('aria-sort', state === 'asc' ? 'ascending' : state === 'desc' ? 'descending' : 'none');
      b.addEventListener('click', () => this.sortBy(c.key));
      cell.append(b, this.#grip(c));
      return cell;
    }));
    this.#apply();
  }

  /** Writes the column widths to the grid of header and rows. */
  #applyWidths() {
    const width = this.columns.reduce((n, c) => n + c.width, 0);
    this.style.setProperty('--table-width', `${width}px`);
    this.style.setProperty('--table-columns', this.columns.map((c) => `${c.width}px`).join(' '));
  }

  /**
   * The grip at the right edge of a column title: drag (or arrow keys) to change the width,
   * double click to fit it to the content.
   * @param {{key: string, label: string, width: number}} c Column.
   * @returns {HTMLElement} Grip.
   */
  #grip(c) {
    const grip = document.createElement('span');
    grip.className = 'col-resizer';
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-orientation', 'vertical');
    grip.tabIndex = 0;
    grip.title = t('table.resizeColumn');
    grip.setAttribute('aria-label', `${t('table.resizeColumn')}: ${c.label}`);
    const set = (w) => {
      c.width = Math.round(Math.max(MIN_COLUMN, w));
      this.#applyWidths();
    };
    const done = () => this.dispatchEvent(new CustomEvent('columnresize', { detail: { key: c.key, width: c.width } }));
    let lastDown = 0;
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      // A second press soon after the first is a double click: fit the width. (Taken here, as
      // preventing the press for dragging keeps browsers from sending dblclick.)
      if (e.timeStamp - lastDown < 400) {
        lastDown = 0;
        set(this.fitWidth(c));
        done();
        return;
      }
      lastDown = e.timeStamp;
      const startX = e.clientX;
      const startW = c.width;
      grip.setPointerCapture?.(e.pointerId);
      this.classList.add('resizing-column');
      const move = (ev) => set(startW + ev.clientX - startX);
      const up = () => {
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', up);
        this.classList.remove('resizing-column');
        if (c.width !== startW) done();
      };
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', up);
    });
    grip.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
      if (!step) return;
      e.preventDefault();
      e.stopPropagation();
      set(c.width + step);
      clearTimeout(this.gripTimer);
      this.gripTimer = setTimeout(done, 300);
    });
    return grip;
  }

  /**
   * The width that shows a column's title and the values of the rows loaded so far in full.
   * @param {{key: string, label: string}} c Column.
   * @returns {number} Width in CSS pixels.
   */
  fitWidth(c) {
    const rows = this.remote ? [...this.remote.rows.values()] : this.allRows;
    const texts = rows.map((r) => this.cell(r, c.key)).filter((v) => v !== null && v !== undefined && v !== '').map(String);
    const head = getComputedStyle(this.header.querySelector('.data-table-head') ?? this);
    const title = textWidths([c.label], head.font)[0] + HEAD_PADDING;
    const values = texts.length ? Math.max(...textWidths(texts, getComputedStyle(this.list).font)) + CELL_PADDING : 0;
    return Math.ceil(Math.max(title, values));
  }

  /**
   * Sets the rows (in their natural order; the current sort applies).
   * @param {object[]} rows Rows.
   * @returns {void}
   */
  setRows(rows) {
    this.remote = null;
    this.allRows = rows;
    this.#apply();
  }

  /**
   * Shows rows that are loaded on demand (see above).
   * @param {{total: number, load: (start: number, count: number) => Promise<object[]>}} source
   *   Number of rows and the loader of a block.
   * @returns {void}
   */
  setRemote({ total, load }) {
    const token = (this.remote?.token ?? 0) + 1;
    this.remote = { token, total, load, rows: new Map(), pending: new Set() };
    this.list.selectedIndex = -1;
    const positions = new Array(total);
    for (let i = 0; i < total; i++) positions[i] = i;
    this.list.items = positions;
  }

  /**
   * The row at a position in remote mode, starting to load its block when missing.
   * @param {number} position Position.
   * @returns {object|null} Row, or null while loading.
   */
  #remoteRow(position) {
    const remote = this.remote;
    const row = remote.rows.get(position);
    if (row) return row;
    const block = Math.floor(position / BLOCK) * BLOCK;
    if (!remote.pending.has(block)) {
      remote.pending.add(block);
      remote.load(block, BLOCK).then((rows) => {
        if (this.remote !== remote) return;
        rows.forEach((r, i) => remote.rows.set(block + i, r));
        this.list.refresh();
      }).catch(() => remote.pending.delete(block));
    }
    return null;
  }

  /** @returns {object[]} The rows as shown (sorted). */
  get shownRows() {
    return this.list.items;
  }

  /**
   * Sorts by a column: ascending, then descending, then back to the natural order.
   * @param {string} key Column key.
   * @returns {void}
   */
  sortBy(key) {
    const next = this.sort?.key !== key ? 'asc' : this.sort.direction === 'asc' ? 'desc' : null;
    this.sort = next ? { key, direction: next } : null;
    this.setColumns(this.columns);
    if (this.remote) this.dispatchEvent(new CustomEvent('sortchange', { detail: { sort: this.sort } }));
  }

  /** Sorts the rows and shows them, keeping the selected row selected. */
  #apply() {
    if (!this.list || this.remote) return;
    const selected = this.list.items[this.list.selectedIndex];
    let rows = this.allRows;
    if (this.sort) {
      const { key, direction } = this.sort;
      const sign = direction === 'desc' ? -1 : 1;
      const value = (r) => this.cell(r, key);
      rows = rows.map((r, i) => ({ r, i, v: value(r) })).sort((a, b) => {
        const am = a.v === null || a.v === undefined || a.v === '';
        const bm = b.v === null || b.v === undefined || b.v === '';
        if (am || bm) return am === bm ? a.i - b.i : am ? 1 : -1;
        const c = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : collator.compare(String(a.v), String(b.v));
        return c * sign || a.i - b.i;
      }).map((x) => x.r);
    }
    this.list.selectedIndex = selected ? rows.indexOf(selected) : -1;
    this.list.items = rows;
  }

  /**
   * Selects a row and scrolls it into view without firing `select`.
   * @param {object|number} row Row (its position in remote mode).
   * @returns {boolean} True if the row is shown.
   */
  mark(row) {
    const i = this.remote ? row : this.list.items.indexOf(row);
    if (i >= 0) this.list.mark(i);
    return i >= 0;
  }

  /**
   * The cell under an element.
   * @param {EventTarget} target Clicked element.
   * @returns {{index: number, key: string, row: object}|null} Row position, column key and row.
   */
  #cellAt(target) {
    const span = target?.closest?.('[data-key]');
    const rowEl = span?.closest('.vl-row');
    if (!span || !rowEl?.dataRow) return null;
    return { index: Number(rowEl.dataset.index), key: span.dataset.key, row: rowEl.dataRow };
  }

  /**
   * The row at a position, loading its block in remote mode when needed.
   * @param {number} index Position.
   * @returns {Promise<object|null>} Row.
   */
  async #rowAt(index) {
    if (!this.remote) return this.list.items[index] ?? null;
    const known = this.remote.rows.get(index);
    if (known) return known;
    const block = Math.floor(index / BLOCK) * BLOCK;
    const rows = await this.remote.load(block, BLOCK);
    rows.forEach((r, i) => this.remote.rows.set(block + i, r));
    return this.remote.rows.get(index) ?? null;
  }

  /**
   * Loads the rows shown again, keeping positions, selection and scrolling (after an edit).
   * @returns {void}
   */
  reloadRows() {
    if (!this.remote) return;
    this.remote.rows.clear();
    this.remote.pending.clear();
    this.list.refresh();
  }

  /**
   * Keys of the cell cursor (edit mode): Left/Right move it, Enter or F2 edit, Delete deletes.
   * @param {KeyboardEvent} e Key event.
   * @returns {void}
   */
  #onCursorKey(e) {
    if (!this.cellCursor || this.editor || e.target !== this.list) return;
    const index = this.list.selectedIndex;
    const row = index >= 0 ? (this.remote ? this.remote.rows.get(index) : this.list.items[index]) : null;
    if (!row) return;
    const keys = this.columns.map((c) => c.key).filter((k) => this.canEdit(row, k));
    if (!keys.length) return;
    if (!keys.includes(this.activeKey)) this.activeKey = keys[0];
    const at = keys.indexOf(this.activeKey);
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      this.activeKey = keys[Math.max(0, Math.min(keys.length - 1, at + (e.key === 'ArrowRight' ? 1 : -1)))];
      this.list.refresh();
      this.#scrollToKey(this.activeKey);
      this.#announceCell();
    } else if (e.key === 'Enter' || e.key === 'F2') {
      this.startEdit(index, this.activeKey);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      this.deleteCell?.(row, this.activeKey);
    } else {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  /**
   * Scrolls sideways so that a column is in view.
   * @param {string} key Column key.
   * @returns {void}
   */
  #scrollToKey(key) {
    let left = 0;
    for (const c of this.columns) {
      if (c.key === key) {
        if (left < this.scroller.scrollLeft) this.scroller.scrollLeft = left;
        else if (left + c.width > this.scroller.scrollLeft + this.scroller.clientWidth) this.scroller.scrollLeft = left + c.width - this.scroller.clientWidth;
        return;
      }
      left += c.width;
    }
  }

  /**
   * Starts editing a cell in place (or opens the owner's dialog for cells that need it).
   * @param {number} index Row position.
   * @param {string} key Column key.
   * @returns {Promise<void>} Resolves when the editor is open.
   */
  async startEdit(index, key) {
    if (this.editor?.index === index && this.editor.key === key) return;
    if (this.editor) await this.finishEdit('save');
    if (this.editor) return; // the open cell could not be saved
    const row = await this.#rowAt(index);
    const mode = row ? this.canEdit(row, key) : false;
    if (!mode) return;
    this.activeKey = key;
    if (this.list.selectedIndex !== index) this.list.select(index);
    if (mode === 'dialog') {
      this.openDialog?.(row, key);
      return;
    }
    // An editable text element, not an <input>: Safari offers its password AutoFill (the key
    // icon) for input fields that look like a user name (a column "USERNAME"), even with
    // autocomplete="off" or as a search field; it never does for editable text.
    const input = document.createElement('span');
    input.className = 'cell-editor';
    input.contentEditable = 'plaintext-only';
    if (input.contentEditable !== 'plaintext-only') input.contentEditable = 'true';
    input.setAttribute('role', 'textbox');
    input.spellcheck = false;
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('autocapitalize', 'off');
    input.enterKeyHint = 'done';
    const value = this.cell(row, key);
    input.textContent = value === null || value === undefined ? '' : String(value);
    input.setAttribute('aria-label', this.columns.find((c) => c.key === key)?.label ?? key);
    input.setAttribute('aria-describedby', this.editorHint.id);
    const editor = { index, key, row, input, original: input.textContent, busy: false };
    this.editor = editor;
    // Clear and Delete only for a cell that has content (a TLE).
    const tools = this.deleteCell ? this.#cellTools() : null;
    if (tools) tools.hidden = value === null || value === undefined;
    // Keys stay in the field (the list would move the selection), except the ones that end editing.
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') this.finishEdit('save');
      else if (e.key === 'Escape') this.finishEdit('cancel');
      else if (e.key === 'Tab') this.finishEdit(e.shiftKey ? 'previous' : 'next');
      else return;
      e.preventDefault();
    });
    // The field's own events stay in it ('select' is also the name of the list's row event).
    for (const type of ['click', 'dblclick', 'pointerdown', 'select']) input.addEventListener(type, (e) => e.stopPropagation());
    // One line of plain text: line breaks (pasted or typed) become spaces.
    input.addEventListener('beforeinput', (e) => {
      if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') e.preventDefault();
    });
    input.addEventListener('paste', (e) => {
      e.preventDefault();
      const text = (e.clipboardData?.getData('text/plain') ?? '').replace(/[\r\n]+/g, ' ');
      document.execCommand('insertText', false, text);
    });
    input.addEventListener('blur', () => {
      // A click elsewhere saves; a redraw that moves the field elsewhere does not end editing.
      setTimeout(() => {
        if (this.editor === editor && !editor.busy && document.activeElement !== input) this.finishEdit('save', { refocus: false });
      }, 0);
    });
    this.#scrollToKey(key);
    this.list.refresh();
    input.focus();
    setCaret(input, [0, input.textContent.length]);
    this.#placeTools();
  }

  /**
   * Ends cell editing.
   * @param {'save'|'cancel'|'next'|'previous'} how Save, cancel, or save and move.
   * @param {{refocus?: boolean}} [options] Give the focus back to the table (not after a click elsewhere).
   * @returns {Promise<void>} Resolves when done; the editor stays open if saving failed.
   */
  async finishEdit(how, { refocus = true } = {}) {
    const editor = this.editor;
    if (!editor || editor.busy) return;
    const text = editor.input.textContent;
    if (how !== 'cancel' && text !== editor.original) {
      editor.busy = true;
      try {
        await this.commitEdit(editor.row, editor.key, text);
      } catch (e) {
        editor.busy = false;
        editor.input.classList.add('invalid');
        editor.input.title = e.message;
        editor.input.setAttribute('aria-invalid', 'true');
        this.announce(e.message);
        this.dispatchEvent(new CustomEvent('editerror', { detail: { message: e.message } }));
        editor.input.focus();
        return;
      }
    }
    this.editor = null;
    if (this.tools) this.tools.hidden = true;
    this.list.refresh();
    if (refocus) this.list.focus();
    if (how === 'next' || how === 'previous') await this.#move(editor.index, editor.key, how === 'next' ? 1 : -1);
  }

  /**
   * Edits the next or previous cell that can be edited in place (along the row, then the next row).
   * @param {number} index Row position.
   * @param {string} key Column key.
   * @param {1|-1} step Direction.
   * @returns {Promise<void>} Resolves when the next editor is open.
   */
  async #move(index, key, step) {
    const keys = this.columns.map((c) => c.key);
    let i = index;
    let k = keys.indexOf(key) + step;
    const total = this.remote ? this.remote.total : this.list.items.length;
    for (let guard = 0; guard < keys.length * 3 && i >= 0 && i < total; guard++) {
      if (k < 0 || k >= keys.length) {
        i += step;
        k = step > 0 ? 0 : keys.length - 1;
        continue;
      }
      const row = await this.#rowAt(i);
      if (row && this.canEdit(row, keys[k]) === 'inline') {
        await this.startEdit(i, keys[k]);
        return;
      }
      k += step;
    }
  }

  /**
   * Draws one row.
   * @param {object} row Row.
   * @param {HTMLElement} el Row element.
   * @returns {void}
   */
  #renderRow(row, el) {
    el.classList.add('data-table-row');
    // A cell being edited whose row scrolls out of view is saved.
    if (this.editor && el.contains(this.editor.input) && Number(el.dataset.index) !== this.editor.index) {
      this.finishEdit('save', { refocus: false });
    }
    el.dataRow = row;
    if (!row) {
      el.replaceChildren(...this.columns.map(() => document.createElement('span')));
      return;
    }
    el.replaceChildren(...this.columns.map((c) => {
      const span = document.createElement('span');
      const v = this.cell(row, c.key);
      span.textContent = v === null || v === undefined ? '' : String(v);
      span.title = span.textContent;
      if (c.className) span.className = c.className;
      span.dataset.key = c.key;
      this.decorate?.(span, row, c.key);
      const index = Number(el.dataset.index);
      if (this.editor && this.editor.index === index && this.editor.key === c.key) {
        // Moving the field to the redrawn cell keeps its focus and cursor.
        const { input } = this.editor;
        const focused = document.activeElement === input;
        const range = focused ? caretOf(input) : null;
        span.replaceChildren(input);
        span.classList.add('editing');
        if (focused) {
          input.focus();
          if (range) setCaret(input, range);
        }
        requestAnimationFrame(() => this.#placeTools());
      } else if (this.cellCursor && index === this.list.selectedIndex && c.key === this.activeKey) {
        span.classList.add('cell-active');
      }
      return span;
    }));
  }
}

customElements.define('data-table', DataTable);
