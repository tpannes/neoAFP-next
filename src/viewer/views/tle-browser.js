/**
 * TLE browser (FR-035): all index values (Tag Logical Elements) of the shown AFP file as a
 * table. One row per page group (or page, or document) that carries TLEs, one column per TLE
 * name, after the page information columns (pages, page group or page name, level), which are
 * no TLEs and are drawn apart and never edited. Columns sort by a click on their title and can be
 * hidden (the hidden columns are remembered as the `tleHiddenColumns` preference). The
 * search box keeps the rows whose values match. The rows and columns shown can be exported as
 * JSON or CSV. The code page for TLEs can be chosen here (FR-037).
 *
 * The table stays in the library worker (T230): mass output has hundreds of thousands of rows.
 * The browser asks for the number of rows of the current view (filter and sort) and the table
 * loads the rows it shows in blocks (data-table remote mode); filtering, sorting, finding a
 * page's row and the export run in the worker (queryTleTable, findTleRowOfPage, exportTleTable).
 *
 * Selecting a row marks its first page in the thumbnails (event `pageselect`); a double click or
 * Enter opens that page in the page viewer (event `openpage`); `revealPage(page)` selects the row
 * of a page (thumbnail clicks).
 *
 * Edit mode (feature 002-afp-editor, FR-010–FR-016, contracts/ui.md), turned on with
 * `setEditing(true)` while the file is in edit mode (the switch right of the search box): TLE cells are edited in place (double click, Enter or F2; Enter saves, Tab moves on, Escape
 * cancels, Delete deletes the cell's TLEs; an empty cell gets a new TLE, a field left empty
 * saves an empty value); a cell with the same TLE name more than once opens a dialog with one
 * field per TLE; the Edit menu sets a value, adds or deletes TLEs, or finds and replaces text (plain text, no
 * placeholders or regular expressions), for all rows shown (search box). Changed, added and deleted values are
 * marked; the change goes to the worker, and the event `editchange` (detail: { message }) tells
 * the viewer.
 */

import { textWidths, CELL_PADDING, HEAD_PADDING } from '../components/data-table.js';
import { autoColumnWidth } from '../column-widths.js';
import '../components/menu-button.js';
import '../components/codepage-settings.js';
import { t, onLanguageChange, applyTranslations } from '../i18n/i18n.js';
import { icon, iconButton } from '../icons.js';
import { loadPrefs, savePrefs } from '../prefs.js';
import { saveBlob, tableFileName } from '../download.js';
import '../components/edit-bar.js';
import { formDialog, errorText } from '../components/edit-dialog.js';

/** What the library shows for characters that cannot be shown (lib/meta/hex.js PLACEHOLDER). */
const PLACEHOLDER = '·';

/**
 * Shows CR and LF in a value as "\r" and "\n" (a backslash shown as "\\"), so a one-line
 * field keeps them exactly and any other character stays as it is (a browser drops or
 * normalizes line breaks in form fields; test reports 4 and 5, findings 10 and 7). Values
 * without line breaks are shown unchanged.
 * @param {string} value Value as it is.
 * @returns {string} Value for the field.
 */
const showBreaks = (value) => (/[\r\n]/.test(value) ? value.replace(/\\/g, '\\\\').replace(/\r/g, '\\r').replace(/\n/g, '\\n') : value);

/**
 * Turns the field's text back into the value (the reverse of showBreaks for a value that had
 * line breaks).
 * @param {string} text Text of the field.
 * @returns {string} Value.
 */
const readBreaks = (text) => text.replace(/\\(\\|r|n)/g, (_, c) => (c === 'r' ? '\r' : c === 'n' ? '\n' : '\\'));

/** Rows of the file whose values set the automatic column widths. */
const WIDTH_SAMPLE = 200;
/** Column widths kept per column (TLE name), the most recent first; older ones are dropped. */
const KEPT_WIDTHS = 300;

/** Columns before the TLE names: page information, no TLEs (each can be hidden). */
const FIXED = ['pages', 'owner', 'level'];

