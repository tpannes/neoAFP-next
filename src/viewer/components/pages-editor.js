/**
 * Editor of documents and pages (feature 002, 3.0): a modal dialog, opened from the edit bar,
 * that removes documents and pages from the copy and brings removed ones back.
 *
 * Three columns: the documents of the file (number, name, its pages, state), all pages (number,
 * name, document, state) and a preview of the page in focus. Each list has a check box per row:
 * a click on it, or Space, ticks the row; Shift+click ticks the run from the last ticked row;
 * Ctrl/Cmd+click on a row ticks it too. A range field ("1-3, 7, 10-") ticks numbers at once;
 * "Seiten des Dokuments" ticks the pages of the document in focus. The toolbar jumps to a
 * document or a page. "Entfernen" and "Wiederherstellen" act on the ticked rows, each as one
 * change (one undo).
 *
 * Documents kept in a resource group (for Include Page) cannot be removed; pages of a removed
 * document come back with their document.
 */

import './virtual-list.js';
import { t } from '../i18n/i18n.js';
import { openEditorDialog, make, jumpForm } from './editor-dialog.js';
import { errorText } from './edit-dialog.js';
import { parseRanges, rangeText } from '../ranges.js';

/** Pages whose names are read at once. */
const NAME_CHUNK = 200;

/**
 * Opens the editor.
 * @param {{client: object, fileId: string, renderer: object, page: number|null,
 *   onChange: () => Promise<void>}} ctx Worker client, file, page renderer, the page shown in the
 *   viewer, and what to do after an edit (the viewer updates its views).
 * @returns {Promise<void>} Resolves when the dialog is closed.
 */
export async function openPagesEditor(ctx) {
  const ui = openEditorDialog({ title: t('pagesEditor.title'), className: 'pages-editor' });
  const editor = new PagesEditor(ctx, ui);
  await editor.load();
  editor.focusPage(ctx.page ?? 1);
  await ui.closed;
}

class PagesEditor {
  /**
   * @param {object} ctx Context (openPagesEditor).
   * @param {object} ui Dialog parts (openEditorDialog).
   */
  constructor(ctx, ui) {
    Object.assign(this, { ctx, ui });
    this.outline = null;
    this.names = new Map();
    this.loading = new Set();
    this.docTicks = new Set();
    this.pageTicks = new Set();
    this.anchors = { doc: null, page: null };
    this.#build();
  }

  /** Builds the toolbar, the three columns and their actions. */
  #build() {
    const { toolbar, body } = this.ui;
    this.docJump = jumpForm(t('pagesEditor.document'), t('pagesEditor.go'), (n) => this.focusDocument(n));
    this.pageJump = jumpForm(t('pagesEditor.page'), t('pagesEditor.go'), (n) => this.focusPage(n));
    this.summary = make('span', 'editor-summary');
    toolbar.append(this.docJump, this.pageJump, make('span', 'spacer'), this.summary);

