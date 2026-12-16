/**
 * NOP browser (FR-036): all No Operation records of the shown AFP file as a table with offset,
 * page, encoding (the code page chosen for NOPs, else the one detected per record: EBCDIC 273 by
 * default, Windows-1252 when that reads better) and text. A toolbar switch hides the $ISIS_TAG
 * records ISIS Papyrus writes to carry PDF/UA tagging (there can be very many; remembered as the
 * `hideIsisTags` preference); it is shown only when the file has at least one such record. A search box keeps the rows whose text matches; columns sort
 * by a click on their title; the rows shown can be exported as JSON or CSV; the code page for NOPs
 * can be chosen here (FR-037).
 *
 * Selecting a row marks its page in the thumbnails (event `pageselect`); a double click or Enter
 * opens the page (event `openpage`); `revealPage(page)` selects the first NOP of a page.
 *
 * Edit mode (feature 002-afp-editor, FR-020–FR-023, contracts/ui.md, maintainer decision
 * 2026-12-15), turned on with `setEditing(true)` while the file can be edited: a double click on a
 * row edits its text in a dialog, a small delete button at the start of each row deletes it, and
 * "Add NOP" in the toolbar adds one after the current row or at the start of the current page or
 * document, with a text and a code page. The text is edited as it is: control characters, such as
 * the X'00' separators of ISIS Papyrus $ISIS_TAG records, appear as "\0" or "\xNN" (a backslash as
 * "\\"), so a NOP keeps every byte the user does not touch. A NOP whose bytes its code page
 * cannot read is offered with an empty field. Each NOP is written in the code page it is shown in.
 * Changed, added and deleted NOPs are marked (the list comes from the worker with the pending
 * edits); `editchange` (detail: { message }) tells the viewer. `currentPage` (set by the viewer)
 * gives the page shown, for "at the start of the page".
 */

import '../components/data-table.js';
import '../components/menu-button.js';
import '../components/codepage-settings.js';
import { t, onLanguageChange, applyTranslations } from '../i18n/i18n.js';
import { icon, iconButton } from '../icons.js';
import { loadPrefs, savePrefs } from '../prefs.js';
import { saveBlob, tableFileName } from '../download.js';
import { tableCsv } from '../../lib/export/csv.js';
import { words, wordFilter } from '../../lib/search/text-filter.js';
import { formDialog, errorText } from '../components/edit-dialog.js';
import { escapeControls, unescapeControls, printableLabel, hasControls } from '../control-escapes.js';

const COLUMNS = [['offset', 110, 'num mono'], ['page', 70, 'num'], ['codePage', 130, 'mono'], ['text', 900, 'mono']];