export class TleBrowser extends HTMLElement {
  /**
   * Connects the browser.
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @param {HTMLElement} app Application frame (status messages of the editor).
   * @returns {Promise<void>} Resolves when built.
   */
  async attach(client, app) {
    this.client = client;
    this.app = app;
    this.hidden_ = new Set(loadPrefs().tleHiddenColumns);
    this.classList.add('table-browser');
    const bar = document.createElement('div');
    bar.className = 'browser-toolbar';
    const box = document.createElement('label');
    box.className = 'search-box';
    this.input = document.createElement('input');
    this.input.type = 'search';
    this.input.dataset.i18nAttr = 'placeholder:tleBrowser.search,aria-label:tleBrowser.search';
    let timer = null;
    this.input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => this.#filter(), 200); });
    box.append(icon('search'), this.input);
    this.columnsButton = iconButton('columns', 'tleBrowser.columns');
    this.columnsMenu = document.createElement('div');
    this.columnsMenu.className = 'menu-popup columns-menu';
    this.columnsMenu.hidden = true;
    this.columnsButton.setAttribute('aria-expanded', 'false');
    this.columnsButton.addEventListener('click', () => this.#toggleColumnsMenu());
    document.addEventListener('pointerdown', (e) => {
      if (!this.columnsMenu.hidden && !this.columnsWrap.contains(e.target)) this.#toggleColumnsMenu(false);
    });
    this.columnsWrap = document.createElement('span');
    this.columnsWrap.className = 'menu-button';
    this.columnsWrap.append(this.columnsButton, this.columnsMenu);
    this.codePage = document.createElement('codepage-settings');
    await this.codePage.attach(client, ['tle']);
    this.codePage.addEventListener('change', () => {
      this.load();
      this.dispatchEvent(new CustomEvent('tlecodepagechange', { bubbles: true }));
    });
    this.exportMenu = document.createElement('menu-button');
    this.exportMenu.setup('download', 'export.label', [
      { labelKey: 'export.json', icon: 'fileJson', run: () => this.#export('json') },
      { labelKey: 'export.csv', icon: 'fileCsv', run: () => this.#export('csv') },
    ]);
    const spacer = document.createElement('span');
    spacer.className = 'spacer';
    this.editing = false;
    this.editMenu = document.createElement('menu-button');
    this.editMenu.setup('list', 'tleEdit.menu', [
      { labelKey: 'tleEdit.setValue', icon: 'edit', run: () => this.#setValueDialog() },
      { labelKey: 'tleEdit.add', icon: 'plus', run: () => this.#addDialog() },
      { labelKey: 'tleEdit.delete', icon: 'trash', run: () => this.#deleteDialog() },
      { labelKey: 'tleEdit.replace', icon: 'replace', run: () => this.#replaceDialog() },
    ], { iconOnly: true });
    this.editMenu.classList.add('edit-menu');
    this.editMenu.hidden = true;
    // Edit mode of the shown file (feature 002): editing covers only TLEs, so the switch, the
    // pending changes, Undo, Discard and Save sit here; the Edit menu follows the switch.
    this.editBar = document.createElement('edit-bar');
    this.editBar.attach(client, app);
    this.editBar.tools.prepend(this.editMenu);
    this.editBar.addEventListener('editmodechange', (e) => this.setEditing(e.detail.active));
    this.editBar.addEventListener('editsreset', () => this.reload());
    // Every edit updates the pending count; its message goes to the status bar.
    this.addEventListener('editchange', async (e) => {
      await this.editBar.refresh();
      if (e.detail?.message) app.setStatus(e.detail.message);
    });
    // The edit switch stays right of the search box; its tools open to its right.
    bar.append(box, this.editBar, spacer, this.codePage, this.columnsWrap, this.exportMenu);
    this.table = document.createElement('data-table');
    this.empty = document.createElement('div');
    this.empty.className = 'empty-state';
    this.append(bar, this.table, this.empty);
    this.table.cell = (row, key) => this.#cell(row, key);
    this.table.decorate = (span, row, key) => this.#decorate(span, row, key);
    this.table.describe = (row, key) => this.#describe(row, key);
    // Editing in the cells (edit mode): one field per cell, a dialog where a cell holds several TLEs.
    // A cell with several TLEs of its name, or whose shown text has "·" for characters that
    // cannot be shown, opens in the dialog: it edits the values as they are, so characters the
    // user did not touch stay (test report 2 finding 7).
    this.table.canEdit = (row, key) => {
      if (!this.editing || !key.startsWith('tle:')) return false;
      const name = key.slice(4);
      return row.multi?.includes(name) || String(row.values?.[name] ?? '').includes(PLACEHOLDER) ? 'dialog' : 'inline';
    };
    this.table.commitEdit = (row, key, text) => this.#commitCell(row, key.slice(4), text);
    this.table.openDialog = (row, key) => this.#cellDialog(row, key.slice(4));
    this.table.deleteCell = (row, key) => this.#deleteCell(row, key.slice(4));
    this.table.addEventListener('editerror', (e) => this.dispatchEvent(new CustomEvent('editchange', { bubbles: true, detail: { message: e.detail.message } })));
    this.table.addEventListener('select', (e) => e.detail.row?.firstPage && this.dispatchEvent(new CustomEvent('pageselect', { detail: { page: e.detail.row.firstPage } })));
    this.table.addEventListener('activate', (e) => e.detail.row?.firstPage && this.dispatchEvent(new CustomEvent('openpage', { detail: { page: e.detail.row.firstPage } })));
    this.table.addEventListener('sortchange', () => this.#filter());
    // A width set by dragging (or fitted by a double click) is kept per column, also for other files.
    this.table.addEventListener('columnresize', (e) => {
      const kept = { [e.detail.key]: e.detail.width, ...loadPrefs().tleColumnWidths };
      kept[e.detail.key] = e.detail.width;
      savePrefs({ tleColumnWidths: Object.fromEntries(Object.entries(kept).slice(0, KEPT_WIDTHS)) });
    });
    applyTranslations(this);
    onLanguageChange(() => this.#show());
  }

  /**
   * Shows the TLEs of a document (loaded when the browser is shown).
   * @param {string|null} documentId Document id.
   * @param {string} [name] File name (for export file names).
   * @returns {Promise<void>} Resolves when the file's edit state is shown.
   */
  async setDocument(documentId, name = '') {
    // A cell editor of the document shown before is closed without saving (code review F-16).
    this.table.finishEdit('cancel', { refocus: false });
    this.documentId = documentId;
    this.documentName = name;
    this.data = null;
    this.loadedFor = null;
    await this.editBar.setDocument(documentId);
    this.setEditing(this.editBar.active);
  }

  /**
   * Loads the table if the document changed since it was last loaded.
   * @returns {Promise<void>} Resolves when shown.
   */
  async ensureLoaded() {
    if (this.documentId && this.loadedFor !== this.documentId) await this.load();
  }

  /**
   * Loads (or reloads, after a code page change) the table.
   * @returns {Promise<void>} Resolves when shown.
   */
  async load() {
    const id = this.documentId;
    if (!id) return;
    this.loadedFor = id;
    // The first rows in the file's order also give the automatic column widths.
    const data = await this.client.call('queryTleTable', id, { count: WIDTH_SAMPLE });
    if (id !== this.documentId) return;
    if (this.widthsFor !== id) {
      this.widthsFor = id;
      this.autoWidths = new Map();
    }
    this.sample = data.rows;
    this.data = { columns: data.columns, total: data.total };
    this.#show();
  }

  /**
   * Returns a cell value.
   * @param {object} row Table row.
   * @param {string} key Column key.
   * @returns {string|number|null} Value.
   */
  #cell(row, key) {
    if (key === 'owner') return row.ownerName;
    if (key === 'level') return t(`owner.${row.ownerType}`);
    if (key === 'pages') return row.firstPage === null ? null : row.firstPage === row.lastPage ? row.firstPage : `${row.firstPage}–${row.lastPage}`;
    return row.values[key.slice(4)] ?? null;
  }

  /**
   * Marks edited cells (edit mode).
   * @param {HTMLElement} span Cell.
   * @param {object} row Row.
   * @param {string} key Column key.
   * @returns {void}
   */
  #decorate(span, row, key) {
    const mark = key.startsWith('tle:') ? row.edits?.[key.slice(4)] : null;
    if (!mark) return;
    span.classList.add(`edit-${mark.state}`);
    if (mark.state === 'deleted') span.textContent = mark.before;
    span.title = mark.state === 'added' ? t('tleEdit.added') : t('tleEdit.was', { value: mark.before });
  }

  /**
   * The edit mark of a cell in words, for screen readers (T088; the marks are colours).
   * @param {object} row Row.
   * @param {string} key Column key.
   * @returns {string} E.g. "changed, before: A-100", or '' for an unchanged cell.
   */
  #describe(row, key) {
    const mark = key.startsWith('tle:') ? row.edits?.[key.slice(4)] : null;
    if (!mark) return '';
    if (mark.state === 'added') return t('tleEdit.added');
    return `${t(`tleEdit.state.${mark.state}`)}, ${t('tleEdit.was', { value: mark.before })}`;
  }

  /** Builds the columns and rows. */
  #show() {
    const d = this.data;
    this.empty.hidden = Boolean(d?.total);
    this.table.hidden = !d?.total;
    this.empty.textContent = d ? t('tle.none') : '';
    if (!d) return;
    const widths = { owner: 160, level: 110, pages: 80 };
    const kept = loadPrefs().tleColumnWidths;
    // The owner's columns are no TLEs and cannot be edited: drawn apart from the TLE columns,
    // with a separator after the last one shown.
    const fixed = FIXED.filter((key) => !this.hidden_.has(key));
    const columns = [
      ...fixed.map((key, i) => ({
        key, label: t(`tleBrowser.col.${key}`), width: kept[key] ?? widths[key],
        className: `fixed-col${key === 'pages' ? ' num' : ''}${i === fixed.length - 1 ? ' last-fixed' : ''}`,
      })),
      ...d.columns.map((name) => ({ key: `tle:${name}`, label: name, width: kept[`tle:${name}`] ?? this.#autoWidth(name) })),
    ].filter((c) => !this.hidden_.has(c.key));
    this.table.setColumns(columns);
    this.#filter();
    this.#fillColumnsMenu();
  }

  /**
   * The automatic width of a TLE column from the first rows of the file (column-widths.js); kept
   * while the file is shown, so edits do not make the columns jump.
   * @param {string} name TLE name.
   * @returns {number} Width in CSS pixels.
   */
  #autoWidth(name) {
    let w = this.autoWidths.get(name);
    if (w === undefined) {
      const cellFont = getComputedStyle(this.table.list ?? this.table).font;
      const headFont = `700 12.5px ${getComputedStyle(this.table).fontFamily}`;
      const title = textWidths([name], headFont)[0] + HEAD_PADDING;
      const sample = (this.sample ?? []).map((r) => r.values[name]);
      w = autoColumnWidth(sample, title, (texts) => textWidths(texts, cellFont), CELL_PADDING);
      this.autoWidths.set(name, w);
    }
    return w;
  }

  /** @returns {{filter: string, sort: object|null}} The current view: search box and sort column. */
  #view() {
    return { filter: this.input.value, sort: this.table.sort ?? null };
  }

  /** Applies the search box and the sort column: counts the rows of the view in the worker. */
  async #filter() {
    if (!this.data) return;
    const id = this.documentId;
    const view = this.#view();
    const token = (this.viewToken ?? 0) + 1;
    this.viewToken = token;
    const { shown } = await this.client.call('queryTleTable', id, { ...view, count: 0 });
    if (token !== this.viewToken || id !== this.documentId) return;
    this.table.setRemote({ total: shown, load: async (start, count) => (await this.client.call('queryTleTable', id, { ...view, start, count })).rows });
  }

  /**
   * Opens or closes the column chooser.
   * @param {boolean} [open] True to open; toggles when omitted.
   * @returns {void}
   */
  #toggleColumnsMenu(open = this.columnsMenu.hidden) {
    this.columnsMenu.hidden = !open;
    this.columnsButton.setAttribute('aria-expanded', String(open));
  }

  /**
   * Fills the column chooser with one checkbox per column, in two groups: page information
   * (pages, page group/page, level) and the TLE names. The choice is stored (prefs).
   */
  #fillColumnsMenu() {
    const heading = (key) => {
      const h = document.createElement('div');
      h.className = 'columns-menu-heading';
      h.textContent = t(key);
      return h;
    };
    const box = ([key, label]) => {
      const l = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !this.hidden_.has(key);
      cb.addEventListener('change', () => {
        if (cb.checked) this.hidden_.delete(key); else this.hidden_.add(key);
        savePrefs({ tleHiddenColumns: [...this.hidden_] });
        this.#show();
      });
      l.append(cb, ` ${label}`);
      return l;
    };
    const tles = this.data?.columns ?? [];
    this.columnsMenu.replaceChildren(
      heading('tleBrowser.columnsInfo'),
      ...FIXED.map((key) => box([key, t(`tleBrowser.col.${key}`)])),
      ...(tles.length ? [heading('tleBrowser.columnsTle'), ...tles.map((n) => box([`tle:${n}`, n]))] : []),
    );
  }

  /**
   * Turns the edit controls on or off (the file's edit mode, feature 002).
   * @param {boolean} active Edit mode is on.
   * @returns {void}
   */
  setEditing(active) {
    if (!active) this.table.finishEdit('cancel', { refocus: false });
    this.editing = active;
    this.table.cellCursor = active;
    this.editMenu.hidden = !active;
    if (this.data) this.#show();
  }

  /**
   * Loads the table again after an edit (values, marks and maybe new columns).
   * @returns {Promise<void>} Resolves when shown.
   */
  async reload() {
    if (this.loadedFor) await this.load();
  }

  /** @returns {{view: object}} The rows an action works on: all rows of the view (search and sort). */
  #which() {
    return { view: this.#view() };
  }

  /** @returns {string} The note in the dialogs on which rows an action changes. */
  #scopeNote() {
    return t('tleEdit.appliesTo', { count: this.table.remote?.total ?? 0 });
  }

  /**
   * Runs an edit in the worker and shows the result.
   * @param {string} method Worker method.
   * @param {...*} args Arguments after the file id.
   * @returns {Promise<void>} Resolves when the table is reloaded.
   */
  async #edit(method, ...args) {
    const result = await this.client.call(method, this.documentId, ...args);
    await this.reload();
    const count = result?.touched ?? (method === 'setTleValues' ? args[0].length : 0);
    const message = t('tleEdit.done', { count });
    this.dispatchEvent(new CustomEvent('editchange', { bubbles: true, detail: { message } }));
  }

  /**
   * Saves a cell edited in place: changes its TLE, or adds one to an empty cell. A field left
   * empty saves an empty value; deleting is done with the Delete key or the Edit menu.
   * @param {object} row Table row.
   * @param {string} name TLE name.
   * @param {string} text New value.
   * @returns {Promise<void>} Resolves when saved and the rows are reloaded.
   * @throws {Error} With a message for the cell when the value is refused.
   */
  async #commitCell(row, name, text) {
    const owner = row.ownerName ?? t(`owner.${row.ownerType}`);
    try {
      const tles = await this.client.call('getTleCell', this.documentId, row.row, name);
      if (tles.length === 1) await this.client.call('setTleValues', this.documentId, [{ id: tles[0].id, value: text }], `${owner}: ${name}`);
      else if (!tles.length && text !== '') await this.client.call('setTleColumn', this.documentId, { rows: [row.row] }, name, text);
      else return;
    } catch (e) {
      throw new Error(errorText(e));
    }
    await this.#afterEdit();
    this.dispatchEvent(new CustomEvent('editchange', { bubbles: true, detail: { message: t('tleEdit.done', { count: 1 }) } }));
  }

