/**
 * <page-scroller>: the continuous page view of a document (FR-017, FR-018). All rows of the
 * document are stacked in one scroll area: pages (Simplex view) or sheets with front and back
 * side by side (the back turned for tumble duplex). A back side that holds no page of the AFP
 * (simplex sheets, the back of an odd final page) is not shown; its place is kept empty, so the
 * fronts stay in one column. When no sheet of the document has a page on its back
 * (`source.frontOnly`), the sheets are shown in one centred column without back places.
 *
 * Only rows near the visible area exist as elements and are drawn, nearest to the middle of the
 * window first; rows further away are dropped with their canvases (a page canvas takes megabytes).
 * Until a row is loaded it is assumed to be as large as the first row (scroll-layout.js); when
 * its real size differs, the rows below move and the view keeps its place.
 *
 * Set `renderer`, then call `setSource()`. Events: `currentchange` (detail: { index }) when the
 * row in the middle of the window changes through scrolling, `zoomchange` (detail: { zoom, mode }).
 *
 * Inspect mode (`inspecting = true`, FR-034): the item under the pointer is outlined and
 * `inspecthover` reports it (detail: { item, x, y, area, clientX, clientY }; item null over empty
 * paper; x/y in page units of the side, area the page under the pointer); leaving the pages
 * fires `inspectleave`; a click on an item fires `inspectselect` (detail: { item, area }).
 *
 * Pick mode (`picking = true`, the color picker): pointer moves fire `pickmove` and clicks
 * `pickclick` (detail: { clientX, clientY, pointerType, altKey }); the picker asks pickSpot()
 * what lies there and has its element outlined with outlineItem(); leaving the pages fires
 * `inspectleave` (not when a finger is lifted).
 *
 * Millimetre grid (`setGrid(true)`, as in neoPCL): graph paper over every page or sheet side
 * (mm-grid.js), measured from the side's top left corner as shown; while it is on and neither
 * Inspect nor the color picker is, the pointer position is shown in millimetres next to it.
 *
 * Text selection (FR-102, page-selection.js): outside Inspect and pick mode the mouse marks text;
 * `textselect` (detail: { text }) reports a selection, `selectedText` returns it.
 */

import { ScrollLayout } from './scroll-layout.js';
import { hitTest, hitAll, itemBox, pageAt } from '../../lib/render/hit-test.js';
import { t, onLanguageChange } from '../i18n/i18n.js';
import { mmGrid } from './mm-grid.js';
import { PageSelection } from './page-selection.js';

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
/** Highest scroll area in pixels; taller layouts are squeezed into it (see #viewTop). */
const MAX_SCROLL = 8_000_000;
/** CSS pixels per page unit at 100 % zoom (96 px per inch / 1440 units per inch). */
export const BASE_SCALE = 96 / 1440;
/** Page units per millimetre (1440 units per inch). */
const UNITS_PER_MM = 1440 / 25.4;
const PADDING = 16;
const GAP = 16;
const COLUMN_GAP = 24;
/** Height of a sheet caption with its margin (matches .scroll-row figcaption in base.css). */
const CAPTION = 24;
/** Screen pixels of slack around thin items when inspecting. */
const HIT_SLACK = 4;
/** Loaded rows kept for redrawing (zoom, scrolling back). */
const DATA_CACHE = 24;

/**
 * Returns the size of a loaded row.
 * @param {object} data Row data: `{model}` for a page, `{front, back}` for a sheet.
 * @returns {{width: number, height: number}} Size of one side in page units.
 */
function sizeOfData(data) {
  const models = data.model ? [data.model] : [data.front, data.back].filter(Boolean);
  return {
    width: Math.max(...models.map((m) => m.widthUnits)),
    height: Math.max(...models.map((m) => m.heightUnits)),
  };
}

/**
 * Frees the memory of a canvas that is no longer shown.
 * @param {HTMLCanvasElement|null|undefined} canvas Canvas.
 * @returns {void}
 */
function releaseCanvas(canvas) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Tells whether a sheet row has a page on its back side; a back side without a page is not in
 * the AFP (e.g. after an odd final page of a duplex document) and is not shown.
 * @param {{sheet: {back: {placements: object[]}|null}}} data Sheet row data.
 * @returns {boolean} True if a page is printed on the back.
 */
function hasBackPage(data) {
  return Boolean(data.sheet.back?.placements?.length);
}

export class PageScroller extends HTMLElement {
  /** Creates an empty view; rows appear once `setSource()` is called. */
  constructor() {
    super();
    this.zoomMode = 'fitWidth'; // 'fitPage' | 'fitWidth' | 'percent'
    this.zoom = 1;
    this.effectiveZoom = 1;
    this.layout = null;
    this.source = null;
    this.rows = new Map();
    this.data = new Map();
    this.generation = 0;
    this.sourceToken = 0;
    this.current = 0;
    this.expectedTop = NaN;
    this.pinned = false;
    this.highlight = null;
    this.inspecting = false;
    this.picking = false;
    this.grid = false;
  }

