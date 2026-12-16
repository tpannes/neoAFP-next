/**
 * AFP-Viewer screen (FR-095): the main screen, shown from the start (empty until an AFP file is
 * open, with the welcome panel in the middle).
 * - Top bar items (shown by the application frame): the views Pages, TLE, NOP and Structure;
 *   then a dropdown of the open AFP files with their number of documents and pages (only when
 *   more than one is open, so last: the other controls keep their places when it appears).
 * - The thumbnails and the Details panel each have a button in their header that hides them
 *   (remembered as the preferences `showThumbnails` and `showDetails`). A hidden panel leaves a
 *   narrow rail at its screen edge with a grip in the middle; a click opens the panel again. The
 *   rail has its own column, so it covers no content, and it is drawn in the panel colors with
 *   an accent grip, so it is seen; after the user hides a panel the grip pulses briefly to show
 *   where it went.
 * - Left: the thumbnails of all pages (FR-016). A click shows the page in the page viewer, selects
 *   its page group in the TLE browser, its first NOP in the NOP browser or the page in the
 *   structure view.
 * - Middle: the page viewer (document-view.js), or the TLE browser, the NOP browser or the
 *   structure view, which take the place of both the page viewer and the Details panel.
 * - Right: the Details panel (details-panel.js), next to the page viewer only.
 * Edit mode (feature 002-afp-editor) covers all views: the edit bar of the frame follows the shown
 * file, and the views follow its events. A saved copy is shown right away.
 * When only resources are opened, the application switches to the Resource-Explorer.
 * Inspecting the page (FR-034): a click on an element opens the structure view on the field that
 * drew it; for an element of a resource in another file, on the Include field of this file that
 * brought it in (the status bar names the resource and its file); medium overlays from the form
 * definition have no field in the file (the status bar says so).
 */

import './document-view.js';
import './tle-browser.js';
import './nop-browser.js';
import './structure-view.js';
import '../components/thumbnail-strip.js';
import '../components/details-panel.js';
import { t, onLanguageChange, applyTranslations } from '../i18n/i18n.js';
import { enableTabKeys, markSelectedTab } from '../components/tablist.js';
import { iconButton } from '../icons.js';
import { errorText } from '../components/edit-dialog.js';
import { itemBox } from '../../lib/render/hit-test.js';
import { loadPrefs, savePrefs } from '../prefs.js';

/** The views of the middle area with their icons. */
const MODES = [['pages', 'pages'], ['tle', 'table'], ['nop', 'comment'], ['structure', 'tree']];

/**
 * Page numbers as a short list, e.g. "1–3, 7".
 * @param {number[]} pages Page numbers, ascending.
 * @returns {string} Text.
 */
function pageList(pages) {
  const parts = [];
  for (let i = 0; i < pages.length; i++) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    parts.push(j > i ? `${pages[i]}–${pages[j]}` : String(pages[i]));
    i = j;
  }
  return parts.join(', ');
}