    // Documents.
    const docs = make('section', 'editor-column');
    this.docHead = make('h3');
    this.docList = this.#list('doc', (d, row) => this.#docRow(d, row));
    this.docList.addEventListener('select', (e) => this.#onDocFocus(e.detail.item));
    const docRange = this.#rangeForm('doc');
    this.docRemove = make('button', 'danger');
    this.docRestore = make('button');
    this.docRemove.addEventListener('click', () => this.#removeDocuments());
    this.docRestore.addEventListener('click', () => this.#restore('doc'));
    const docActions = make('div', 'editor-actions');
    docActions.append(this.docRemove, this.docRestore);
    docs.append(this.docHead, docRange, this.docList, docActions);

    // Pages.
    const pages = make('section', 'editor-column');
    this.pageHead = make('h3');
    this.pageList = this.#list('page', (p, row) => this.#pageRow(p, row));
    this.pageList.addEventListener('select', (e) => this.#showPreview(e.detail.item));
    const pageRange = this.#rangeForm('page');
    const ofDoc = make('button', '', t('pagesEditor.pagesOfDocument'));
    ofDoc.type = 'button';
    ofDoc.addEventListener('click', () => this.#tickPagesOfDocument());
    pageRange.append(ofDoc);
    this.pageRemove = make('button', 'danger');
    this.pageRestore = make('button');
    this.pageRemove.addEventListener('click', () => this.#removePages());
    this.pageRestore.addEventListener('click', () => this.#restore('page'));
    const pageActions = make('div', 'editor-actions');
    pageActions.append(this.pageRemove, this.pageRestore);
    pages.append(this.pageHead, pageRange, this.pageList, pageActions);

    // Preview.
    const preview = make('section', 'editor-column editor-preview');
    this.previewHead = make('h3');
    this.stage = make('div', 'editor-stage');
    this.previewNote = make('p', 'detail-note');
    preview.append(this.previewHead, this.stage, this.previewNote);
    body.append(docs, pages, preview);
  }

  /**
   * A list with ticks: rows have a check box; Space ticks the row in focus.
   * @param {'doc'|'page'} kind Which list.
   * @param {(item: object, row: HTMLElement) => void} render Draws a row.
   * @returns {HTMLElement} The virtual list.
   */
  #list(kind, render) {
    const list = document.createElement('virtual-list');
    list.className = 'editor-list';
    list.setAttribute('aria-multiselectable', 'true');
    list.setAttribute('aria-label', t(kind === 'doc' ? 'pagesEditor.documents' : 'pagesEditor.pages'));
    list.renderRow = (item, row) => render(item, row);
    list.addEventListener('click', (e) => {
      const rowEl = e.target.closest('.vl-row');
      if (!rowEl) return;
      const index = Number(rowEl.dataset.index);
      const onBox = e.target.matches('input[type=checkbox]');
      if (onBox || e.shiftKey || e.ctrlKey || e.metaKey) this.#tick(kind, index, e.shiftKey);
    });
    list.addEventListener('keydown', (e) => {
      if (e.key !== ' ' || list.selectedIndex < 0) return;
      e.preventDefault();
      this.#tick(kind, list.selectedIndex, e.shiftKey);
    });
    return list;
  }

  /**
   * A field that ticks a range of numbers, with "all" and "none".
   * @param {'doc'|'page'} kind Which list.
   * @returns {HTMLFormElement} Form.
   */
  #rangeForm(kind) {
    const form = make('form', 'editor-range');
    const input = make('input');
    input.type = 'text';
    input.placeholder = t('pagesEditor.rangeHint');
    input.setAttribute('aria-label', t(kind === 'doc' ? 'pagesEditor.documentRange' : 'pagesEditor.pageRange'));
    const tick = make('button', '', t('pagesEditor.tick'));
    tick.type = 'submit';
    const none = make('button', '', t('pagesEditor.none'));
    none.type = 'button';
    none.addEventListener('click', () => {
      this.#ticks(kind).clear();
      this.#refreshLists();
    });
    form.append(input, tick, none);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const max = kind === 'doc' ? this.outline.documents.length : this.outline.pageCount;
      const numbers = parseRanges(input.value, max);
      if (!numbers) {
        this.ui.status(t('pagesEditor.badRange', { max }), true);
        return;
      }
      const ticks = this.#ticks(kind);
      ticks.clear();
      for (const n of numbers) if (this.#tickable(kind, n)) ticks.add(n);
      this.ui.status(t('pagesEditor.ticked', { count: ticks.size }));
      this.#refreshLists();
      if (numbers.length) (kind === 'doc' ? this.focusDocument(numbers[0]) : this.focusPage(numbers[0]));
    });
    return form;
  }

  /**
   * The ticked numbers of a list.
   * @param {'doc'|'page'} kind Which list.
   * @returns {Set<number>} Numbers (1-based).
   */
  #ticks(kind) {
    return kind === 'doc' ? this.docTicks : this.pageTicks;
  }

  /**
   * Whether a row can be ticked: documents kept in resources cannot.
   * @param {'doc'|'page'} kind Which list.
   * @param {number} n Number (1-based).
   * @returns {boolean} True if it can.
   */
  #tickable(kind, n) {
    return kind === 'page' || !this.outline.documents[n - 1]?.inResources;
  }

  /**
   * Ticks or unticks a row; with Shift the run from the last ticked row.
   * @param {'doc'|'page'} kind Which list.
   * @param {number} index Row index.
   * @param {boolean} run Shift held.
   * @returns {void}
   */
  #tick(kind, index, run) {
    const ticks = this.#ticks(kind);
    const n = index + 1;
    const anchor = this.anchors[kind];
    if (run && anchor !== null) {
      const on = !ticks.has(n) || ticks.has(anchor);
      for (let k = Math.min(anchor, n); k <= Math.max(anchor, n); k++) if (this.#tickable(kind, k)) (on ? ticks.add(k) : ticks.delete(k));
    } else if (this.#tickable(kind, n)) {
      if (ticks.has(n)) ticks.delete(n); else ticks.add(n);
    }
    this.anchors[kind] = n;
    this.#refreshLists();
  }

  /** Reads the documents and pages again and shows them. */
  async load() {
    try {
      this.outline = await this.ctx.client.call('getDocumentOutline', this.ctx.fileId);
    } catch (e) {
      this.ui.status(errorText(e), true);
      return;
    }
    const o = this.outline;
    this.removedPages = new Set(o.removedPages);
    this.restorablePages = new Set(o.restorablePages);
    // The document of each page (for the page list), from the documents' page ranges.
    this.docOfPage = new Int32Array(o.pageCount);
    for (const d of o.documents) for (let p = 0; p < d.pageCount; p++) this.docOfPage[d.firstPage - 1 + p] = d.number;
    this.docJump.input.max = String(o.documents.length);
    this.pageJump.input.max = String(o.pageCount);
    // Ticks of rows that changed state stay only where they still mean something.
    for (const n of [...this.docTicks]) if (!this.#tickable('doc', n)) this.docTicks.delete(n);
    const docFocus = this.docList.selectedIndex;
    const pageFocus = this.pageList.selectedIndex;
    this.docList.items = o.documents;
    this.pageList.items = Array.from({ length: o.pageCount }, (_, i) => i + 1);
    if (docFocus >= 0) this.docList.mark(docFocus);
    if (pageFocus >= 0) this.pageList.mark(pageFocus);
    this.#refreshLists();
    if (this.previewPage) this.#showPreview(this.previewPage);
  }

  /** Draws the lists, headings, counts and buttons again. */
  #refreshLists() {
    const o = this.outline;
    if (!o) return;
    const removedDocs = o.documents.filter((d) => d.removed).length;
    this.summary.textContent = t('pagesEditor.summary', {
      documents: o.documents.length, pages: o.pageCount, removedDocuments: removedDocs, removedPages: this.removedPages.size,
    });
    this.docHead.textContent = t('pagesEditor.documentsHead', { count: o.documents.length, ticked: this.docTicks.size });
    this.pageHead.textContent = t('pagesEditor.pagesHead', { count: o.pageCount, ticked: this.pageTicks.size });
    const docs = [...this.docTicks].map((n) => o.documents[n - 1]);
    const docRemovable = docs.filter((d) => !d.removed && !d.inResources).length;
    const docRestorable = docs.filter((d) => d.restorable).length;
    this.#label(this.docRemove, 'pagesEditor.removeDocuments', docRemovable);
    this.#label(this.docRestore, 'pagesEditor.restore', docRestorable);
    const pages = [...this.pageTicks];
    this.#label(this.pageRemove, 'pagesEditor.removePages', pages.filter((p) => !this.removedPages.has(p)).length);
    this.#label(this.pageRestore, 'pagesEditor.restore', pages.filter((p) => this.restorablePages.has(p)).length);
    this.docList.refresh();
    this.pageList.refresh();
  }

  /**
   * Sets a button's text with a count and disables it at 0.
   * @param {HTMLButtonElement} button Button.
   * @param {string} key Message key (placeholder {count}).
   * @param {number} count Count.
   * @returns {void}
   */
  #label(button, key, count) {
    button.type = 'button';
    button.textContent = t(key, { count });
    button.disabled = count === 0;
  }