  /** Builds the scroll area when added to the page. */
  connectedCallback() {
    if (this.spacer) return;
    // classList, not className: a grid switched on before (setGrid) keeps its class.
    this.classList.add('page-scroller');
    this.spacer = document.createElement('div');
    this.spacer.className = 'scroll-spacer';
    this.append(this.spacer);
    this.addEventListener('scroll', () => this.#onScroll(), { passive: true });
    this.addEventListener('wheel', (e) => this.#onWheel(e), { passive: false });
    this.addEventListener('keydown', (e) => this.#onKey(e));
    this.spacer.addEventListener('pointermove', (e) => this.#onInspectMove(e));
    this.spacer.addEventListener('pointerleave', (e) => {
      // A finger lifted leaves the pointer too: the color picker keeps its tooltip then.
      if (!(this.picking && e.pointerType === 'touch')) this.#clearInspect();
    });
    this.spacer.addEventListener('pointerdown', (e) => { this.lastPointerType = e.pointerType; });
    this.spacer.addEventListener('click', (e) => this.#onInspectClick(e));
    // Edit mode: a double click on text asks to change it (US6).
    this.spacer.addEventListener('dblclick', (e) => this.#onTextEdit(e));
    // The pointer position in millimetres while the grid is shown.
    this.readout = document.createElement('div');
    this.readout.className = 'mm-readout';
    this.readout.hidden = true;
    document.body.append(this.readout);
    this.spacer.addEventListener('pointermove', (e) => this.#onGridMove(e));
    this.spacer.addEventListener('pointerleave', () => { this.readout.hidden = true; });
    this.selection = new PageSelection({
      window: this,
      pages: this.spacer,
      enabled: () => Boolean(this.layout) && !this.inspecting && !this.picking && this.lastPointerType !== 'touch',
      hideTestPrint: () => Boolean(this.renderer?.hideTestPrint),
      spot: (target, clientX, clientY) => this.#spotAt({ target, clientX, clientY }),
      sideOf: (row, side) => this.#shownSide(row, side),
      scrollBy: (dx, dy) => {
        this.scrollLeft += dx;
        if (this.squeeze > 1) this.#scrollBy(dy);
        else this.scrollTop += dy;
      },
      selected: (text) => this.dispatchEvent(new CustomEvent('textselect', { detail: { text } })),
    });
    new ResizeObserver(() => this.#relayout()).observe(this);
    onLanguageChange(() => {
      for (const row of this.rows.values()) this.#labels(row);
    });
  }

  /**
   * Shows a new set of rows, replacing the old ones.
   * @param {{kind: 'page'|'sheet', count: number, pageCount: number,
   *   load: (index: number) => Promise<object>}} source Rows: pages (data `{model}`) or sheets
   *   (data `{sheet, front, back, single}`), the page count for labels, and the loader of a row;
   *   `frontOnly` for sheets when no back holds a page (one column).
   * @param {number} [index] Row to show at the top.
   * @returns {Promise<void>} Resolves when the layout is set up (rows draw afterwards).
   */
  async setSource(source, index = 0) {
    const token = ++this.sourceToken;
    for (const row of this.rows.values()) this.#release(row);
    this.rows.clear();
    this.data.clear();
    this.highlight = null;
    this.selection?.clear();
    this.source = source;
    this.layout = null;
    if (!source.count) return;
    const first = await this.#load(0);
    if (token !== this.sourceToken) return;
    const sheet = source.kind === 'sheet';
    const twoSides = sheet && !source.frontOnly;
    this.layout = new ScrollLayout({
      count: source.count,
      estimate: sizeOfData(first),
      columns: twoSides ? 2 : 1,
      columnGap: twoSides ? COLUMN_GAP : 0,
      extraHeight: sheet ? CAPTION : 0,
      gap: GAP,
      padding: PADDING,
    });
    this.#applyZoom();
    this.scrollToIndex(index);
    this.#emitZoom();
  }

  /**
   * Scrolls a row to the top of the window and makes it the current row.
   * @param {number} index Row index.
   * @returns {void}
   */
  scrollToIndex(index) {
    if (!this.layout) return;
    this.current = Math.min(this.layout.count - 1, Math.max(0, index));
    // The row stays current until the user scrolls, even if it cannot reach the top (last rows).
    this.pinned = true;
    this.#setScrollTop(this.layout.top(this.current) - PADDING);
    this.#update();
  }

  /**
   * Brings an item of a page into the window (a search hit): scrolls only when the item is not
   * already visible, then puts it a third down the window. Rows whose size is still estimated are
   * corrected as they load (the anchor keeps the position).
   * @param {number} index Row index of the page.
   * @param {number} page Page number.
   * @param {number} itemIndex Item index in the page's render model.
   * @returns {Promise<void>} Resolves when scrolled.
   */
  async revealItem(index, page, itemIndex) {
    if (!this.layout) return;
    let data;
    try {
      data = await this.#load(index);
    } catch {
      this.scrollToIndex(index);
      return;
    }
    if (!this.layout) return;
    const sides = this.#sideModels(data).map((s) => s.model);
    const model = data.model ?? sides.find((m) => m.pages?.includes(page));
    const item = model?.items[itemIndex + (model.firstItem?.[page] ?? 0)];
    if (!item || typeof item.y !== 'number') {
      this.scrollToIndex(index);
      return;
    }
    this.layout.setSize(index, sizeOfData(data));
    const y = this.layout.top(index) + item.y * this.layout.scale;
    const top = this.#viewTop();
    const margin = 40;
    this.current = index;
    this.pinned = true;
    if (y < top + margin || y > top + this.clientHeight - margin) this.#setScrollTop(y - this.clientHeight / 3);
    this.#update();
  }

  /**
   * Sets the zoom: a factor (0.25–4) or 'fitPage' / 'fitWidth' (both measured on the first row).
   * @param {number|'fitPage'|'fitWidth'} value Zoom.
   * @returns {Promise<void>} Resolves when laid out (rows redraw afterwards).
   */
  async setZoom(value) {
    if (value === 'fitPage' || value === 'fitWidth') this.zoomMode = value;
    else {
      this.zoomMode = 'percent';
      this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
    }
    if (this.layout) {
      const anchor = this.#anchor();
      this.#applyZoom();
      this.#restore(anchor);
      this.#update();
    }
    this.#emitZoom();
  }

  /**
   * Highlights items on one page (structure view links, search hits); replaces the previous
   * highlight. Works on page rows and on sheets: on a sheet side the page's item indexes are
   * moved by where the page's items start (`firstItem` of the sheet render model).
   * @param {number} page Page number.
   * @param {Set<number>|null} rows Source field rows to highlight.
   * @param {Map<number, [number, number, boolean][]>|null} [runs] Item index in the page's render
   *   model → character ranges to highlight (search hits are set with setSearch).
   * @param {string|null} [fileId] File the rows belong to (the document).
   * @returns {void}
   */
  setHighlight(page, rows, runs = null, fileId = null) {
    this.highlight = rows || runs ? { page, rows, runs, fileId } : null;
    this.redraw();
  }

  /**
   * Removes the search hit and keeps marked fields (structure view links).
   * @returns {void}
   */
  clearSearchHit() {
    this.setSearch(null);
  }

  /**
   * Sets the search hits to mark on every page drawn.
   * @param {{marks: (page: number) => (import('../../lib/search/search-index.js').Mark[]|null),
   *   current: {page: number, itemIndex: number, charStart: number, charEnd: number}|null}|null} search
   *   Occurrences per page (null = not known yet) and the current hit; null for none.
   * @returns {void}
   */
  setSearch(search) {
    this.search = search;
    this.redraw();
  }

  /**
   * The search occurrences of one page as glyph run ranges (true in the third place: current hit).
   * @param {number} page Page number.
   * @returns {[number, [number, number, boolean]][]} Item index and range.
   */
  #searchRuns(page) {
    const s = this.search;
    if (!s) return [];
    const cur = s.current?.page === page ? s.current : null;
    const isCurrent = (m) => Boolean(cur) && m.itemIndex === cur.itemIndex && m.charStart === cur.charStart;
    // An occurrence can go on in the next runs (`more`): a word split by a color change.
    const out = (s.marks(page) ?? []).flatMap((m) => [m, ...(m.more ?? [])].map((r) => [r.itemIndex, [r.charStart, r.charEnd, isCurrent(m)]]));
    if (cur && !out.some(([, r]) => r[2])) out.push([cur.itemIndex, [cur.charStart, cur.charEnd, true]]);
    return out;
  }

  /**
   * Removes the marked fields (structure view links) and keeps search hits.
   * @returns {void}
   */
  clearMarkedFields() {
    if (!this.highlight?.rows) return;
    this.highlight = this.highlight.runs ? { ...this.highlight, rows: null } : null;
    this.redraw();
  }

  /**
   * Returns the highlight to draw on one side model, or null.
   * @param {object} model Render model of a page (with `pageNumber` known from the row) or of a
   *   sheet side (with `pages` and `firstItem`).
   * @param {number|null} pageNumber Page of a page row, null for sheet sides.
   * @returns {{rows: Set<number>|null, runs: Map<number, [number, number, boolean][]>|null}|null} Highlight.
   */
  #highlightFor(model, pageNumber) {
    const h = this.highlight;
    const pages = pageNumber !== null ? [pageNumber] : (model.pages ?? []);
    const runs = new Map();
    const add = (i, range) => { if (!runs.has(i)) runs.set(i, []); runs.get(i).push(range); };
    let rows = null;
    let fileId = null;
    for (const p of pages) {
      const shift = pageNumber !== null ? 0 : (model.firstItem?.[p] ?? 0);
      if (h?.page === p) {
        rows = h.rows;
        fileId = h.fileId;
        for (const [i, ranges] of h.runs ?? []) for (const range of ranges) add(i + shift, range);
      }
      for (const [i, range] of this.#searchRuns(p)) add(i + shift, range);
    }
    if (!rows && !runs.size) return null;
    return { rows, runs: runs.size ? runs : null, fileId };
  }

  /**
   * Draws the shown rows again (test print switched, highlight changed); loaded data is kept.
   * @returns {void}
   */
  redraw() {
    this.generation++;
    this.#update();
  }

  /** Sends the effective zoom to the zoom controls. */
  #emitZoom() {
    this.dispatchEvent(new CustomEvent('zoomchange', { detail: { zoom: this.effectiveZoom, mode: this.zoomMode } }));
  }

  /** Computes the zoom for the current mode and sets the layout scale. */
  #applyZoom() {
    const fit = this.layout.fitZoom(this.zoomMode, Math.max(this.clientWidth - 2 * PADDING, 50),
      Math.max(this.clientHeight - 2 * PADDING, 50), BASE_SCALE);
    const zoom = this.zoomMode === 'percent' ? this.zoom : fit;
    this.effectiveZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
    this.layout.setScale(BASE_SCALE * this.effectiveZoom);
  }

  /**
   * Describes the spot at the top of the window.
   * @returns {{index: number, fraction: number}} Anchor.
   */
  #anchor() {
    return this.layout.anchor(this.#viewTop() + PADDING);
  }

  /**
   * The position of the window in the layout (pixels from its top). Equal to scrollTop, unless
   * the layout is taller than MAX_SCROLL (mass output, T230): browsers cap the height of an
   * element at about 33 million pixels, so the scroll area is then MAX_SCROLL high and stands for
   * the whole layout; scrollTop is the layout position divided by `squeeze`, and the exact
   * position is kept in `virtualTop`.
   * @returns {number} Pixels.
   */
  #viewTop() {
    return this.squeeze > 1 ? this.virtualTop : this.scrollTop;
  }

  /**
   * Scrolls the squeezed scroll area by pixels of the layout (mouse wheel, keys), as if it were
   * not squeezed; the user's own scrolling (unpins the current row).
   * @param {number} delta Pixels.
   * @returns {void}
   */
  #scrollBy(delta) {
    this.pinned = false;
    this.#setScrollTop(this.virtualTop + delta);
    this.#updateCurrent();
    this.#update();
  }

  /**
   * Mouse wheel in a squeezed scroll area: native scrolling would move `squeeze` times too far.
   * @param {WheelEvent} e Event.
   * @returns {void}
   */
  #onWheel(e) {
    if (!(this.squeeze > 1) || e.ctrlKey || !e.deltaY) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? this.clientHeight : 1;
    this.#scrollBy(e.deltaY * unit);
  }

  /**
   * Scrolling keys in a squeezed scroll area (see #onWheel).
   * @param {KeyboardEvent} e Event.
   * @returns {void}
   */
  #onKey(e) {
    if (!(this.squeeze > 1) || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    // Page Up/Down go to the previous/next page (document-view.js); Home/End are left native.
    const page = this.clientHeight * 0.9;
    const delta = { ArrowDown: 40, ArrowUp: -40, ' ': e.shiftKey ? -page : page }[e.key];
    if (delta === undefined) return;
    e.preventDefault();
    this.#scrollBy(delta);
  }

  /**
   * Scrolls back to an anchored spot after the layout changed.
   * @param {{index: number, fraction: number}} anchor Anchor from `#anchor()`.
   * @returns {void}
   */
  #restore(anchor) {
    this.#setScrollTop(this.layout.positionOf(anchor) - PADDING);
  }

  /**
   * Scrolls without treating it as the user's scrolling (a pinned row stays current).
   * @param {number} top Scroll position in pixels.
   * @returns {void}
   */
  #setScrollTop(top) {
    this.#sizeSpacer();
    if (this.squeeze > 1) {
      this.virtualTop = Math.max(0, Math.min(top, this.layout.extent().height - this.clientHeight));
      this.scrollTop = this.virtualTop / this.squeeze;
    } else {
      this.scrollTop = Math.max(0, top);
    }
    this.expectedTop = this.scrollTop;
  }