export class AfpViewer extends HTMLElement {
  /**
   * Connects the screen.
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @param {HTMLElement} app Application frame.
   * @returns {Promise<void>} Resolves when built.
   */
  async attach(client, app) {
    this.client = client;
    this.app = app;
    this.mode = 'pages';
    this.documents = [];
    this.doc = null;
    const prefs = loadPrefs();
    // Narrow windows start with the side panels closed (the choice is not stored for this).
    this.showThumbs = prefs.showThumbnails && !matchMedia('(max-width: 600px)').matches;
    this.showDetails = prefs.showDetails && !matchMedia('(max-width: 1000px)').matches;
    this.classList.add('afp-viewer');
    this.#buildBar();

    this.thumbs = document.createElement('thumbnail-strip');
    this.thumbs.addEventListener('navigate', (e) => this.#onThumbnail(e.detail.page));
    this.pages = document.createElement('document-view');
    this.pages.attach(client, app);
    this.thumbs.renderer = this.pages.renderer;
    this.tle = document.createElement('tle-browser');
    this.nop = document.createElement('nop-browser');
    this.structure = document.createElement('structure-view');
    this.details = document.createElement('details-panel');
    this.details.attach(client, app);
    const center = document.createElement('div');
    center.className = 'viewer-center';
    center.append(this.pages, this.tle, this.nop, this.structure);
    this.thumbsRail = this.#rail('left', 'panel.showThumbnails', () => this.#showPanel('thumbs', true));
    this.detailsRail = this.#rail('right', 'panel.showDetails', () => this.#showPanel('details', true));
    this.append(this.thumbs, this.thumbsRail, center, this.details, this.detailsRail);
    this.thumbs.header.append(this.#collapseButton('collapseLeft', 'panel.hideThumbnails', () => this.#showPanel('thumbs', false)));
    this.details.header.append(this.#collapseButton('collapseRight', 'panel.hideDetails', () => this.#showPanel('details', false)));
    applyTranslations(this);
    await Promise.all([this.tle.attach(client, app), this.nop.attach(client), this.structure.attach(client, app)]);
    this.views = new Map([['pages', this.pages], ['tle', this.tle], ['nop', this.nop], ['structure', this.structure]]);
    this.#alignHeaders(center);
    this.#connectEditing();

    this.addEventListener('pagechange', (e) => {
      if (e.target !== this.pages) return;
      this.thumbs.setCurrent(e.detail.page);
      this.details.setPage(e.detail.page);
    });
    this.addEventListener('testprintchange', () => this.thumbs.invalidate());
    for (const view of [this.tle, this.nop, this.structure]) view.addEventListener('pageselect', (e) => this.thumbs.setCurrent(e.detail.page));
    for (const browser of [this.tle, this.nop]) {
      browser.addEventListener('openpage', (e) => this.#openPage(e.detail.page));
    }
    this.structure.addEventListener('showonpage', async (e) => {
      this.setMode('pages');
      await this.pages.goTo(e.detail.page, e.detail.highlight);
    });
    // AFP Tagging (T400): a structure node or tag in the XMP details marks its content on its page.
    this.addEventListener('showtagging', (e) => this.#showTagging(e.detail.fileId, e.detail.targets));
    this.tle.addEventListener('tlecodepagechange', () => this.structure.rebuild());
    this.nop.addEventListener('nopcodepagechange', () => this.structure.rebuild());
    this.structure.addEventListener('codepagechange', () => {
      this.pages.reload();
      this.thumbs.invalidate();
      this.pages.search.invalidate();
    });
    this.details.addEventListener('formdefchange', () => {
      this.pages.reload();
      this.thumbs.invalidate();
    });
    this.pages.addEventListener('inspectfield', (e) => this.#inspectField(e.detail.item, e.detail.page));
    this.details.addEventListener('openlog', (e) => app.showLog(e.detail?.scope ?? null));
    app.addEventListener('filesadded', (e) => this.#onFilesAdded(e.detail));
    client.on('pagesInvalidated', ({ documentId }) => {
      if (documentId !== this.doc?.id) return;
      this.thumbs.invalidate();
      this.details.refresh();
    });
    onLanguageChange(() => this.#fillFiles());
    this.#update();
  }

  /**
   * Gives the thumbnail header and the Details tabs the height of the active view's toolbar
   * (--view-header-height), so the three columns share one header band. Toolbars change height
   * when they wrap or when another view is shown (a hidden toolbar measures 0 and grows when
   * shown), so all of them are observed.
   * @param {HTMLElement} center The middle column with the views.
   * @returns {void}
   */
  #alignHeaders(center) {
    const sync = () => {
      const bar = [...center.querySelectorAll('.viewer-toolbar, .browser-toolbar')].find((b) => b.offsetHeight > 0);
      if (bar) this.style.setProperty('--view-header-height', `${bar.getBoundingClientRect().height}px`);
    };
    const observer = new ResizeObserver(sync);
    for (const bar of center.querySelectorAll('.viewer-toolbar, .browser-toolbar')) observer.observe(bar);
    sync();
  }

  /**
   * Marks the pages and documents pending changes remove (thumbnails, File tab).
   * @returns {Promise<void>} Resolves when shown.
   */
  async #showRemoved() {
    const doc = this.doc;
    if (!doc) return;
    const removed = this.app.editBar.active
      ? await this.client.call('getRemoved', doc.id).catch(() => ({ pages: [], documents: [] }))
      : { pages: [], documents: [] };
    if (doc !== this.doc) return;
    const key = JSON.stringify(removed);
    if (key === this.removedKey) return;
    this.removedKey = key;
    this.thumbs.setRemoved(removed.pages);
    this.pages.scroller?.setRemovedPages(removed.pages);
    this.details.setRemovedDocuments?.(removed.documents);
  }

  /**
   * Removes the pages ticked in the thumbnails (FR-030), with a warning when sheets change (FR-034).
   * @param {number[]} pages Page numbers.
   * @returns {Promise<void>} Resolves when done.
   */
  async #removePages(pages) {
    const label = t('removeEdit.pagesLabel', { pages: pageList(pages) });
    try {
      const result = await this.client.call('removePages', this.doc.id, pages, label);
      this.thumbs.clearMarks();
      await this.#afterRemove(result, t('removeEdit.pagesDone', { count: result.touched }));
    } catch (e) {
      this.app.setStatus(errorText(e));
    }
  }

  /**
   * Removes a document of the file (FR-031).
   * @param {number} document Document number (1-based).
   * @param {string} name Its name.
   * @returns {Promise<void>} Resolves when done.
   */
  async #removeDocument(document, name) {
    try {
      const result = await this.client.call('removeDocuments', this.doc.id, [document], t('removeEdit.documentLabel', { name }));
      await this.#afterRemove(result, t('removeEdit.documentDone', { name }));
    } catch (e) {
      this.app.setStatus(errorText(e));
    }
  }

  /**
   * Deletes or deactivates page content (FR-041, FR-042).
   * @param {{method: string, page: number, ids: number[], label: string}} detail From the Content tab.
   * @returns {Promise<void>} Resolves when done.
   */
  async #editContent({ method, page, ids, label }) {
    try {
      const result = await this.client.call(method, this.doc.id, page, ids, label);
      await this.app.editBar.refresh();
      this.#redrawContent();
      const done = { deleteContent: 'contentEdit.deleted', deactivateContent: 'contentEdit.deactivated', activateContent: 'contentEdit.activated' };
      this.app.setStatus(t(done[method], { count: result.touched }));
    } catch (e) {
      this.app.setStatus(errorText(e));
    }
  }

  /**
   * Turns text editing on the page on or off with edit mode (US6).
   * @param {boolean} active Edit mode on.
   * @returns {void}
   */
  #setTextEditing(active) {
    const scroller = this.pages.scroller;
    if (!scroller) return;
    scroller.editingText = active;
    if (this.pages.search) this.pages.search.editable = active;
    if (!active) scroller.closeTextInput?.();
  }

  /**
   * A double click on text in edit mode: opens an input over the piece of text, or says why it
   * cannot be changed (US6, FR-045–FR-049).
   * @param {{hit: object, item: object, charIndex: number, page: number}} detail From the page view.
   * @returns {Promise<void>} Resolves when the input is open.
   */
  async #editText({ hit, item, charIndex, page, returnTo = null }) {
    if (!this.doc || !this.app.editBar.active) return;
    const fileId = this.doc.id;
    let piece;
    try {
      piece = await this.client.call('getTextPiece', fileId, item, charIndex);
    } catch (e) {
      this.app.setStatus(e?.reason ? t(`textEdit.reason.${e.reason}`) : errorText(e));
      return;
    }
    // The box of the piece's characters (its part of the run); a turned run: the whole run.
    const [first, last] = piece.chars;
    const dx = item.dx ?? [];
    const start = dx[first] ?? 0;
    const end = last + 1 < dx.length ? dx[last + 1] : (item.extent?.inline ?? start);
    const box = item.rotation
      ? itemBox(item)
      : { x: item.x + start, y: item.y - (item.extent?.ascent ?? 0), width: Math.max(end - start, 0), height: (item.extent?.ascent ?? 0) + (item.extent?.descent ?? 0) };
    if (!box) return;
    this.app.setStatus(t('textEdit.hint'));
    this.pages.scroller.openTextInput(hit, box, piece.text, async (value) => {
      try {
        const label = t('textEdit.label', { from: shorten(piece.text), to: shorten(value), page });
        const result = await this.client.call('setText', fileId, page, piece, value, label);
        if (!result.touched) return true;
        await this.app.editBar.refresh();
        this.#redrawContent();
        const notes = [t('textEdit.done')];
        if (result.overlap) notes.push(t('textEdit.overlap'));
        if (result.outside) notes.push(t('textEdit.outside'));
        this.app.setStatus(notes.join(' '));
        return true;
      } catch (e) {
        if (e?.code === 'notEncodable') this.app.setStatus(t('textEdit.missing', { chars: (e.chars ?? [e.char]).join(' ') }));
        else this.app.setStatus(e?.code === 'notAllowed' && e.reason ? t(`textEdit.reason.${e.reason}`) : errorText(e));
        return false;
      }
    }, returnTo);
  }

  /** Draws pages, thumbnails, the structure and the Content tab again after content edits. */
  #redrawContent() {
    if (!this.doc) return;
    this.pages.reload();
    this.thumbs.invalidate();
    this.structure.refresh();
    this.details.reloadContent?.();
  }

