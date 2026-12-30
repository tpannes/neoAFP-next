/**
 * AFP compare screen (specs/003-afp-compare): two open AFP files page by page. The top bar holds
 * the two files; below are the tools (side by side or overlay, differences, zoom, accuracy), the
 * list of page pairs with their state, the pages with the differences marked and the list of what
 * differs on the pair. Comparing goes on in the background while the screen is shown. The switch
 * "Pages | Structure" shows the differences of the structured fields instead (compare-structure.js).
 */

import '../components/compare-pages.js';
import '../components/compare-areas.js';
import '../components/compare-structure.js';
import '../render/image-renderer.js';
import '../render/pdf-bridge.js';
import { ZOOM_STEPS } from '../components/compare-pages.js';
import { CompareRun } from '../compare/compare-run.js';
import { StructureRun } from '../compare/structure-run.js';
import { TemplateStore, STORAGE_KEY } from '../compare/template-store.js';
import { rasterPage, readbackNoise } from '../compare/page-raster.js';
import { CanvasRenderer } from '../render/canvas-renderer.js';
import { WorkerClient } from '../worker-client.js';
import { loadPrefs, savePrefs } from '../prefs.js';
import { pairName, sizeText, truncatedNotes } from '../../lib/compare/labels.js';
import { openReportDialog } from '../components/compare-report-dialog.js';
import { t, applyTranslations, onLanguageChange, currentLanguage } from '../i18n/i18n.js';
import { icon, iconButton } from '../icons.js';

/** Largest tolerance in millimeters. */
const MAX_TOLERANCE = 2;
/** Time without a change of the slider before pages are compared again, in milliseconds. */
const SLIDER_DELAY = 350;
/** Time without a change of the areas before pages are compared again, in milliseconds. */
const AREAS_DELAY = 350;
/** Word changes listed per pair at most. */
const MAX_LISTED = 200;
/** Icon of every state. */
const STATE_ICONS = { waiting: 'other', same: 'check', different: 'warning', onlyLeft: 'previous', onlyRight: 'next', failed: 'error' };

/**
 * The browser storage.
 * @returns {Storage|null} Storage, or null if the browser gives no access to it.
 */
function browserStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Creates an element.
 * @param {string} tag Tag name.
 * @param {{className?: string, i18n?: string, text?: string, attrs?: Record<string, string>}} [o] Class, text key or text, attributes.
 * @param {...(Node|string)} children Content.
 * @returns {HTMLElement} Element.
 */