  /** Sizes the scroll area to all rows (at most MAX_SCROLL high, see #viewTop). */
  #sizeSpacer() {
    const { width, height } = this.layout.extent();
    const view = this.clientHeight || 600;
    const squeezed = height > MAX_SCROLL;
    const before = this.#viewTop();
    this.squeeze = squeezed ? Math.max(1, (height - view) / (MAX_SCROLL - view)) : 1;
    if (squeezed && this.virtualTop === undefined) this.virtualTop = before;
    if (!squeezed) this.virtualTop = undefined;
    this.spacer.style.height = `${squeezed ? MAX_SCROLL : height}px`;
    this.spacer.style.width = `${Math.max(width, this.clientWidth)}px`;
  }

  /** Lays out again after the window size changed (fit modes follow the size). */
  #relayout() {
    if (!this.layout) return;
    const anchor = this.#anchor();
    if (this.zoomMode !== 'percent') this.#applyZoom();
    this.#restore(anchor);
    this.#update();
    if (this.zoomMode !== 'percent') this.#emitZoom();
  }

  /** Follows the user's scrolling: current row and the rows to show. */
  #onScroll() {
    if (!this.layout) return;
    if (Math.abs(this.scrollTop - this.expectedTop) > 0.5) {
      this.expectedTop = NaN;
      this.pinned = false;
      // Scroll bar or touch in a squeezed area: the bar's position stands for the layout position.
      if (this.squeeze > 1) this.virtualTop = this.scrollTop * this.squeeze;
    }
    if (!this.pinned) this.#updateCurrent();
    if (!this.frame) {
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.#update();
      });
    }
  }

  /**
   * Makes the row in the middle of the window current (the first row at the top of the scroll
   * area, the last row at its bottom).
   * @returns {void}
   */
  #updateCurrent() {
    const { layout } = this;
    const max = layout.extent().height - this.clientHeight;
    const top = this.#viewTop();
    let index;
    if (top <= 0) index = 0;
    else if (max > 0 && top >= max - 1) index = layout.count - 1;
    else index = layout.indexAt(top + this.clientHeight / 2);
    if (index === this.current) return;
    this.current = index;
    this.dispatchEvent(new CustomEvent('currentchange', { detail: { index } }));
  }

  /** Creates and places the rows near the window, drops the others, and starts drawing. */
  #update() {
    if (!this.layout) return;
    this.#sizeSpacer();
    const top = this.#viewTop();
    const height = this.clientHeight || 600;
    const keep = this.layout.range(top - height, top + 2 * height);
    for (const [index, row] of this.rows) {
      if (index < keep.first || index > keep.last) {
        this.#release(row);
        this.rows.delete(index);
      }
    }
    for (let index = keep.first; index <= keep.last; index++) {
      let row = this.rows.get(index);
      if (!row) {
        row = this.#createRow(index);
        this.rows.set(index, row);
      }
      this.#place(row);
    }
    this.#pump();
  }

  /**
   * Shows or hides the millimetre grid over the pages.
   * @param {boolean} on Grid shown.
   * @returns {void}
   */
  setGrid(on) {
    this.grid = on;
    this.classList.toggle('with-grid', on);
    for (const row of this.rows.values()) this.#place(row);
    if (!on && this.readout) this.readout.hidden = true;
  }

  /**
   * Puts the grid of the current size on a page or sheet side, or removes it when the grid is off.
   * Built again only when the size changed.
   * @param {{frame: HTMLElement, grid?: SVGSVGElement, gridKey?: string}} side Side of a row.
   * @param {number} width Width in page units.
   * @param {number} height Height in page units.
   * @returns {void}
   */
  #gridOn(side, width, height) {
    if (!this.grid) {
      side.grid?.remove();
      side.grid = null;
      side.gridKey = null;
      return;
    }
    const { scale } = this.layout;
    const key = `${width}|${height}|${scale}`;
    if (side.gridKey !== key || !side.grid) {
      side.grid?.remove();
      side.grid = mmGrid(width * scale, height * scale, UNITS_PER_MM * scale);
      side.gridKey = key;
    }
    if (side.grid.parentNode !== side.frame) side.frame.append(side.grid);
  }

  /**
   * While the grid is on, shows the pointer position on a page in millimetres from the top left
   * corner of the page or sheet side (not while Inspect or the color picker has its own tooltip).
   * @param {PointerEvent} e Move.
   * @returns {void}
   */
  #onGridMove(e) {
    if (!this.grid || this.inspecting || this.picking || e.pointerType === 'touch') {
      this.readout.hidden = true;
      return;
    }
    const frame = e.target.closest?.('.page-frame');
    if (!frame || !this.layout) {
      this.readout.hidden = true;
      return;
    }
    const r = frame.getBoundingClientRect();
    const mm = (px) => Math.round((px / this.layout.scale / UNITS_PER_MM) * 10) / 10;
    this.readout.textContent = t('grid.position', { x: mm(e.clientX - r.left), y: mm(e.clientY - r.top) });
    this.readout.style.left = `${e.clientX + 14}px`;
    this.readout.style.top = `${e.clientY + 16}px`;
    this.readout.hidden = false;
  }

  /**
   * Turns inspect mode on or off (the outline and hover are cleared when off).
   * @param {boolean} on True to inspect.
   * @returns {void}
   */
  setInspecting(on) {
    if (on && this.picking) this.setPicking(false);
    this.inspecting = on;
    if (on) this.clearSelection();
    this.classList.toggle('inspecting', on);
    if (!on) this.#clearInspect();
  }

  /**
   * Turns pick mode (the color picker) on or off; it ends Inspect, and Inspect ends it.
   * @param {boolean} on True to pick colors.
   * @returns {void}
   */
  setPicking(on) {
    if (on && this.inspecting) this.setInspecting(false);
    this.picking = on;
    if (on) this.clearSelection();
    this.classList.toggle('picking', on);
    if (!on) this.#clearInspect();
  }

  /**
   * What lies at a point of the window, for the color picker: the side's model, the point in its
   * page units, every item there (the likeliest first) and the page canvas with the point on it.
   * @param {number} clientX Window x.
   * @param {number} clientY Window y.
   * @returns {{frame: HTMLElement, model: object, x: number, y: number, scale: number, tumble: boolean,
   *   items: object[], canvas: HTMLCanvasElement|null, cx: number, cy: number}|null} Spot, or null
   *   beside the pages (cx/cy: canvas pixel of the point; the canvas holds the side unturned).
   */
  pickSpot(clientX, clientY) {
    const hit = this.#inspectAt({ target: document.elementFromPoint(clientX, clientY), clientX, clientY });
    if (!hit) return null;
    const canvases = hit.frame.querySelectorAll('canvas.page-canvas');
    const canvas = canvases[canvases.length - 1] ?? null;
    const items = hitAll(hit.model, hit.x, hit.y, { tolerance: HIT_SLACK / hit.scale, hideTestPrint: this.renderer?.hideTestPrint })
      .map((i) => hit.model.items[i]);
    return {
      frame: hit.frame, model: hit.model, x: hit.x, y: hit.y, scale: hit.scale, tumble: hit.tumble, items, canvas,
      cx: canvas ? Math.floor((hit.x / hit.model.widthUnits) * canvas.width) : 0,
      cy: canvas ? Math.floor((hit.y / hit.model.heightUnits) * canvas.height) : 0,
    };
  }

  /**
   * Outlines an item of a spot (the color picker's current element), or removes the outline.
   * @param {object|null} spot Spot from pickSpot.
   * @param {object|null} item Item, or null.
   * @returns {void}
   */
  outlineItem(spot, item) {
    if (!spot) this.outlineEl?.remove();
    else this.#outline({ ...spot, item });
  }

  /**
   * Finds what lies under the pointer: the side's model, the point in its page units, the item
   * and the page there.
   * @param {PointerEvent|MouseEvent} e Pointer event.
   * @returns {{frame: HTMLElement, model: object, x: number, y: number, scale: number, tumble: boolean,
   *   index: number, item: object|null, area: object|null}|null} Hit, or null outside the pages
   *   (scale: screen pixels per page unit).
   */
  #inspectAt(e) {
    const spot = this.#spotAt(e);
    if (!spot) return null;
    const { model, x, y, scale } = spot;
    const index = hitTest(model, x, y, { tolerance: HIT_SLACK / scale, hideTestPrint: this.renderer?.hideTestPrint });
    return { ...spot, index, item: index >= 0 ? model.items[index] : null };
  }

  /**
   * Finds the page under the pointer and the point in its page units.
   * @param {{target: Element, clientX: number, clientY: number}} e Pointer event or its place.
   * @returns {{row: number, side: number, frame: HTMLElement, model: object, x: number, y: number,
   *   scale: number, tumble: boolean, area: object|null}|null} Spot, or null outside the pages.
   */
  #spotAt(e) {
    const frame = e.target.closest?.('.page-frame');
    const rowEl = frame?.closest('.scroll-row');
    if (!frame || !rowEl || !this.layout) return null;
    const row = this.rows.get(Number(rowEl.dataset.row));
    if (!row?.data) return null;
    const side = this.#sideModels(row.data)[Number(frame.dataset.side)];
    if (!side || side.absent) return null;
    const { model } = side;
    const box = frame.getBoundingClientRect();
    const scale = box.width / model.widthUnits;
    let x = (e.clientX - box.left) / scale;
    let y = (e.clientY - box.top) / scale;
    // A tumbled back side is drawn turned by 180°.
    if (side.tumble) {
      x = model.widthUnits - x;
      y = model.heightUnits - y;
    }
    return { row: row.index, side: Number(frame.dataset.side), frame, model, x, y, scale, tumble: Boolean(side.tumble), area: pageAt(model, x, y) };
  }

  /**
   * Returns a page or sheet side if its row is loaded and shown.
   * @param {number} index Row index.
   * @param {number} sideIndex Side index.
   * @returns {{frame: HTMLElement, model: object, tumble: boolean}|null} Side, or null.
   */
  #shownSide(index, sideIndex) {
    const row = this.rows.get(index);
    const side = row?.data ? this.#sideModels(row.data)[sideIndex] : null;
    return side && !side.absent ? { frame: row.sides[sideIndex].frame, model: side.model, tumble: Boolean(side.tumble) } : null;
  }

  /**
   * The selected text (FR-102).
   * @returns {string} Text, '' without a selection.
   */
  get selectedText() {
    return this.selection?.text ?? '';
  }

  /**
   * Ends the text selection.
   * @returns {void}
   */
  clearSelection() {
    this.selection?.clear();
  }

  /**
   * Selects the whole text of a page (FR-102).
   * @param {number} index Row index of the page.
   * @param {number} page Page number.
   * @returns {Promise<void>} Resolves when selected.
   */
  async selectPage(index, page) {
    const token = this.sourceToken;
    let data;
    try {
      data = await this.#load(index);
    } catch {
      return; // a page that cannot be read has no text
    }
    if (token !== this.sourceToken) return;
    for (const [side, { model }] of this.#sideModels(data).entries()) {
      const area = model.pageAreas?.find((a) => a.pageNumber === page);
      if (area) {
        this.selection.selectPage({ row: index, side, model, area });
        return;
      }
    }
  }

  /**
   * Outlines the item under the pointer and reports it.
   * @param {PointerEvent} e Pointer event.
   * @returns {void}
   */
  #onInspectMove(e) {
    if (this.picking) {
      this.dispatchEvent(new CustomEvent('pickmove', { detail: { clientX: e.clientX, clientY: e.clientY, pointerType: e.pointerType || 'mouse' } }));
      return;
    }
    if (!this.inspecting) return;
    const hit = this.#inspectAt(e);
    if (!hit) {
      this.#clearInspect();
      return;
    }
    this.#outline(hit);
    this.dispatchEvent(new CustomEvent('inspecthover', {
      detail: { item: hit.item, x: hit.x, y: hit.y, area: hit.area, clientX: e.clientX, clientY: e.clientY },
    }));
  }

  /**
   * Reports a click on an item while inspecting, or on empty paper (`blankclick`).
   * @param {MouseEvent} e Click event.
   * @returns {void}
   */
  #onInspectClick(e) {
    if (this.picking) {
      e.preventDefault();
      this.dispatchEvent(new CustomEvent('pickclick', {
        detail: { clientX: e.clientX, clientY: e.clientY, pointerType: e.pointerType || this.lastPointerType || 'mouse', altKey: e.altKey },
      }));
      return;
    }
    if (!this.inspecting && this.selection.dragged) return; // the end of a text selection
    const hit = this.#inspectAt(e);
    if (!hit?.item) {
      // A click on empty paper (or beside the pages) ends a field marking and Inspect.
      if (this.inspecting || this.highlight?.rows) this.dispatchEvent(new CustomEvent('blankclick'));
      return;
    }
    if (!this.inspecting) return;
    e.preventDefault();
    this.dispatchEvent(new CustomEvent('inspectselect', { detail: { item: hit.item, area: hit.area } }));
  }

  /**
   * Draws the outline of the hit item over its page (or removes it over empty paper).
   * @param {{frame: HTMLElement, model: object, scale: number, tumble: boolean, item: object|null}} hit Hit.
   * @returns {void}
   */
  #outline(hit) {
    const box = hit.item ? itemBox(hit.item) : null;
    if (!box) {
      this.outlineEl?.remove();
      return;
    }
    if (!this.outlineEl) {
      this.outlineEl = document.createElement('div');
      this.outlineEl.className = 'inspect-outline';
      this.outlineEl.setAttribute('aria-hidden', 'true');
    }
    if (this.outlineEl.parentElement !== hit.frame) hit.frame.append(this.outlineEl);
    const { scale, model } = hit;
    const x = hit.tumble ? model.widthUnits - box.x - box.width : box.x;
    const y = hit.tumble ? model.heightUnits - box.y - box.height : box.y;
    Object.assign(this.outlineEl.style, {
      left: `${x * scale}px`, top: `${y * scale}px`, width: `${Math.max(box.width * scale, 2)}px`, height: `${Math.max(box.height * scale, 2)}px`,
    });
  }

  /**
   * A double click on text in edit mode: tells which glyph run and character it hit (`textedit`).
   * @param {MouseEvent} e Event.
   * @returns {void}
   */
  #onTextEdit(e) {
    if (!this.editingText || this.inspecting || this.picking) return;
    const hit = this.#inspectAt(e);
    if (hit?.item?.type !== 'glyphRun') return;
    const { item } = hit;
    // Distance along the run's inline direction (rotation clockwise, y down).
    const r = ((item.rotation ?? 0) * Math.PI) / 180;
    const u = (hit.x - item.x) * Math.cos(r) + (hit.y - item.y) * Math.sin(r);
    let charIndex = 0;
    item.dx?.forEach((d, k) => { if (d <= u) charIndex = k; });
    this.dispatchEvent(new CustomEvent('textedit', { detail: { hit, item, charIndex } }));
  }

  /**
   * A glyph run of a shown page as a double click on it would give it (`textedit`), for editing
   * by keyboard.
   * @param {number} index Row index.
   * @param {number} page Page number.
   * @param {number} itemIndex Item index on the page (as the search gives it).
   * @param {number} charIndex Character in the run.
   * @returns {{hit: object, item: object, charIndex: number}|null} Detail, or null if the row is
   *   not shown or the item is no glyph run.
   */
  textAt(index, page, itemIndex, charIndex) {
    const row = this.rows.get(index);
    if (!row?.data) return null;
    const sides = this.#sideModels(row.data);
    const sideIndex = sides.findIndex((s) => s && !s.absent && (!s.model.pages || s.model.pages.includes(page)));
    const side = sideIndex >= 0 ? sides[sideIndex] : null;
    const frame = row.sides[sideIndex]?.frame;
    if (!side || !frame) return null;
    const { model } = side;
    const item = model.items[itemIndex + (model.firstItem?.[page] ?? 0)];
    if (item?.type !== 'glyphRun') return null;
    const scale = frame.getBoundingClientRect().width / model.widthUnits;
    return { hit: { row: index, side: sideIndex, frame, model, scale, tumble: Boolean(side.tumble), item, area: { pageNumber: page } }, item, charIndex };
  }

  /**
   * Opens an input over text of a page (US6): Enter confirms, Escape or leaving cancels.
   * @param {{frame: HTMLElement, model: object, scale: number, tumble: boolean}} hit Where (from `textedit`).
   * @param {{x: number, y: number, width: number, height: number}} box The text's box in page units.
   * @param {string} text Text to start with.
   * @param {(value: string) => Promise<boolean>} commit Called with the new text; true closes the input.
   * @param {HTMLElement|null} [returnTo] Element that gets the focus back when the input closes
   *   (opened by keyboard).
   * @returns {HTMLInputElement} The input.
   */
  openTextInput(hit, box, text, commit, returnTo = null) {
    this.closeTextInput();
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'text-edit-input';
    input.value = text;
    input.spellcheck = false;
    input.dataset.i18nAttr = 'aria-label:textEdit.input';
    input.setAttribute('aria-label', t('textEdit.input'));
    const { scale, model } = hit;
    const x = hit.tumble ? model.widthUnits - box.x - box.width : box.x;
    const y = hit.tumble ? model.heightUnits - box.y - box.height : box.y;
    Object.assign(input.style, {
      left: `${x * scale - 3}px`, top: `${y * scale - 3}px`,
      minWidth: `${Math.max(box.width * scale + 6, 60)}px`, height: `${Math.max(box.height * scale + 6, 22)}px`,
      fontSize: `${Math.max(Math.min(box.height * scale * 0.75, 28), 12)}px`,
    });
    input.style.width = `${Math.max(box.width * scale + 6, 60, (text.length + 2) * 0.62 * parseFloat(input.style.fontSize))}px`;
    let busy = false;
    input.addEventListener('keydown', async (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        this.closeTextInput();
      } else if (e.key === 'Enter' && !busy) {
        e.preventDefault();
        busy = true;
        const done = await commit(input.value);
        busy = false;
        if (done) this.closeTextInput();
        else input.focus();
      }
    });
    input.addEventListener('input', () => {
      input.style.width = `${Math.max(parseFloat(input.style.minWidth), (input.value.length + 2) * 0.62 * parseFloat(input.style.fontSize))}px`;
    });
    // Clicks in the input must not reach the page (selection, Inspect).
    for (const type of ['mousedown', 'click', 'dblclick']) input.addEventListener(type, (e) => e.stopPropagation());
    input.addEventListener('blur', () => { if (!busy) setTimeout(() => { if (this.textInput === input && document.activeElement !== input) this.closeTextInput(); }, 0); });
    hit.frame.append(input);
    this.textInput = input;
    this.textReturn = returnTo;
    this.selection.clear?.();
    input.focus();
    input.select();
    return input;
  }

  /** Closes the text input, if one is open. */
  closeTextInput() {
    const input = this.textInput;
    const back = this.textReturn;
    this.textInput = null;
    this.textReturn = null;
    const hadFocus = input && document.activeElement === input;
    input?.remove();
    // Opened by keyboard: back where it came from (not when the user clicked elsewhere).
    if (back?.isConnected && (hadFocus || document.activeElement === document.body)) back.focus();
  }

  /** Removes the outline and reports that the pointer left the pages. */
  #clearInspect() {
    this.outlineEl?.remove();
    this.dispatchEvent(new CustomEvent('inspectleave'));
  }

  /**
   * Creates the element of a row: one page, or the two sides of a sheet with captions.
   * @param {number} index Row index.
   * @returns {object} Row.
   */
  #createRow(index) {
    const el = document.createElement('div');
    el.className = 'scroll-row';
    const sheet = this.source.kind === 'sheet';
    const names = this.source.frontOnly ? ['front'] : ['front', 'back'];
    const sides = (sheet ? names : ['page']).map((side) => {
      const figure = document.createElement(sheet ? 'figure' : 'div');
      figure.className = sheet ? `sheet-side sheet-${side}` : 'page-side';
      const frame = document.createElement('div');
      frame.className = 'page-frame';
      frame.setAttribute('role', 'img');
      frame.dataset.side = String(sheet ? names.indexOf(side) : 0);
      figure.append(frame);
      let caption = null;
      if (sheet) {
        caption = document.createElement('figcaption');
        figure.append(caption);
      }
      el.append(figure);
      return { side, figure, frame, caption, canvas: null };
    });
    this.spacer.append(el);
    const row = { index, el, sides, drawn: null, data: null }; // data is set once loaded (#drawRow)
    el.dataset.row = String(index);
    this.#labels(row);
    return row;
  }

  /**
   * Positions a row and sizes its page frames at the current scale.
   * @param {object} row Row.
   * @returns {void}
   */
  #place(row) {
    const { layout } = this;
    // In a squeezed area rows sit relative to the window (see #viewTop).
    row.el.style.top = `${layout.top(row.index) - this.#viewTop() + this.scrollTop}px`;
    row.el.style.height = `${layout.rowHeight(row.index)}px`;
    const size = layout.sizeOf(row.index);
    const models = row.data ? this.#sideModels(row.data) : null;
    for (const [i, s] of row.sides.entries()) {
      const model = models?.[i].model;
      const width = model?.widthUnits ?? size.width;
      const height = model?.heightUnits ?? size.height;
      s.frame.style.width = `${width * layout.scale}px`;
      s.frame.style.height = `${height * layout.scale}px`;
      this.#gridOn(s, width, height);
    }
  }

  /**
   * Removes a row and frees its canvases.
   * @param {object} row Row.
   * @returns {void}
   */
  #release(row) {
    for (const s of row.sides) releaseCanvas(s.canvas);
    row.el.remove();
  }

  /**
   * Writes the accessible labels and captions of a row (also after a language change).
   * @param {object} row Row.
   * @returns {void}
   */
  #labels(row) {
    const { data } = row;
    const count = this.source.pageCount;
    if (this.source.kind === 'page') {
      const gone = this.removedPages?.has(row.index + 1);
      this.#markRemoved(row.sides[0], gone);
      row.sides[0].frame.setAttribute('aria-label', `${t('nav.pageLabel', { page: row.index + 1, count })}${gone ? ` (${t('thumbs.removed')})` : ''}`);
      return;
    }
    if (!data) return;
    for (const s of row.sides) {
      const pages = (s.side === 'front' ? data.front : data.back)?.pages ?? [];
      this.#markRemoved(s, pages.length > 0 && pages.every((p) => this.removedPages?.has(p)));
    }
    const { sheet, front, back, single } = data;
    for (const s of row.sides) {
      const model = s.side === 'front' ? front : back;
      const pages = (model?.pages ?? []).join(', ') || '–';
      const text = s.side === 'front'
        ? t(single ? 'sheet.simplex' : 'sheet.front', { pages })
        : (sheet.back ? t('sheet.back', { pages }) : t('sheet.noBack'));
      s.caption.textContent = text;
      s.frame.setAttribute('aria-label', text);
    }
  }

  /**
   * Marks a side as removed by pending changes (US4): dimmed, with a label.
   * @param {{figure: HTMLElement, frame: HTMLElement}} side Side.
   * @param {boolean} gone Removed.
   * @returns {void}
   */
  #markRemoved(side, gone) {
    side.figure.classList.toggle('removed', Boolean(gone));
    if (gone) side.frame.dataset.removedLabel = t('thumbs.removed');
    else delete side.frame.dataset.removedLabel;
  }

  /**
   * Shows which pages pending changes remove (US4, research E9: they stay in the sequence, marked).
   * @param {number[]} pages Page numbers.
   * @returns {void}
   */
  setRemovedPages(pages) {
    this.removedPages = new Set(pages);
    for (const row of this.rows.values()) this.#labels(row);
  }

  /**
   * Returns what each side of a row shows.
   * @param {object} data Row data.
   * @returns {{model: object, blank?: boolean, absent?: boolean, tumble?: boolean}[]} Sides.
   */
  #sideModels(data) {
    if (data.model) return [{ model: data.model }];
    const { sheet, front, back, single } = data;
    const ref = front ?? back;
    const empty = { widthUnits: ref.widthUnits, heightUnits: ref.heightUnits, items: [] };
    if (this.source.frontOnly) return [{ model: front ?? empty }];
    return [
      { model: front ?? empty },
      { model: back ?? empty, blank: !back || back.items.length === 0, absent: single || !hasBackPage(data), tumble: sheet.back?.orientation === 180 },
    ];
  }

  /**
   * Loads a row (shared while loading; the most recent rows are kept).
   * @param {number} index Row index.
   * @returns {Promise<object>} Row data.
   */
  #load(index) {
    let entry = this.data.get(index);
    if (entry) {
      this.data.delete(index);
    } else {
      const { source } = this;
      entry = source.load(index);
      entry.catch(() => {
        if (this.source === source && this.data.get(index) === entry) this.data.delete(index);
      });
    }
    this.data.set(index, entry);
    while (this.data.size > DATA_CACHE) this.data.delete(this.data.keys().next().value);
    return entry;
  }

  /**
   * Returns the drawing state the rows must match (scale and redraw generation).
   * @returns {string} Key.
   */
  #key() {
    return `${this.layout.scale}|${this.generation}`;
  }

  /**
   * Picks the next row to draw: rows in the window before the others, nearest to its middle first.
   * @returns {object|null} Row, or null when all are drawn.
   */
  #nextRow() {
    const key = this.#key();
    const top = this.#viewTop();
    const visible = this.layout.range(top, top + this.clientHeight);
    const middle = this.layout.indexAt(top + this.clientHeight / 2);
    let best = null;
    let bestRank = Infinity;
    for (const row of this.rows.values()) {
      if (row.drawn === key) continue;
      const inside = row.index >= visible.first && row.index <= visible.last;
      const rank = (inside ? 0 : 1e9) + Math.abs(row.index - middle);
      if (rank < bestRank) {
        best = row;
        bestRank = rank;
      }
    }
    return best;
  }

  /** Draws rows one after the other until all rows near the window are up to date. */
  async #pump() {
    if (this.pumping) return;
    this.pumping = true;
    try {
      for (let row = this.#nextRow(); row; row = this.layout ? this.#nextRow() : null) await this.#drawRow(row);
    } finally {
      this.pumping = false;
    }
  }

  /**
   * Loads and draws one row; the old canvases stay (stretched) until the new ones are ready.
   * @param {object} row Row.
   * @returns {Promise<void>} Resolves when drawn.
   */
  async #drawRow(row) {
    const key = this.#key();
    const token = this.sourceToken;
    let data;
    try {
      data = await this.#load(row.index);
    } catch {
      row.drawn = key; // a failing row stays empty; the diagnostics report the problem
      return;
    }
    if (token !== this.sourceToken) return;
    const anchor = this.#anchor();
    if (this.layout.setSize(row.index, sizeOfData(data))) {
      this.#restore(anchor);
      this.#update();
    }
    row.data = data;
    this.#labels(row);
    this.#place(row);
    const { scale } = this.layout;
    const pageNumber = this.source.kind === 'page' ? row.index + 1 : null;
    const canvases = [];
    for (const s of this.#sideModels(data)) {
      const highlight = this.#highlightFor(s.model, pageNumber);
      const canvas = document.createElement('canvas');
      canvas.className = 'page-canvas';
      canvases.push(canvas);
      try {
        await this.renderer.draw(canvas, s.model, {
          scale, pixelRatio: window.devicePixelRatio || 1, highlight: highlight?.rows, highlightFile: highlight?.fileId ?? null, highlightRuns: highlight?.runs,
        });
      } catch {
        // An item that cannot be drawn leaves the rest of the page; a failing page stays white.
      }
    }
    if (token !== this.sourceToken || this.rows.get(row.index) !== row) {
      canvases.forEach(releaseCanvas);
      return;
    }
    for (const [i, s] of this.#sideModels(data).entries()) {
      const side = row.sides[i];
      const canvas = canvases[i];
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.classList.toggle('tumble', Boolean(s.tumble));
      releaseCanvas(side.canvas);
      side.frame.replaceChildren(canvas);
      side.canvas = canvas;
      this.#gridOn(side, s.model.widthUnits, s.model.heightUnits);
      side.figure.classList.toggle('blank', Boolean(s.blank));
      side.figure.classList.toggle('absent', Boolean(s.absent));
    }
    if (this.selection.current?.row === row.index) this.selection.paint();
    row.drawn = key;
  }
}

customElements.define('page-scroller', PageScroller);