  /**
   * Shows a cell edit: the rows again, or the whole view when the columns or the number of rows
   * of the view changed (a column added or gone, a row that left the filter; code review F-16).
   * @returns {Promise<void>} Resolves when shown.
   */
  async #afterEdit() {
    const id = this.documentId;
    const info = await this.client.call('queryTleTable', id, { ...this.#view(), count: 0 });
    if (id !== this.documentId) return;
    const columns = this.data?.columns ?? [];
    const sameColumns = info.columns.length === columns.length && info.columns.every((c, k) => c === columns[k]);
    if (sameColumns && info.shown === (this.table.remote?.total ?? info.shown)) this.table.reloadRows();
    else await this.load();
  }

  /**
   * Deletes the TLEs of a cell (Delete key in edit mode).
   * @param {object} row Table row.
   * @param {string} name TLE name.
   * @returns {Promise<void>} Resolves when deleted.
   */
  async #deleteCell(row, name) {
    const documentId = this.documentId;
    let count = 0;
    try {
      const tles = await this.client.call('getTleCell', documentId, row.row, name);
      if (!tles.length) return;
      await this.client.call('setTleValues', documentId, tles.map((x) => ({ id: x.id, value: null })), `${row.ownerName ?? ''}: ${name} ✕`);
      count = tles.length;
    } catch (e) {
      // A refused delete is shown, not lost as an unhandled rejection (code review F-16).
      this.dispatchEvent(new CustomEvent('editchange', { bubbles: true, detail: { message: errorText(e) } }));
      return;
    }
    if (this.documentId === documentId) await this.#afterEdit();
    this.dispatchEvent(new CustomEvent('editchange', { bubbles: true, detail: { message: t('tleEdit.done', { count }) } }));
  }