  /**
   * Draws a document row.
   * @param {object} d Document (getDocumentOutline).
   * @param {HTMLElement} row Row element.
   * @returns {void}
   */
  #docRow(d, row) {
    const box = this.#box(this.docTicks.has(d.number), d.inResources, t('pagesEditor.tickDocument', { name: d.name || d.number }));
    const pages = d.pageCount
      ? (d.pageCount === 1 ? t('pagesEditor.onePage', { page: d.firstPage }) : t('pagesEditor.pageSpan', { first: d.firstPage, last: d.firstPage + d.pageCount - 1, count: d.pageCount }))
      : t('pagesEditor.noPages');
    const state = d.removed ? t('pagesEditor.removed') : d.inResources ? t('pagesEditor.inResources') : '';
    this.#rowState(row, d.removed, this.docTicks.has(d.number));
    row.setAttribute('aria-selected', String(this.docTicks.has(d.number)));
    row.replaceChildren(box, make('span', 'num', String(d.number)), make('span', 'mono editor-name', d.name || '—'), make('span', 'editor-meta', pages), make('span', 'editor-state', state));
  }

  /**
   * Draws a page row (names are read in chunks as rows come into view).
   * @param {number} p Page number.
   * @param {HTMLElement} row Row element.
   * @returns {void}
   */
  #pageRow(p, row) {
    const name = this.names.get(p);
    if (name === undefined) this.#loadNames(p);
    const doc = this.outline.documents[this.docOfPage[p - 1] - 1];
    const removed = this.removedPages.has(p);
    const state = removed ? (this.restorablePages.has(p) ? t('pagesEditor.removed') : t('pagesEditor.removedWithDocument')) : '';
    this.#rowState(row, removed, this.pageTicks.has(p));
    row.setAttribute('aria-selected', String(this.pageTicks.has(p)));
    row.replaceChildren(this.#box(this.pageTicks.has(p), false, t('pagesEditor.tickPage', { page: p })),
      make('span', 'num', String(p)), make('span', 'mono editor-name', name ?? ''), make('span', 'mono editor-meta', doc?.name ?? ''), make('span', 'editor-state', state));
  }

  /**
   * Marks a row as removed and ticked (the list marks the row in focus itself).
   * @param {HTMLElement} row Row element.
   * @param {boolean} removed Removed by pending changes.
   * @param {boolean} ticked Ticked.
   * @returns {void}
   */
  #rowState(row, removed, ticked) {
    row.classList.add('editor-row');
    row.classList.toggle('removed', removed);
    row.classList.toggle('ticked', ticked);
  }

  /**
   * A check box for a row (not a tab stop: the list has the focus; Space ticks).
   * @param {boolean} checked Ticked.
   * @param {boolean} disabled Cannot be ticked.
   * @param {string} label Accessible name.
   * @returns {HTMLInputElement} Check box.
   */
  #box(checked, disabled, label) {
    const box = make('input');
    box.type = 'checkbox';
    box.tabIndex = -1;
    box.checked = checked;
    box.disabled = disabled;
    box.setAttribute('aria-label', label);
    return box;
  }

  /**
   * Reads the names of the pages around one.
   * @param {number} p Page number.
   * @returns {Promise<void>} Resolves when read.
   */
  async #loadNames(p) {
    const first = Math.floor((p - 1) / NAME_CHUNK) * NAME_CHUNK + 1;
    if (this.loading.has(first)) return;
    this.loading.add(first);
    const names = await this.ctx.client.call('getPageNames', this.ctx.fileId, first, NAME_CHUNK).catch(() => []);
    names.forEach((n, i) => this.names.set(first + i, n));
    this.pageList.refresh();
  }

  /**
   * Puts the focus on a document: the page list goes to its first page.
   * @param {number} n Document number.
   * @returns {void}
   */
  focusDocument(n) {
    const max = this.outline?.documents.length ?? 0;
    if (n < 1 || n > max) {
      this.ui.status(t('pagesEditor.noSuchDocument', { max }), true);
      return;
    }
    this.docList.select(n - 1);
    this.docList.showIndex?.(n - 1);
  }

  /**
   * Puts the focus on a page and shows it.
   * @param {number} p Page number.
   * @returns {void}
   */
  focusPage(p) {
    const max = this.outline?.pageCount ?? 0;
    if (p < 1 || p > max) {
      if (max) this.ui.status(t('pagesEditor.noSuchPage', { max }), true);
      return;
    }
    this.pageList.select(p - 1);
    this.pageList.showIndex?.(p - 1);
    const doc = this.docOfPage[p - 1];
    if (doc) this.docList.mark(doc - 1);
  }

  /**
   * A document got the focus: its first page too.
   * @param {object} d Document.
   * @returns {void}
   */
  #onDocFocus(d) {
    if (!d.firstPage) return;
    this.pageList.select(d.firstPage - 1);
    this.pageList.showIndex?.(d.firstPage - 1);
  }

  /** Ticks the pages of the document in focus. */
  #tickPagesOfDocument() {
    const d = this.outline.documents[this.docList.selectedIndex];
    if (!d?.pageCount) return;
    for (let p = d.firstPage; p < d.firstPage + d.pageCount; p++) this.pageTicks.add(p);
    this.ui.status(t('pagesEditor.ticked', { count: this.pageTicks.size }));
    this.#refreshLists();
  }

  /**
   * Draws a page in the preview column.
   * @param {number} p Page number.
   * @returns {Promise<void>} Resolves when drawn.
   */
  async #showPreview(p) {
    this.previewPage = p;
    const token = (this.previewToken = (this.previewToken ?? 0) + 1);
    const doc = this.outline.documents[this.docOfPage[p - 1] - 1];
    this.previewHead.textContent = t('pagesEditor.previewHead', { page: p, name: this.names.get(p) ?? '', document: doc?.name ?? '' });
    const removed = this.removedPages.has(p);
    this.previewNote.textContent = removed ? t('pagesEditor.previewRemoved') : '';
    try {
      const model = await this.ctx.client.request({ method: 'getRenderModel', args: [this.ctx.fileId, p], priority: 'high' });
      if (token !== this.previewToken) return;
      const w = Math.max(120, this.stage.clientWidth - 8);
      const h = Math.max(160, this.stage.clientHeight - 8);
      const scale = Math.min(w / model.widthUnits, h / model.heightUnits);
      const canvas = document.createElement('canvas');
      await this.ctx.renderer.draw(canvas, model, { scale, pixelRatio: window.devicePixelRatio || 1 });
      if (token !== this.previewToken) return;
      canvas.classList.toggle('removed', removed);
      this.stage.replaceChildren(canvas);
    } catch {
      if (token === this.previewToken) this.stage.replaceChildren();
    }
  }

  /** Removes the ticked documents. */
  async #removeDocuments() {
    const docs = [...this.docTicks].map((n) => this.outline.documents[n - 1]).filter((d) => !d.removed && !d.inResources);
    if (!docs.length) return;
    const names = docs.map((d) => d.name || d.number).join(', ');
    await this.#run('removeDocuments', [docs.map((d) => d.number), t('pagesEditor.removeDocumentsLabel', { names })],
      (r) => t('pagesEditor.documentsRemoved', { count: r.touched }), 'doc');
  }

  /** Removes the ticked pages. */
  async #removePages() {
    const pages = [...this.pageTicks].filter((p) => !this.removedPages.has(p)).sort((a, b) => a - b);
    if (!pages.length) return;
    await this.#run('removePages', [pages, t('removeEdit.pagesLabel', { pages: rangeText(pages) })], (r) => {
      const done = t('removeEdit.pagesDone', { count: r.touched });
      return r.sheetLayoutChanges ? `${done} ${t('removeEdit.sheetsChange')}` : done;
    }, 'page');
  }

  /**
   * Brings back the ticked documents or pages.
   * @param {'doc'|'page'} kind Which list.
   * @returns {Promise<void>} Resolves when done.
   */
  async #restore(kind) {
    const targets = kind === 'doc'
      ? [...this.docTicks].filter((n) => this.outline.documents[n - 1].restorable).map((document) => ({ document }))
      : [...this.pageTicks].filter((p) => this.restorablePages.has(p)).map((page) => ({ page }));
    if (!targets.length) return;
    const what = kind === 'doc'
      ? targets.map((x) => this.outline.documents[x.document - 1].name || x.document).join(', ')
      : t('pagesEditor.pagesWhat', { pages: rangeText(targets.map((x) => x.page).sort((a, b) => a - b)) });
    await this.#run('restoreRemoved', [targets, t('structure.restoreLabel', { what })], (r) => t('pagesEditor.restored', { count: r.touched }), kind);
  }

  /**
   * Runs an edit, updates the viewer and this dialog, and tells what happened.
   * @param {string} method Worker method.
   * @param {Array} args Arguments after the file id.
   * @param {(result: object) => string} message Message from the worker's answer.
   * @param {'doc'|'page'} kind The list whose ticks the edit used (cleared after it).
   * @returns {Promise<void>} Resolves when done.
   */
  async #run(method, args, message, kind) {
    try {
      const result = await this.ctx.client.call(method, this.ctx.fileId, ...args);
      this.#ticks(kind).clear();
      await this.ctx.onChange();
      await this.load();
      this.ui.status(message(result));
    } catch (e) {
      this.ui.status(errorText(e), true);
    }
  }
}