  /**
   * Updates the views after a removal and tells what happened.
   * @param {{sheetLayoutChanges: boolean}} result Result of the removal.
   * @param {string} message Message.
   * @returns {Promise<void>} Resolves when done.
   */
  async #afterRemove(result, message) {
    await this.app.editBar.refresh();
    this.structure.refresh();
    this.tle.reload();
    this.nop.reload();
    await this.#showRemoved();
    this.app.setStatus(result.sheetLayoutChanges ? `${message} ${t('removeEdit.sheetsChange')}` : message);
  }

  /** Connects the views to the edit bar (edit mode, undo, saved copies). */
  #connectEditing() {
    const bar = this.app.editBar;
    bar.addEventListener('editmodechange', (e) => {
      this.tle.setEditing(e.detail.active);
      this.nop.setEditing(e.detail.active);
      this.thumbs.setEditing(e.detail.active);
      this.details.setEditing?.(e.detail.active);
      this.structure.setEditing(e.detail.active);
      this.#setTextEditing(e.detail.active);
      this.#showRemoved();
      // The tree shows pending changes in edit mode only.
      this.structure.refresh();
    });
    bar.addEventListener('editsreset', () => {
      this.tle.reload();
      this.nop.reload();
      // Undo, redo or discard may bring back page content (US5).
      this.#redrawContent();
    });
    this.details.addEventListener('contentedit', (e) => this.#editContent(e.detail));
    this.pages.addEventListener('textedit', (e) => this.#editText(e.detail));
    this.pages.addEventListener('textstatus', (e) => this.app.setStatus(e.detail));
    this.details.addEventListener('contentmark', (e) => {
      if (e.detail.rows) this.pages.goTo(e.detail.page, new Set(e.detail.rows));
      else this.pages.scroller?.setHighlight(e.detail.page, null);
    });
    // After every change, undo or redo: which pages and documents are removed (US4).
    bar.addEventListener('statechange', () => this.#showRemoved());
    this.thumbs.addEventListener('removepages', (e) => this.#removePages(e.detail.pages));
    this.details.addEventListener('removedocument', (e) => this.#removeDocument(e.detail.document, e.detail.name));
    // "At the start of the page" in the NOP browser: the page shown.
    this.nop.currentPage = () => this.pages.page ?? null;
    // The file with pending changes is marked in the dropdown in the edit switch's color.
    bar.addEventListener('pendingchange', (e) => {
      if (e.detail.count > 0) this.editedFiles.add(e.detail.fileId); else this.editedFiles.delete(e.detail.fileId);
      this.#markEditedFiles();
    });
    // Every edit updates the pending count; its message goes to the status bar.
    // Edits in the structure view: every view shows them.
    this.structure.addEventListener('structureedit', async (e) => {
      await bar.refresh();
      this.tle.reload();
      this.nop.reload();
      if (e.detail.content) {
        this.#redrawContent();
        await this.#showRemoved();
      } else this.structure.refresh();
      this.app.setStatus(e.detail.message);
    });
    this.addEventListener('editchange', async (e) => {
      // TLE and NOP edits in their browsers show in the structure too.
      this.structure.refresh();
      await bar.refresh();
      if (e.detail?.message) this.app.setStatus(e.detail.message);
    });
    bar.onCopy = async (file, show, replaced) => {
      for (const id of replaced) this.replacedFiles.add(id);
      await this.#listDocuments();
      if (show || this.replacedFiles.has(this.doc?.id)) await this.openDocument(file.id, this.pages.page);
      else await bar.refresh();
    };
  }

  /**
   * Reads the open AFP files, without those whose file a saved copy has overwritten.
   * @returns {Promise<void>} Resolves when the dropdown is filled.
   */
  async #listDocuments() {
    this.documents = (await this.client.call('listDocuments')).filter((d) => !this.replacedFiles.has(d.id));
    this.#fillFiles();
  }

  /** Builds the controls the frame shows in the top bar. */
  #buildBar() {
    this.barItems = document.createElement('div');
    this.barItems.className = 'viewer-bar';
    this.fileSelect = document.createElement('select');
    this.fileSelect.className = 'file-select';
    this.fileSelect.dataset.i18nAttr = 'aria-label:docs.label,title:docs.label';
    this.fileSelect.addEventListener('change', () => this.openDocument(this.fileSelect.value));
    this.editedFiles = new Set();
    this.replacedFiles = new Set();
    const modes = document.createElement('div');
    modes.className = 'segmented';
    modes.setAttribute('role', 'tablist');
    modes.dataset.i18nAttr = 'aria-label:toolbar.views';
    enableTabKeys(modes);
    this.modeButtons = new Map(MODES.map(([mode, iconName]) => {
      const b = iconButton(iconName, `mode.${mode}`);
      b.setAttribute('role', 'tab');
      b.addEventListener('click', () => this.setMode(mode));
      modes.append(b);
      return [mode, b];
    }));
    // The file dropdown comes last: it appears only with two or more files, and placed first it
    // pushed the views aside when it did.
    this.barItems.append(modes, this.fileSelect);
    applyTranslations(this.barItems);
  }

  /**
   * Builds the button in a panel header that hides the panel.
   * @param {string} iconName Icon.
   * @param {string} key Label key.
   * @param {() => void} onClick Action.
   * @returns {HTMLButtonElement} Button.
   */
  #collapseButton(iconName, key, onClick) {
    const b = iconButton(iconName, key, { iconOnly: true, className: 'panel-collapse' });
    b.addEventListener('click', onClick);
    return b;
  }

  /**
   * Builds the rail left at a screen edge by a hidden panel: the whole rail is the button.
   * @param {'left'|'right'} side Screen edge.
   * @param {string} key Label key.
   * @param {() => void} onClick Action.
   * @returns {HTMLButtonElement} Rail.
   */
  #rail(side, key, onClick) {
    const b = iconButton(side === 'left' ? 'next' : 'previous', key, { iconOnly: true, className: `panel-rail ${side}` });
    b.querySelector('.ico')?.classList.add('panel-grip');
    b.addEventListener('click', onClick);
    // The grip pulses once after hiding the panel; the animation is not repeated afterwards.
    b.addEventListener('animationend', () => b.classList.remove('pulse'));
    return b;
  }

  /**
   * Shows or hides the thumbnails or the Details panel and remembers the choice.
   * @param {'thumbs'|'details'} panel Panel.
   * @param {boolean} show True to show it.
   * @returns {void}
   */
  #showPanel(panel, show) {
    const rail = panel === 'thumbs' ? this.thumbsRail : this.detailsRail;
    if (panel === 'thumbs') {
      this.showThumbs = show;
      savePrefs({ showThumbnails: show });
    } else {
      this.showDetails = show;
      savePrefs({ showDetails: show });
    }
    this.#update();
    if (show) (panel === 'thumbs' ? this.thumbs : this.details).querySelector('.panel-collapse')?.focus();
    else {
      rail.classList.add('pulse');
      rail.focus();
    }
  }

  /** Shows or hides the parts for the current mode and toggles. */
  #update() {
    const open = Boolean(this.doc);
    for (const [mode, view] of this.views ?? []) view.hidden = mode !== this.mode;
    markSelectedTab(this.modeButtons, this.mode);
    for (const [mode, b] of this.modeButtons) b.disabled = !open && mode !== 'pages';
    this.thumbs.hidden = !this.showThumbs;
    this.details.hidden = !this.showDetails || this.mode !== 'pages';
    this.thumbsRail.hidden = this.showThumbs;
    this.detailsRail.hidden = this.showDetails || this.mode !== 'pages';
    this.fileSelect.hidden = this.documents.length < 2;
  }

  /**
   * Switches the middle area.
   * @param {'pages'|'tle'|'nop'|'structure'} mode View.
   * @returns {Promise<void>} Resolves when the view's content is loaded.
   */
  async setMode(mode) {
    if (!this.doc && mode !== 'pages') return;
    this.mode = mode;
    this.#update();
    const page = this.pages.page;
    if (mode === 'pages') this.pages.shown();
    else if (mode === 'structure') await this.structure.ensureLoaded();
    else {
      await this[mode].ensureLoaded();
      this[mode].revealPage(page);
    }
  }

  /**
   * Shows a page in the page viewer.
   * @param {number} page Page number.
   * @returns {Promise<void>} Resolves when shown.
   */
  async #openPage(page) {
    await this.setMode('pages');
    this.pages.showPage(page);
  }

  /**
   * Opens the structure view on the field that drew a page element.
   * @param {object} item Render item (with sourceField, fileId and maybe via or mediumOverlay).
   * @param {number} page Page the element is on.
   * @returns {Promise<void>} Resolves when the field is selected.
   */
  async #inspectField(item, page) {
    const docId = this.doc?.id;
    if (!docId) return;
    let row = null;
    // Text: its Presentation Text Data field; other elements: the object that drew them.
    if (item.fileId === docId) row = item.textField ?? item.dataField ?? item.sourceField;
    else if (item.via?.[0]?.fileId === docId) {
      row = item.via[0].row;
      // The Include field of this file (outermost) and the resource that holds the element (innermost).
      const include = item.via[0].name ?? '';
      const name = item.via.findLast((v) => v.name)?.name ?? include;
      const file = this.app.files.get(item.fileId)?.path ?? '';
      this.app.setStatus(t('inspect.inResource', { include, name, file }));
    }
    if (row === null || row === undefined) {
      this.app.setStatus(t('inspect.notInFile', { name: item.mediumOverlay ?? '' }));
      return;
    }
    // In edit mode with the Content tab open: the click selects the element there (FR-040);
    // content of a resource selects its include field (FR-044).
    if (this.app.editBar.active && this.details.tab === 'content') {
      // Drawn through an include (also of an inline resource of this file): its include field.
      const include = item.via?.[0]?.fileId === docId ? item.via[0] : null;
      if (this.details.selectContentRow(include ? include.row : row) && include) {
        this.app.setStatus(t('contentEdit.inResource', { name: include.name ?? '' }));
      }
      return;
    }
    this.thumbs.setCurrent(page);
    await this.setMode('structure');
    await this.structure.selectField(row);
  }

  /**
   * Follows a thumbnail click in the active view.
   * @param {number} page Page number.
   * @returns {void}
   */
  #onThumbnail(page) {
    this.thumbs.setCurrent(page);
    this.pages.showPage(page);
    if (this.mode === 'tle' || this.mode === 'nop') this[this.mode].revealPage(page);
    else if (this.mode === 'structure') this.structure.inspectPage(page);
  }

  /**
   * Updates the file list after files were added; opens the first AFP file if none is shown;
   * switches to the Resource-Explorer when only resources are open.
   * @param {{files: object[]}} detail Added files.
   * @returns {Promise<void>} Resolves when updated.
   */
  async #onFilesAdded(detail) {
    await this.#listDocuments();
    if (!this.doc && this.documents.length) await this.openDocument(this.documents[0].id);
    else if (this.doc) {
      this.details.refresh();
      this.pages.search.invalidate();
    }
    if (!this.documents.length && detail.files.length) this.app.showScreen('resources');
    this.#update();
  }

  /** Fills the file dropdown: name, number of documents and pages. */
  #fillFiles() {
    this.fileSelect.replaceChildren(...this.documents.map((d) => {
      const o = new Option('', d.id, false, d.id === this.doc?.id);
      o.dataset.label = t('docs.option', { name: d.path, documents: d.documentCount, pages: d.pageCount });
      return o;
    }));
    this.#markEditedFiles();
    this.#update();
  }

  /**
   * Marks the files with pending changes in the dropdown: the edit switch's color, and a dot
   * before the name for browsers that do not color the entries of a dropdown (Safari).
   */
  #markEditedFiles() {
    for (const o of this.fileSelect.options) {
      const edited = this.editedFiles.has(o.value);
      o.classList.toggle('edited', edited);
      o.textContent = `${edited ? '● ' : ''}${o.dataset.label}`;
    }
    this.fileSelect.classList.toggle('edited', this.editedFiles.has(this.fileSelect.value));
  }

  /**
   * Shows the content of AFP Tagging targets: their page, with the tagged fields and characters marked.
   * @param {string} fileId Document file id.
   * @param {object[]} targets Resolved AFPTag targets.
   * @returns {Promise<void>} Resolves when shown.
   */
  async #showTagging(fileId, targets) {
    const mark = await this.client.call('getTaggingHighlight', fileId, targets);
    if (!mark) return;
    const runs = new Map();
    for (const [item, from, to] of mark.runs) runs.set(item, [...(runs.get(item) ?? []), [from, to, 'mark']]);
    this.setMode('pages');
    await this.pages.goTo(mark.pageNumber, mark.rows.length ? new Set(mark.rows) : null, runs.size ? runs : null);
  }

  /**
   * Shows an AFP file in every view.
   * @param {string} documentId Document id.
   * @param {number} [page] Page to show (the last one if the file has fewer).
   * @returns {Promise<void>} Resolves when the page is shown.
   */
  async openDocument(documentId, page = 1) {
    const doc = this.documents.find((d) => d.id === documentId);
    if (!doc) return;
    this.doc = doc;
    this.fileSelect.value = doc.id;
    this.#markEditedFiles();
    this.app.setFileInfo({ documents: doc.documentCount, pages: doc.pageCount });
    this.thumbs.setDocument(this.client, this.pages.renderer, doc.id, doc.pageCount);
    this.removedKey = null;
    this.tle.setDocument(doc.id, doc.name);
    await this.app.editBar.setDocument(doc.id, doc.name);
    if (this.doc !== doc) return;
    this.thumbs.setEditing(this.app.editBar.active);
    this.tle.setEditing(this.app.editBar.active);
    this.nop.setDocument(doc.id, doc.name);
    this.nop.setEditing(this.app.editBar.active);
    this.structure.setDocument(doc.id);
    this.details.setDocument(doc.id);
    this.details.setEditing?.(this.app.editBar.active);
    this.structure.setEditing(this.app.editBar.active);
    this.#setTextEditing(this.app.editBar.active);
    this.#showRemoved();
    this.#update();
    await this.pages.openDocument(doc, Math.min(page, Math.max(1, doc.pageCount)));
    if (this.mode !== 'pages') await this.setMode(this.mode);
  }
}

customElements.define('afp-viewer', AfpViewer);

/**
 * Shortens a text for the change list.
 * @param {string} text Text.
 * @returns {string} At most 24 characters.
 */
function shorten(text) {
  const chars = [...text];
  return chars.length > 24 ? `${chars.slice(0, 23).join('')}…` : text;
}