  /**
   * Edits one cell: each TLE of the name on its own, or adds one.
   * @param {object} row Table row.
   * @param {string} name TLE name.
   * @returns {Promise<void>} Resolves when closed.
   */
  async #cellDialog(row, name) {
    const tles = await this.client.call('getTleCell', this.documentId, row.row, name);
    const owner = row.ownerName ?? t(`owner.${row.ownerType}`);
    const fields = tles.length
      ? tles.flatMap((tle, k) => [
        { key: `v${k}`, label: tles.length > 1 ? `${t('tleEdit.value')} ${k + 1}` : t('tleEdit.value'), type: 'text', value: showBreaks(tle.value) },
        { key: `d${k}`, label: t('tleEdit.deleteThis'), type: 'checkbox', value: false },
      ])
      : [{ key: 'v', label: t('tleEdit.value'), type: 'text', value: '' }];
    await formDialog({
      title: t('tleEdit.editCell', { name, owner }),
      intro: tles.length ? '' : t('tleEdit.noTle'),
      fields,
      submit: async (v, changed) => {
        if (!tles.length) {
          if (v.v !== '') await this.#edit('setTleColumn', { rows: [row.row] }, name, v.v);
          return;
        }
        // Only values the user changed (a field left alone keeps the TLE as it is).
        const sets = tles.map((tle, k) => ({ id: tle.id, value: v[`d${k}`] ? null : /[\r\n]/.test(tle.value) ? readBreaks(v[`v${k}`]) : v[`v${k}`] }))
          .filter((s, k) => s.value === null || (changed.has(`v${k}`) && s.value !== tles[k].value));
        if (sets.length) await this.#edit('setTleValues', sets, `${owner}: ${name}`);
      },
    });
  }

  /** Sets one value for a TLE name in many rows. */
  async #setValueDialog() {
    const columns = this.data?.columns ?? [];
    if (!columns.length) return;
    await formDialog({
      title: t('tleEdit.setValue'),
      intro: this.#scopeNote(),
      fields: [
        // All TLE names of the file to choose from (a text field with suggestions showed only
        // the names matching its text, i.e. just the first name).
        { key: 'name', label: t('tleEdit.name'), type: 'select', value: columns[0], options: columns.map((c) => ({ value: c, label: c })) },
        { key: 'value', label: t('tleEdit.value'), type: 'text', value: '' },
      ],
      submit: async ({ name, value }) => {
        if (!name.trim()) throw new Error(t('tleEdit.nameMissing'));
        // The chosen name exactly as the file has it (blanks included, finding 14).
        await this.#edit('setTleColumn', this.#which(), name, value);
      },
    });
  }

  /** Adds a TLE to many rows. */
  async #addDialog() {
    await formDialog({
      title: t('tleEdit.add'),
      // Only new names (no suggestions of existing ones): the library refuses names the file has.
      intro: `${t('tleEdit.addNewOnly')} ${this.#scopeNote()}`,
      fields: [
        { key: 'name', label: t('tleEdit.name'), type: 'text', value: '' },
        { key: 'value', label: t('tleEdit.value'), type: 'text', value: '' },
      ],
      submit: async ({ name, value }) => {
        if (!name.trim()) throw new Error(t('tleEdit.nameMissing'));
        await this.#edit('addTle', this.#which(), name.trim(), value);
      },
    });
  }

  /** Deletes the TLEs of a name in many rows. */
  async #deleteDialog() {
    const columns = this.data?.columns ?? [];
    if (!columns.length) return;
    await formDialog({
      title: t('tleEdit.delete'),
      intro: this.#scopeNote(),
      fields: [
        { key: 'name', label: t('tleEdit.name'), type: 'select', value: columns[0], options: columns.map((c) => ({ value: c, label: c })) },
      ],
      okLabel: t('tleEdit.deleteThis'),
      submit: async ({ name }) => this.#edit('deleteTleColumn', this.#which(), name),
    });
  }

  /** Finds and replaces plain text, with a preview. */
  async #replaceDialog() {
    const columns = this.data?.columns ?? [];
    const spec = (v) => ({
      search: v.search, replacement: v.replacement, ignoreCase: v.ignoreCase, columns: v.column ? [v.column] : null, which: this.#which(),
    });
    await formDialog({
      title: t('tleEdit.replace'),
      intro: this.#scopeNote(),
      fields: [
        { key: 'column', label: t('tleEdit.name'), type: 'select', value: '', options: [{ value: '', label: t('tleEdit.allColumns') }, ...columns.map((c) => ({ value: c, label: c }))] },
        { key: 'search', label: t('tleEdit.search'), type: 'text', value: '' },
        { key: 'replacement', label: t('tleEdit.replacement'), type: 'text', value: '' },
        { key: 'ignoreCase', label: t('tleEdit.ignoreCase'), type: 'checkbox', value: false },
      ],
      okLabel: t('edit.apply'),
      preview: async (v) => {
        const p = await this.client.call('previewTleReplace', this.documentId, spec(v));
        const box = document.createElement('div');
        const head = document.createElement('p');
        head.textContent = p.count ? t('tleEdit.previewCount', { count: p.count }) : t('tleEdit.previewNone');
        if (p.empty) head.textContent += ` ${t('tleEdit.previewEmpty', { count: p.empty })}`;
        box.append(head);
        if (p.samples.length) {
          const table = document.createElement('table');
          table.className = 'replace-preview';
          for (const s of p.samples) {
            const tr = table.insertRow();
            for (const text of [s.owner ?? '', s.name, s.before, s.after]) tr.insertCell().textContent = text;
          }
          box.append(table);
        }
        return box;
      },
      submit: async (v) => {
        if (!v.search) throw new Error(t('tleEdit.searchMissing'));
        await this.#edit('applyTleReplace', spec(v));
      },
    });
  }

  /**
   * Selects the row of a page: its page group (or the page itself) (thumbnail clicks).
   * @param {number} page Page number.
   * @returns {void}
   */
  async revealPage(page) {
    if (!this.data) return;
    const token = this.viewToken;
    // Rows are mainly page groups: the innermost group around the page, else the page's own row.
    const position = await this.client.call('findTleRowOfPage', this.documentId, this.#view(), page);
    if (position >= 0 && token === this.viewToken) this.table.mark(position);
  }

  /**
   * Exports the rows and columns shown.
   * @param {'json'|'csv'} format Format.
   * @returns {void}
   */
  async #export(format) {
    if (!this.data) return;
    const columns = this.table.columns.map((c) => ({ key: c.key, label: c.label }));
    const levelLabels = Object.fromEntries(['page', 'pageGroup', 'document'].map((type) => [type, t(`owner.${type}`)]));
    const text = await this.client.call('exportTleTable', this.documentId, this.#view(), format, columns, levelLabels);
    const type = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json';
    saveBlob(new Blob([text], { type }), tableFileName(this.documentName, '_TLE', format));
  }
}

customElements.define('tle-browser', TleBrowser);