export class NopBrowser extends HTMLElement {
  /**
   * Connects the browser.
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @returns {Promise<void>} Resolves when built.
   */
  async attach(client) {
    this.client = client;
    this.hideIsis = loadPrefs().hideIsisTags;
    this.classList.add('table-browser');
    const bar = document.createElement('div');
    bar.className = 'browser-toolbar';
    const box = document.createElement('label');
    box.className = 'search-box';
    this.input = document.createElement('input');
    this.input.type = 'search';
    this.input.dataset.i18nAttr = 'placeholder:nopBrowser.search,aria-label:nopBrowser.search';
    let timer = null;
    this.input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => this.#filter(), 200); });
    box.append(icon('search'), this.input);
    this.count = document.createElement('span');
    this.count.className = 'table-count';
    this.count.setAttribute('role', 'status');
    this.isisButton = iconButton('filter', 'nopBrowser.hideIsis', { className: 'toggle' });
    this.isisButton.dataset.i18nAttr = 'title:nopBrowser.hideIsisTitle';
    this.isisButton.addEventListener('click', () => {
      this.hideIsis = !this.hideIsis;
      savePrefs({ hideIsisTags: this.hideIsis });
      this.#filter();
    });
    this.codePage = document.createElement('codepage-settings');
    await this.codePage.attach(client, ['nop']);
    this.codePage.addEventListener('change', () => {
      this.load();
      this.dispatchEvent(new CustomEvent('nopcodepagechange', { bubbles: true }));
    });
    this.exportMenu = document.createElement('menu-button');
    this.exportMenu.setup('download', 'export.label', [
      { labelKey: 'export.json', icon: 'fileJson', run: () => this.#export('json') },
      { labelKey: 'export.csv', icon: 'fileCsv', run: () => this.#export('csv') },
    ]);
    const spacer = document.createElement('span');
    spacer.className = 'spacer';
    this.editing = false;
    this.currentPage = () => null;
    this.addButton = iconButton('plus', 'nopEdit.add');
    this.addButton.addEventListener('click', () => this.#addDialog());
    this.addButton.hidden = true;
    bar.append(box, this.addButton, this.count, spacer, this.isisButton, this.codePage, this.exportMenu);
    this.table = document.createElement('data-table');
    this.empty = document.createElement('div');
    this.empty.className = 'empty-state';
    this.append(bar, this.table, this.empty);
    this.table.cell = (row, key) => (key === 'page' ? row.pageNumber : key === 'remove' ? '' : row[key]);
    this.table.decorate = (span, row, key) => this.#decorate(span, row, key);
    this.table.describe = (row, key) => this.#describe(row, key);
    // Edit mode: a double click edits the text of a row (no cell cursor: Enter, F2 and Delete keep
    // their meaning of the browser).
    this.table.canEdit = (row, key) => this.editing && key === 'text' && row.state !== 'deleted' ? 'dialog' : false;
    this.table.openDialog = (row) => this.#textDialog(row);
    // Keyboard (T046): on the selected row, F2 edits its text and Delete deletes it; Enter still
    // opens its page. The row's trash button is for the mouse and not a tab stop.
    this.keysHint = document.createElement('span');
    this.keysHint.className = 'visually-hidden';
    this.keysHint.id = 'nop-edit-keys';
    this.keysHint.dataset.i18n = 'nopEdit.keys';
    this.append(this.keysHint);
    this.table.addEventListener('keydown', (e) => {
      if (!this.editing || e.target !== this.table.list || e.altKey || e.ctrlKey || e.metaKey) return;
      const row = this.table.shownRows?.[this.table.list.selectedIndex];
      if (!row || row.state === 'deleted') return;
      if (e.key === 'F2') this.#textDialog(row);
      else if (e.key === 'Delete') this.#delete(row);
      else return;
      e.preventDefault();
      e.stopPropagation();
    }, true);
    this.table.addEventListener('select', (e) => e.detail.row.pageNumber && this.dispatchEvent(new CustomEvent('pageselect', { detail: { page: e.detail.row.pageNumber } })));
    this.table.addEventListener('activate', (e) => e.detail.row.pageNumber && this.dispatchEvent(new CustomEvent('openpage', { detail: { page: e.detail.row.pageNumber } })));
    applyTranslations(this);
    onLanguageChange(() => this.#show());
  }

  /**
   * Shows the NOPs of a document (loaded when the browser is shown).
   * @param {string|null} documentId Document id.
   * @param {string} [name] File name (for export file names).
   * @returns {void}
   */
  setDocument(documentId, name = '') {
    this.documentId = documentId;
    this.documentName = name;
    this.rows = null;
    this.loadedFor = null;
  }

  /**
   * Loads the table if the document changed since it was last loaded.
   * @returns {Promise<void>} Resolves when shown.
   */
  async ensureLoaded() {
    if (this.documentId && this.loadedFor !== this.documentId) await this.load();
  }

  /**
   * Loads (or reloads, after a code page change) the NOPs.
   * @returns {Promise<void>} Resolves when shown.
   */
  async load() {
    const id = this.documentId;
    if (!id) return;
    this.loadedFor = id;
    const nops = await this.client.call('getNops', id);
    if (id !== this.documentId) return;
    this.rows = nops.map((n) => ({
      id: n.id ?? n.index, index: n.index, offset: n.offset, pageNumber: n.pageNumber, codePage: n.codePage, text: n.text,
      isisTag: n.isisTag, state: n.state ?? null, before: n.before ?? null, words: words(n.text),
    }));
    this.#show();
  }

  /**
   * Loads the list again after an edit, keeping the current row.
   * @returns {Promise<void>} Resolves when shown.
   */
  async reload() {
    if (!this.loadedFor) return;
    const current = this.table.shownRows[this.table.list?.selectedIndex ?? -1]?.id;
    await this.load();
    const row = this.table.shownRows.find((r) => r.id === current);
    if (row) this.table.mark(row);
  }

  /**
   * Turns the edit controls on or off (edit mode, feature 002).
   * @param {boolean} active Edit mode is on for the shown file.
   * @returns {void}
   */
  setEditing(active) {
    if (active === this.editing) return;
    this.editing = active;
    this.addButton.hidden = !active;
    this.#describeKeys();
    // The worker gives the list with the pending edits only in edit mode.
    if (this.loadedFor) this.reload(); else if (this.rows) this.#show();
  }

  /** Tells screen readers the edit keys of the list while editing (T046). */
  #describeKeys() {
    const list = this.table.list;
    if (!list) return;
    if (this.editing) list.setAttribute('aria-describedby', this.keysHint.id);
    else if (list.getAttribute('aria-describedby') === this.keysHint.id) list.removeAttribute('aria-describedby');
  }

  /**
   * Edit marks and the delete button of a row.
   * @param {HTMLElement} span Cell.
   * @param {object} row Row.
   * @param {string} key Column key.
   * @returns {void}
   */
  #decorate(span, row, key) {
    if (key === 'remove') {
      if (row.state === 'deleted') return;
      const button = iconButton('trash', 'nopEdit.deleteRow', { iconOnly: true, className: 'row-delete' });
      applyTranslations(button);
      button.tabIndex = -1;
      button.title = `${button.getAttribute('aria-label') ?? ''} (${t('nopEdit.deleteKey')})`;
      // Neither selects the row nor starts a double click on it.
      button.addEventListener('mousedown', (e) => e.stopPropagation());
      button.addEventListener('click', (e) => {
        e.stopPropagation();
        this.#delete(row);
      });
      span.replaceChildren(button);
      return;
    }
    if (!row.state || (key !== 'text' && key !== 'offset')) return;
    span.classList.add(`edit-${row.state}`);
    if (key === 'text') span.title = row.state === 'added' ? t('nopEdit.added') : row.state === 'moved' ? t('nopEdit.moved') : t('nopEdit.was', { value: row.before ?? '' });
  }

  /**
   * The edit mark of a cell in words, for screen readers (the marks are colours).
   * @param {object} row Row.
   * @param {string} key Column key.
   * @returns {string} E.g. "changed, before: …", or ''.
   */
  #describe(row, key) {
    if (key !== 'text' || !row.state) return '';
    if (row.state === 'added') return t('nopEdit.added');
    if (row.state === 'moved') return t('nopEdit.moved');
    return `${t(`nopEdit.state.${row.state}`)}, ${t('nopEdit.was', { value: row.before ?? '' })}`;
  }

  /** @returns {object|null} The current row (the one marked in the table), if not deleted. */
  #current() {
    const row = this.table.shownRows[this.table.list.selectedIndex];
    return row && row.state !== 'deleted' ? row : null;
  }