function el(tag, { className, i18n, text, attrs } = {}, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (i18n) {
    node.dataset.i18n = i18n;
    node.textContent = t(i18n);
  } else if (text !== undefined) node.textContent = text;
  for (const [k, v] of Object.entries(attrs ?? {})) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

export class CompareView extends HTMLElement {
  /**
   * Connects the screen.
   * @param {WorkerClient} client Parser worker client.
   * @param {HTMLElement} app Application frame.
   * @param {() => string|null} shownFile Id of the file the AFP-Viewer shows.
   * @param {(fileId: string, row: number) => void} showField Opens a field in the structure view.
   * @returns {void}
   */
  attach(client, app, shownFile, showField) {
    this.client = client;
    this.app = app;
    this.shownFile = shownFile;
    this.showField = showField;
    this.level = 'pages';
    this.files = [];
    this.leftId = null;
    this.rightId = null;
    this.focused = -1;
    this.onlyDifferent = false;
    this.renderer = new CanvasRenderer(client);
    // The word "TEST" drawn as a test print never counts, whatever the viewer shows (FR-047).
    this.renderer.hideTestPrint = true;
    this.run = new CompareRun({
      request: (method, args, high) => client.request({ method, args, priority: high ? 'high' : 'low' }),
      raster: (model, dpi) => rasterPage(this.renderer, model, dpi),
      compare: (left, right, options) => {
        // Started with the first comparison, so that the viewer alone does not need it.
        this.worker ??= new WorkerClient(new URL('../worker/compare-worker.js', import.meta.url));
        return this.worker.request({ method: 'compareImages', args: [left, right, { ...options, noise: readbackNoise() }], transfer: [left, right].filter(Boolean).map((p) => p.pixels.buffer) });
      },
    });
    this.structureRun = new StructureRun((method, args) => client.request({ method, args, priority: 'low' }));
    this.run.setTolerance(loadPrefs().compareTolerance);
    this.store = new TemplateStore(browserStorage());
    this.run.setAreas(this.store.areas);
    this.store.addEventListener('change', () => this.#onAreas());
    window.addEventListener('storage', (e) => {
      if (e.storageArea === this.store.storage && (e.key === STORAGE_KEY || e.key === null)) this.store.follow(e);
    });
    this.run.addEventListener('change', () => this.#refresh());
    this.#build();
    app.addEventListener('screenchange', ({ detail }) => {
      if (detail.screen === 'compare') this.#enter();
      else {
        this.run.pause();
        this.structureRun.pause();
      }
    });
    app.addEventListener('filesadded', () => {
      if (app.activeScreen === 'compare') this.#enter();
    });
    client.on('pagesInvalidated', () => {
      this.stale = true;
      if (app.activeScreen === 'compare') this.#enter();
    });
    onLanguageChange(() => {
      this.#fillZoom();
      this.#fillFiles();
      this.#rebuildList();
      this.#showTolerance();
      this.#fillTemplates();
      this.areas.build();
      this.structure.build();
      this.#showDetails();
      if (!this.hidden) this.#showPair();
    });
  }

  /** Builds the top bar items and the layout. */
  #build() {
    this.classList.add('compare-view');
    const select = (side) => {
      const s = el('select', { className: `file-select compare-file ${side}`, attrs: { 'data-i18n-attr': `aria-label:compare.${side}File` } });
      s.addEventListener('change', () => this.#pickFiles(side));
      return s;
    };
    this.leftSelect = select('left');
    this.rightSelect = select('right');
    const swap = iconButton('swap', 'compare.swap', { iconOnly: true });
    swap.addEventListener('click', () => this.#setFiles(this.rightId, this.leftId));
    this.barItems = el('div', { className: 'viewer-bar compare-files' },
      el('span', { className: 'compare-side left', i18n: 'compare.left' }), this.leftSelect, swap,
      el('span', { className: 'compare-side right', i18n: 'compare.right' }), this.rightSelect);
    applyTranslations(this.barItems);

    const report = iconButton('download', 'compare.report.save');
    report.addEventListener('click', () => openReportDialog({
      client: this.client, renderer: this.renderer, run: this.run, structureRun: this.structureRun,
      files: { left: this.files.find((f) => f.id === this.leftId), right: this.files.find((f) => f.id === this.rightId) },
      template: () => {
        this.#applyAreas();
        this.#applyTolerance();
        return this.store.active?.name ?? null;
      },
    }));
    this.levelButtons = new Map([['pages', 'pages', 'compare.level.pages'], ['structure', 'tree', 'compare.level.structure']].map(([level, symbol, key]) => {
      const b = iconButton(symbol, key);
      b.addEventListener('click', () => this.#setLevel(level));
      return [level, b];
    }));
    const levels = el('div', { className: 'segmented', attrs: { role: 'group', 'data-i18n-attr': 'aria-label:compare.level' } }, ...this.levelButtons.values());
    this.modeButtons = new Map([['side', 'sheetSides', 'compare.sideBySide'], ['overlay', 'laidOver', 'compare.overlay']].map(([mode, symbol, key]) => {
      const b = iconButton(symbol, key);
      b.addEventListener('click', () => this.#setMode(mode));
      return [mode, b];
    }));
    const modes = el('div', { className: 'segmented', attrs: { role: 'group', 'data-i18n-attr': 'aria-label:toolbar.views' } }, ...this.modeButtons.values());
    this.upButton = iconButton('diffUp', 'compare.previousDifference', { iconOnly: true });
    this.upButton.addEventListener('click', () => this.#stepDifference(-1));
    this.downButton = iconButton('diffDown', 'compare.nextDifference', { iconOnly: true });
    this.downButton.addEventListener('click', () => this.#stepDifference(1));
    const zoomOut = iconButton('zoomOut', 'zoom.out', { iconOnly: true });
    zoomOut.addEventListener('click', () => this.#stepZoom(-1));
    const zoomIn = iconButton('zoomIn', 'zoom.in', { iconOnly: true });
    zoomIn.addEventListener('click', () => this.#stepZoom(1));
    this.zoomSelect = el('select', { attrs: { 'data-i18n-attr': 'aria-label:zoom.label' } });
    this.zoomSelect.addEventListener('change', () => this.#setZoom(this.zoomSelect.value === 'fit' ? null : Number(this.zoomSelect.value)));

    this.slider = el('input', { attrs: { type: 'range', min: '0', max: String(MAX_TOLERANCE), step: '0.1', id: 'compare-tolerance', 'aria-describedby': 'compare-tolerance-hint' } });
    this.slider.value = String(this.run.tolerance);
    this.slider.addEventListener('input', () => this.#onSlider());
    this.sliderValue = el('output', { className: 'compare-tolerance-value', attrs: { for: 'compare-tolerance' } });
    const tolerance = el('div', { className: 'compare-tolerance', attrs: { 'data-i18n-attr': 'title:compare.toleranceHint' } },
      el('label', { i18n: 'compare.tolerance', attrs: { for: 'compare-tolerance' } }),
      this.sliderValue, el('span', { className: 'muted', i18n: 'compare.exact' }), this.slider, el('span', { className: 'muted', i18n: 'compare.tolerant' }));
    this.templateSelect = el('select', { className: 'compare-template-select', attrs: { 'data-i18n-attr': 'aria-label:compare.template,title:compare.template' } });
    this.templateSelect.addEventListener('change', () => this.store.select(this.templateSelect.value || null));
    this.areasButton = iconButton('ignoreArea', 'compare.areas');
    this.areasButton.setAttribute('aria-pressed', 'false');
    this.areasButton.addEventListener('click', () => this.#editAreas(this.areas.hidden));
    this.toolbar = el('div', { className: 'browser-toolbar compare-toolbar', attrs: { role: 'toolbar', 'data-i18n-attr': 'aria-label:compare.title' } },
      levels, this.pageTools = el('div', { className: 'compare-page-tools' }, modes, el('div', { className: 'tool-group' }, this.upButton, this.downButton),
        el('div', { className: 'tool-group' }, zoomOut, this.zoomSelect, zoomIn), tolerance,
        el('div', { className: 'tool-group' }, this.templateSelect, this.areasButton)), report);

    this.summary = el('p', { className: 'compare-summary' });
    this.progress = el('progress', { attrs: { 'data-i18n-attr': 'aria-label:compare.progress' } });
    this.announcement = el('p', { className: 'visually-hidden', attrs: { role: 'status' } });
    const filter = el('input', { attrs: { type: 'checkbox' } });
    filter.addEventListener('change', () => {
      this.onlyDifferent = filter.checked;
      this.list.classList.toggle('only-different', filter.checked);
    });
    this.list = el('div', { className: 'compare-list', attrs: { role: 'listbox', tabindex: '0', 'data-i18n-attr': 'aria-label:compare.pages' } });
    this.list.addEventListener('keydown', (e) => this.#onListKey(e));
    this.list.addEventListener('click', (e) => {
      const item = e.target.closest('.compare-item');
      if (item) this.#goTo(Number(item.dataset.index));
    });
    const side = el('div', { className: 'compare-side-list' }, this.summary, this.progress, this.announcement,
      el('label', { className: 'compare-filter' }, filter, el('span', { i18n: 'compare.onlyDifferences' })), this.list);

    this.pages = document.createElement('compare-pages');
    this.pages.setAttribute('role', 'region');
    this.pages.dataset.i18nAttr = 'aria-label:compare.level.pages';
    this.pages.attach({
      renderer: this.renderer,
      model: (s, page) => this.client.request({ method: 'getRenderModel', args: [s === 'left' ? this.leftId : this.rightId, page], priority: 'high' }),
      overlay: () => this.run.overlay(this.run.shown),
    });
    this.pages.addEventListener('zoomchange', () => this.#showZoom());
    const swatch = (cls, key) => el('span', {}, el('span', { className: `compare-swatch ${cls}`, attrs: { 'aria-hidden': 'true' } }), el('span', { i18n: key }));
    this.legend = el('div', { className: 'compare-legend' }, swatch('left', 'compare.onlyLeft'), swatch('right', 'compare.onlyRight'), swatch('changed', 'compare.changedInk'));
    this.legend.hidden = true;
    this.details = el('aside', { className: 'compare-details', attrs: { 'data-i18n-attr': 'aria-label:compare.differences' } });
    this.body = el('div', { className: 'compare-body' }, side, el('div', { className: 'compare-stage' }, this.legend, this.pages), this.details);
    this.areas = document.createElement('compare-areas');
    this.areas.className = 'compare-details';
    this.areas.hidden = true;
    this.areas.setAttribute('role', 'complementary');
    this.areas.dataset.i18nAttr = 'aria-label:compare.areas';
    this.areas.attach({ store: this.store, pages: this.pages, applying: (areas) => (this.shownPair ? this.run.areasOf(this.shownPair, areas) : areas) });
    this.body.append(this.areas);
    this.structure = document.createElement('compare-structure');
    this.structure.className = 'compare-body';
    this.structure.attach({ run: this.structureRun, showField: (side, row) => this.showField(side === 'left' ? this.leftId : this.rightId, row), hasAreas: () => this.store.areas.length > 0 });

    this.empty = el('div', { className: 'empty-state' }, el('div', {}, el('h2', { i18n: 'compare.title' }), this.emptyText = el('p', { i18n: 'compare.needTwo' })));
    this.damaged = el('div', { className: 'compare-damaged', attrs: { role: 'status' } });
    this.replaceChildren(this.toolbar, this.damaged, this.body, this.structure, this.empty,
      el('p', { className: 'visually-hidden', i18n: 'compare.toleranceHint', attrs: { id: 'compare-tolerance-hint' } }));
    this.#fillZoom();
    this.#fillTemplates();
    this.#setMode('side');
    this.#setLevel('pages');
    this.#showTolerance();
    applyTranslations(this);
  }

  /**
   * The screen is shown or the files changed: reads the open files and goes on comparing.
   * @returns {Promise<void>} Resolves when the files are shown; comparing goes on.
   */
  async #enter() {
    const token = (this.entered = (this.entered ?? 0) + 1);
    const documents = (await this.client.call('listDocuments')).filter((d) => d.pageCount);
    const states = await Promise.all(documents.map((d) => this.client.call('getEditState', d.id)));
    const { tle, nop, text } = await this.client.call('getCodePageOverrides');
    if (token !== this.entered || this.app.activeScreen !== 'compare') return;
    this.files = documents.map((d, i) => ({ ...d, pending: states[i].count > 0 }));
    const free = this.files.filter((f) => !f.pending);
    const usable = (id) => free.some((f) => f.id === id);
    // The code page of the page text changes the words, and what substitute fonts draw.
    const anew = this.stale || text !== (this.textCodePage ?? null);
    this.stale = false;
    this.textCodePage = text;
    const codePages = `${tle} ${nop}`;
    const recoded = codePages !== this.codePages;
    this.codePages = codePages;
    if (usable(this.leftId) && usable(this.rightId)) {
      this.#fillFiles();
      if (anew) this.#setFiles(this.leftId, this.rightId);
      else {
        // The pages do not depend on the code pages of TLEs and NOPs, the texts of the structure do.
        if (recoded) this.structureRun.setFiles(this.leftId, this.rightId);
        this.run.start();
        this.#compareStructure();
      }
      return;
    }
    const shown = this.shownFile();
    const left = [this.leftId, shown].find(usable) ?? free[0]?.id ?? null;
    const right = usable(this.rightId) && this.rightId !== left ? this.rightId : free.find((f) => f.id !== left)?.id ?? null;
    this.#setFiles(left, right);
  }

  /**
   * Compares two files from the start.
   * @param {string|null} leftId Left file.
   * @param {string|null} rightId Right file.
   * @returns {void}
   */
  #setFiles(leftId, rightId) {
    const file = (id) => this.files.find((f) => f.id === id) ?? null;
    const ready = Boolean(file(leftId) && file(rightId));
    // With one file only, the sides are chosen again once there are two.
    this.leftId = ready ? leftId : null;
    this.rightId = ready ? rightId : null;
    this.toolbar.hidden = !ready;
    this.empty.hidden = ready;
    this.#showLevel();
    const pending = this.files.some((f) => f.pending) && this.files.length > 1;
    this.emptyText.dataset.i18n = pending ? 'compare.pendingChanges' : 'compare.needTwo';
    this.emptyText.textContent = t(this.emptyText.dataset.i18n);
    this.#fillFiles();
    this.finished = false;
    this.structureRun.setFiles(this.leftId, this.rightId);
    this.run.setFiles(ready ? file(leftId) : null, ready ? file(rightId) : null);
    this.#showPair();
    this.run.start();
  }

  /**
   * Takes the file chosen in a list; the file of the other side stays, also if it is the same one.
   * @param {'left'|'right'} side Side.
   * @returns {void}
   */
  #pickFiles(side) {
    const id = side === 'left' ? this.leftSelect.value : this.rightSelect.value;
    this.#setFiles(side === 'left' ? id : this.leftId, side === 'right' ? id : this.rightId);
  }

  /** Says which of the two files could not be read to its end, and whether pages were paired in order only. */
  #showDamaged() {
    const file = (id) => this.files.find((f) => f.id === id);
    const notes = truncatedNotes(t, currentLanguage(), { left: file(this.leftId), right: file(this.rightId) }).map((n) => n.before + n.name + n.after);
    this.unaligned = this.run.unaligned;
    this.unread = this.run.unread;
    if (this.unaligned) notes.push(t('compare.unaligned'));
    if (this.unread) notes.push(t('compare.unread', { count: this.unread }));
    this.damaged.replaceChildren(...notes.map((text) => el('p', { className: 'compare-note' }, icon('warning'), text)));
  }

  /** Fills the two file lists; files with pending changes are listed but cannot be chosen. */
  #fillFiles() {
    for (const [select, id] of [[this.leftSelect, this.leftId], [this.rightSelect, this.rightId]]) {
      select.replaceChildren(...this.files.map((f) => {
        const option = el('option', { text: f.pending ? t('compare.filePending', { name: f.name }) : f.name });
        option.value = f.id;
        option.disabled = f.pending;
        return option;
      }));
      select.value = id ?? '';
      select.title = this.files.find((f) => f.id === id)?.path ?? '';
    }
    this.barItems.hidden = !this.files.length;
    this.#showDamaged();
  }

  /** Shows the pair on screen: pages, details and its place in the list. */
  #showPair() {
    this.focused = -1;
    const pair = this.run.pairs[this.run.shown] ?? null;
    this.shownPair = pair;
    this.pages.show(pair);
    this.#refresh();
  }

  /** Shows new results of the run. */
  #refresh() {
    const { run } = this;
    if (this.listed !== run.pairs) this.#rebuildList();
    const now = run.pairs[run.shown];
    // Pairing by content can give the shown page another partner.
    if (now && this.shownPair && (now.left !== this.shownPair.left || now.right !== this.shownPair.right)) {
      this.#showPair();
      return;
    }
    run.results.forEach((r, i) => {
      if (this.stateOf[i] !== r.state) this.#showState(i, r.state);
    });
    for (const item of this.list.querySelectorAll('[aria-selected="true"]')) item.setAttribute('aria-selected', 'false');
    const current = this.list.children[run.shown];
    current?.setAttribute('aria-selected', 'true');
    if (current) this.list.setAttribute('aria-activedescendant', current.id);
    const result = run.results[run.shown] ?? null;
    if (result !== this.shownResult) {
      this.shownResult = result;
      this.pages.mark(result, this.focused);
      this.#showDetails();
    }
    if (this.firstPages !== run.firstPages) {
      this.firstPages = run.firstPages;
      this.areas.sync();
    }
    this.upButton.disabled = run.nextDifference(-1) < 0;
    this.downButton.disabled = run.nextDifference(1) < 0;
    if (this.unaligned !== run.unaligned || this.unread !== run.unread) this.#showDamaged();
    this.#showSummary();
    this.#compareStructure();
  }

  /** Builds the list of page pairs. */
  #rebuildList() {
    this.listed = this.run.pairs;
    this.stateOf = [];
    this.list.replaceChildren(...this.run.pairs.map((pair, i) => el('div', { className: 'compare-item', attrs: { role: 'option', id: `compare-pair-${i}`, 'data-index': String(i), 'aria-selected': String(i === this.run.shown) } },
      el('span', { text: pairName(t, pair) }), el('span', { className: 'compare-state' }))));
    this.run.results.forEach((r, i) => this.#showState(i, r.state));
  }

  /**
   * Shows the state of a pair in the list.
   * @param {number} i Position.
   * @param {string} state State.
   * @returns {void}
   */
  #showState(i, state) {
    this.stateOf[i] = state;
    const item = this.list.children[i];
    if (!item) return;
    item.dataset.state = state;
    item.lastChild.replaceChildren(icon(STATE_ICONS[state]), t(`compare.state.${state}`));
  }

  /** Shows how far the comparison is and what it found. */
  #showSummary() {
    const { run } = this;
    const pages = (run.left?.pageCount ?? 0) + (run.right?.pageCount ?? 0);
    const { total, done, different, failed } = run.counts();
    const reading = !run.matched;
    const text = [];
    if (reading) text.push(t('compare.matching', { done: run.pagesRead, count: pages }));
    else {
      if (done < total) text.push(t('compare.comparing', { done, count: total }));
      text.push(different ? t('compare.different', { different, count: total }) : done < total ? '' : failed ? t('compare.noneDifferent') : t('compare.allSame', { count: total }));
      if (failed) text.push(t('compare.failed', { failed }));
    }
    this.summary.textContent = text.filter(Boolean).join(' ');
    this.progress.hidden = !reading && done === total;
    this.progress.max = (reading ? pages : total) || 1;
    this.progress.value = reading ? run.pagesRead : done;
    // Screen readers hear the result once, not every step.
    const finished = !reading && done === total;
    if (finished !== this.finished) {
      this.finished = finished;
      this.announcement.textContent = finished ? this.summary.textContent : '';
    }
  }

  /** Lists what differs on the pair on screen. */
  #showDetails() {
    const { run } = this;
    const pair = run.pairs[run.shown];
    const r = run.results[run.shown];
    if (!pair || !r) {
      this.details.replaceChildren();
      return;
    }
    const out = [el('h2', { text: pairName(t, pair) }), el('p', { className: 'compare-verdict', attrs: { 'data-state': r.state } }, icon(STATE_ICONS[r.state]), t(`compare.verdict.${r.state}`))];
    if (r.state === 'failed') {
      const again = el('button', { i18n: 'compare.retry', attrs: { type: 'button' } });
      again.addEventListener('click', () => run.retry(run.shown));
      out.push(again);
    }
    if (r.reasons.includes('pageSize')) {
      const size = (s) => sizeText(currentLanguage(), s);
      out.push(el('h3', { i18n: 'compare.pageSize' }), el('p', {}, el('del', { text: size(r.sizes.left) }), ' ', el('ins', { text: size(r.sizes.right) })));
    }
    if (r.words.length) {
      const items = r.words.slice(0, MAX_LISTED).map((change, i) => {
        const button = el('button', { className: 'compare-change', attrs: { type: 'button', 'aria-pressed': String(i === this.focused) } });
        if (change.removed) button.append(el('del', { text: change.removed }));
        if (change.added) button.append(el('ins', { text: change.added }));
        button.addEventListener('click', () => this.#focusChange(i));
        return el('li', {}, button);
      });
      out.push(el('h3', { text: t('compare.wordChanges', { count: r.words.length }) }), el('ol', { className: 'compare-words' }, ...items));
      if (r.words.length > MAX_LISTED) out.push(el('p', { className: 'muted', text: t('compare.moreChanges', { count: r.words.length - MAX_LISTED }) }));
      if (!r.reasons.includes('image')) out.push(el('p', { className: 'muted', i18n: 'compare.wordsOnly' }));
    } else if (r.reasons.includes('image')) out.push(el('p', { className: 'muted', i18n: 'compare.imageOnly' }));
    if (r.substituted) out.push(el('p', { className: 'muted compare-note' }, icon('info'), t('compare.substituted')));
    this.details.replaceChildren(...out);
  }

  /**
   * Stresses a word change on the pages.
   * @param {number} i Index of the change.
   * @returns {void}
   */
  #focusChange(i) {
    this.focused = i;
    this.pages.mark(this.shownResult, i);
    this.pages.scrollToMark();
    this.details.querySelectorAll('.compare-change').forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));
  }

  /**
   * Shows a pair.
   * @param {number} i Position.
   * @returns {void}
   */
  #goTo(i) {
    if (i < 0 || i >= this.run.pairs.length || i === this.run.shown) return;
    this.run.shown = i;
    this.list.children[i]?.scrollIntoView({ block: 'nearest' });
    this.#showPair();
  }

  /**
   * Goes to the previous or next pair with a difference.
   * @param {1|-1} direction Direction.
   * @returns {void}
   */
  #stepDifference(direction) {
    const [button, other] = direction > 0 ? [this.downButton, this.upButton] : [this.upButton, this.downButton];
    const held = document.activeElement === button;
    this.#goTo(this.run.nextDifference(direction));
    // At the last difference the button is disabled: the focus must not get lost.
    if (held && button.disabled) (other.disabled ? this.list : other).focus();
  }

  /**
   * Moves in the list of pairs with the keyboard.
   * @param {KeyboardEvent} e Key event.
   * @returns {void}
   */
  #onListKey(e) {
    const last = this.run.pairs.length - 1;
    const visible = (i) => !this.onlyDifferent || !['same', 'waiting'].includes(this.run.results[i].state);
    const seek = (from, step) => {
      for (let i = from; i >= 0 && i <= last; i += step) if (visible(i)) return i;
      return this.run.shown;
    };
    const to = { ArrowDown: () => seek(this.run.shown + 1, 1), ArrowUp: () => seek(this.run.shown - 1, -1), Home: () => seek(0, 1), End: () => seek(last, -1) }[e.key];
    if (!to || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    this.#goTo(to());
  }

  /**
   * Chooses side by side or overlay.
   * @param {'side'|'overlay'} mode Mode.
   * @returns {void}
   */
  #setMode(mode) {
    for (const [m, b] of this.modeButtons) b.setAttribute('aria-pressed', String(m === mode));
    this.legend.hidden = mode !== 'overlay';
    this.pages.setMode(mode);
  }

  /**
   * Chooses what is compared on the screen: the pages or the structure.
   * @param {'pages'|'structure'} level Level.
   * @returns {void}
   */
  #setLevel(level) {
    this.level = level;
    for (const [l, b] of this.levelButtons) b.setAttribute('aria-pressed', String(l === level));
    this.#showLevel();
    this.structure.refresh();
    this.#compareStructure();
  }

  /** Shows the part of the chosen level, if there are two files. */
  #showLevel() {
    const ready = Boolean(this.leftId && this.rightId);
    this.body.hidden = !ready || this.level !== 'pages';
    this.structure.hidden = !ready || this.level !== 'structure';
    this.pageTools.hidden = this.level !== 'pages';
  }

  /** Compares the structure while it is shown, once the pages are paired by content. */
  #compareStructure() {
    if (this.level !== 'structure' || this.app.activeScreen !== 'compare' || !this.leftId || !this.run.matched) return;
    this.structureRun.setPairs(this.run.pairs);
    this.structureRun.start();
  }

  /** Fills the zoom list. */
  #fillZoom() {
    this.zoomSelect.replaceChildren(el('option', { i18n: 'zoom.fitWidth', attrs: { value: 'fit' } }),
      ...ZOOM_STEPS.map((z) => el('option', { text: `${z} %`, attrs: { value: String(z) } })));
    this.#showZoom();
  }

  /** Shows the zoom in the list. */
  #showZoom() {
    this.zoomSelect.value = this.pages.zoom === null ? 'fit' : String(this.pages.zoom);
  }

  /**
   * Sets the zoom.
   * @param {number|null} zoom Percent, or null to fit the width.
   * @returns {void}
   */
  #setZoom(zoom) {
    this.pages.setZoom(zoom);
    this.#showZoom();
  }

  /**
   * One zoom step smaller or larger.
   * @param {1|-1} direction Direction.
   * @returns {void}
   */
  #stepZoom(direction) {
    const now = this.pages.percent;
    const next = direction > 0 ? ZOOM_STEPS.find((z) => z > now + 0.5) : ZOOM_STEPS.findLast((z) => z < now - 0.5);
    if (next) this.#setZoom(next);
  }

  /** The slider moved: shows the value at once and compares again when it rests. */
  #onSlider() {
    this.#showTolerance();
    clearTimeout(this.sliderTimer);
    this.sliderTimer = setTimeout(() => this.#applyTolerance(), SLIDER_DELAY);
  }

  /** Hands the value of the slider to the page comparison if it changed. */
  #applyTolerance() {
    clearTimeout(this.sliderTimer);
    const mm = Number(this.slider.value);
    if (mm === this.run.tolerance) return;
    savePrefs({ compareTolerance: mm });
    this.finished = false;
    this.run.setTolerance(mm);
    this.pages.refreshOverlay();
    if (this.app.activeScreen === 'compare') this.run.start();
  }

  /** Fills the list of templates. */
  #fillTemplates() {
    this.templateSelect.replaceChildren(new Option(t('compare.template.none'), ''), ...this.store.templates.map((o) => new Option(o.name, o.id)));
    this.templateSelect.value = this.store.activeId ?? '';
  }

  /** The templates or areas changed: shows them at once and compares again when they rest. */
  #onAreas() {
    this.#fillTemplates();
    clearTimeout(this.areasTimer);
    this.areasTimer = setTimeout(() => this.#applyAreas(), AREAS_DELAY);
  }

  /** Hands the areas of the active template to the page comparison if they changed. */
  #applyAreas() {
    clearTimeout(this.areasTimer);
    if (JSON.stringify(this.run.areas) === JSON.stringify(this.store.areas)) return;
    this.finished = false;
    this.run.setAreas(this.store.areas);
    this.pages.refreshOverlay();
    if (this.app.activeScreen === 'compare') this.run.start();
  }

  /**
   * Shows the panel of the areas instead of the differences and lets them be drawn on the pages.
   * @param {boolean} on Whether to edit areas.
   * @returns {void}
   */
  #editAreas(on) {
    this.areasButton.setAttribute('aria-pressed', String(on));
    this.areas.hidden = !on;
    this.details.hidden = on;
    this.areas.setEditing(on);
  }

  /** Shows the value of the slider. */
  #showTolerance() {
    const mm = Number(this.slider.value);
    this.sliderValue.textContent = t('compare.toleranceValue', { value: mm });
    this.slider.setAttribute('aria-valuetext', mm ? this.sliderValue.textContent : t('compare.exact'));
  }
}

customElements.define('compare-view', CompareView);