  /**
   * Runs an edit in the worker, then shows the list again and tells the viewer.
   * @param {string} method Worker method.
   * @param {...*} args Arguments after the file id.
   * @returns {Promise<object>} The worker's answer.
   */
  async #edit(method, ...args) {
    const result = await this.client.call(method, this.documentId, ...args);
    await this.reload();
    this.dispatchEvent(new CustomEvent('editchange', { bubbles: true, detail: { message: t('nopEdit.done', { count: result?.touched ?? 0 }) } }));
    return result;
  }

  /**
   * Tells the viewer a message (refused edits outside a dialog).
   * @param {string} message Message.
   * @returns {void}
   */
  #tell(message) {
    this.dispatchEvent(new CustomEvent('editchange', { bubbles: true, detail: { message } }));
  }

  /**
   * Edits the text of a NOP (FR-020), keeping the bytes the user does not touch.
   * @param {object} row NOP.
   * @returns {Promise<void>} Resolves when the dialog is closed.
   */
  async #textDialog(row) {
    if (!this.editing) return;
    let current;
    try {
      current = await this.client.call('getNopText', this.documentId, row.id);
    } catch (e) {
      this.#tell(errorText(e));
      return;
    }
    const controls = hasControls(current.text);
    const intro = [
      t('nopEdit.oneIntro', { codePage: current.codePage }),
      !current.exact ? t('nopEdit.placeholderNote') : controls ? t('nopEdit.escapeNote') : '',
    ].filter(Boolean).join(' ');
    await formDialog({
      title: t('nopEdit.setTextTitle'),
      intro,
      fields: [{ key: 'text', label: t('nopEdit.text'), type: 'text', value: current.exact ? escapeControls(current.text) : '' }],
      submit: async (v) => {
        const text = unescapeControls(v.text);
        if (current.exact && text === current.text) return;
        await this.#edit('setNopText', [row.id], text, `NOP ${this.#where(row)}: ${printableLabel(text)}`);
      },
    });
  }

  /**
   * Deletes a NOP (FR-021).
   * @param {object} row NOP.
   * @returns {Promise<void>} Resolves when done.
   */
  async #delete(row) {
    if (!this.editing) return;
    try {
      await this.#edit('deleteNops', [row.id], `NOP ${this.#where(row)} ✕`);
    } catch (e) {
      this.#tell(errorText(e));
    }
  }

  /**
   * Adds a NOP (FR-022): after the current row, or at the start of the current page or document.
   * @returns {Promise<void>} Resolves when the dialog is closed.
   */
  async #addDialog() {
    if (!this.editing) return;
    const after = this.#current();
    const page = after?.pageNumber ?? this.currentPage() ?? null;
    const places = [
      ...(after ? [{ value: 'after', label: t('nopEdit.placeAfter', { where: this.#where(after) }) }] : []),
      ...(page ? [{ value: 'page', label: t('nopEdit.placePage', { page }) }] : []),
      { value: 'document', label: t('nopEdit.placeDocument') },
    ];
    const codePages = await this.client.call('listCodePages');
    const overrides = await this.client.call('getCodePageOverrides');
    const chosen = overrides.nop ?? after?.codePage ?? 'ebcdic-273';
    await formDialog({
      title: t('nopEdit.addTitle'),
      fields: [
        { key: 'place', label: t('nopEdit.place'), type: 'radio', value: places[0].value, options: places },
        { key: 'text', label: t('nopEdit.text'), type: 'text', value: '' },
        { key: 'codePage', label: t('nopEdit.codePage'), type: 'select', value: chosen, options: codePages.map((c) => ({ value: c.id, label: c.label })) },
      ],
      submit: async (v) => {
        const place = v.place === 'after' ? { after: after.id } : v.place === 'page' ? { pageStart: page } : { documentStart: page };
        const text = unescapeControls(v.text);
        await this.#edit('addNop', place, text, v.codePage, `+ NOP: ${printableLabel(text)}`);
      },
    });
  }

  /**
   * Where a NOP is, for the change list and the dialogs.
   * @param {object} row Row.
   * @returns {string} Offset (decimal, as in the table), or the page.
   */
  #where(row) {
    if (row.offset !== null && row.offset !== undefined) return t('nopEdit.atOffset', { offset: row.offset });
    return row.pageNumber ? t('nopEdit.onPage', { page: row.pageNumber }) : t('nopEdit.new');
  }

  /** Builds the columns and rows. */
  #show() {
    this.#describeKeys();
    this.isisButton.setAttribute('aria-pressed', String(this.hideIsis));
    const has = Boolean(this.rows?.length);
    this.empty.hidden = has;
    this.table.hidden = !has;
    this.empty.textContent = this.rows ? t('nop.none') : '';
    // Only offered when the file has at least one $ISIS_TAG record.
    this.isisButton.hidden = !this.rows?.some((r) => r.isisTag);
    if (!this.rows) return;
    const columns = COLUMNS.map(([key, width, className]) => ({ key, width, className, label: t(`nopBrowser.col.${key}`) }));
    if (this.editing) columns.unshift({ key: 'remove', width: 36, className: 'remove-col', label: '' });
    this.table.setColumns(columns);
    this.#filter();
  }

  /** Applies the ISIS switch and the search box. */
  #filter() {
    this.isisButton.setAttribute('aria-pressed', String(this.hideIsis));
    if (!this.rows) return;
    const test = wordFilter(this.input.value);
    const rows = this.rows.filter((r) => !(this.hideIsis && r.isisTag) && (!test || test(r.words)));
    this.table.setRows(rows);
    this.#count();
  }

  /** Shows the number of NOPs. */
  #count() {
    if (!this.rows) return;
    const isis = this.rows.filter((r) => r.isisTag).length;
    const shown = this.table.shownRows.length;
    this.count.textContent = t(isis ? 'nopBrowser.countIsis' : 'nopBrowser.count', { shown, total: this.rows.length, isis });
  }

  /**
   * Selects the first NOP on a page (thumbnail clicks).
   * @param {number} page Page number.
   * @returns {void}
   */
  revealPage(page) {
    const row = this.table.shownRows.find((r) => r.pageNumber === page);
    if (row) this.table.mark(row);
  }

  /**
   * Exports the rows shown.
   * @param {'json'|'csv'} format Format.
   * @returns {void}
   */
  #export(format) {
    if (!this.rows) return;
    const rows = this.table.shownRows;
    if (format === 'csv') {
      const csv = tableCsv(COLUMNS.map(([key]) => t(`nopBrowser.col.${key}`)), rows.map((r) => [r.offset, r.pageNumber, r.codePage, r.text]));
      saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), tableFileName(this.documentName, '_NOP', 'csv'));
      return;
    }
    const json = rows.map((r) => ({ offset: r.offset, page: r.pageNumber, encoding: r.codePage, isisTag: r.isisTag, text: r.text }));
    saveBlob(new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' }), tableFileName(this.documentName, '_NOP', 'json'));
  }
}

customElements.define('nop-browser', NopBrowser);
