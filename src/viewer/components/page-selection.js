/**
 * Text selection in the page view (FR-102): dragging with the mouse marks text of one page, a
 * double click marks a word, a triple click a line (dragging on goes word by word or line by
 * line), Shift+click extends the selection, a plain click ends it. Where the characters are and in
 * which order they are read comes from src/lib/render/text-selection.js.
 *
 * The marks are an SVG layer over the page canvas in page units, so they follow the zoom and no
 * page is drawn again while dragging. A selection stays on the page it began on; dragging past
 * the edge of the window scrolls. Fingers scroll the pages and do not select.
 */

import { textLayout, positionAt, wordAt, lineRange, textBetween, selectionAreas } from '../../lib/render/text-selection.js';

const SVG = 'http://www.w3.org/2000/svg';
/** Pointer travel in pixels before a pressed button becomes a drag. */
const DRAG_START = 3;
/** Distance from the window's edge in pixels from which dragging scrolls. */
const SCROLL_EDGE = 16;
/** Largest scroll step per animation frame in pixels. */
const SCROLL_STEP = 40;

/**
 * @typedef {object} PageSpot A point on a page shown by the scroller.
 * @property {number} row Row index.
 * @property {number} side Side index within the row.
 * @property {HTMLElement} frame Page frame.
 * @property {object} model Render model of the side.
 * @property {object|null} area Page area (N-up) the point lies on.
 * @property {number} x Page x in page units.
 * @property {number} y Page y.
 */

export class PageSelection {
  /**
   * Connects the selection to a page view.
   * @param {object} view What it needs from the page view.
   * @param {HTMLElement} view.window The scrolling element.
   * @param {HTMLElement} view.pages The element that holds the pages.
   * @param {() => boolean} view.enabled False while clicks have another meaning (Inspect, color picker).
   * @param {() => boolean} view.hideTestPrint Whether test print marks are hidden.
   * @param {(target: Element, clientX: number, clientY: number) => PageSpot|null} view.spot Finds the page under the pointer.
   * @param {(row: number, side: number) => {frame: HTMLElement, model: object, tumble: boolean}|null} view.sideOf A side shown now.
   * @param {(dx: number, dy: number) => void} view.scrollBy Scrolls by pixels.
   * @param {(text: string) => void} view.selected Told the text when a selection is made.
   */
  constructor(view) {
    this.view = view;
    /** The selection: row, side, layout, anchor range, position range; null for none. */
    this.current = null;
    /** True from a drag until the next press: its click must not count as a click on the page. */
    this.dragged = false;
    this.layouts = new WeakMap();
    this.onMove = (e) => this.#move(e);
    this.onUp = () => this.#end();
    view.pages.addEventListener('mousedown', (e) => this.#press(e));
    view.pages.addEventListener('mousemove', (e) => this.#cursor(e));
  }

  /**
   * The text layout of a page, built once per render model.
   * @param {object} model Render model.
   * @param {object|null} area Page area.
   * @returns {{cells: object[], lines: object[]}} Layout.
   */
  #layout(model, area) {
    const hideTestPrint = this.view.hideTestPrint();
    const key = `${model.pageAreas?.indexOf(area) ?? -1}|${hideTestPrint}`;
    if (!this.layouts.has(model)) this.layouts.set(model, new Map());
    const known = this.layouts.get(model);
    if (!known.has(key)) known.set(key, textLayout(model, { area, hideTestPrint }));
    return known.get(key);
  }

  /**
   * Finds the page whose text is meant at a point: where pages overlap on a sheet side, the one
   * drawn last that has text there.
   * @param {Element} target Element under the pointer.
   * @param {number} clientX Window x.
   * @param {number} clientY Window y.
   * @returns {(PageSpot & {layout: object, at: object|null})|null} Spot with the page's layout and
   *   the text position there; null beside the pages.
   */
  #textAt(target, clientX, clientY) {
    const spot = this.view.enabled() ? this.view.spot(target, clientX, clientY) : null;
    if (!spot) return null;
    const { model, x, y } = spot;
    const under = (model.pageAreas ?? []).filter((a) => x >= a.x && y >= a.y && x <= a.x + a.width && y <= a.y + a.height);
    const found = (under.length ? under.reverse() : [spot.area]).map((area) => {
      const layout = this.#layout(model, area);
      return { ...spot, area, layout, at: positionAt(layout, x, y) };
    });
    return found.find((f) => f.at?.inside) ?? found.find((f) => f.at) ?? found[0];
  }

  /**
   * Shows the text cursor over text.
   * @param {MouseEvent} e Event.
   * @returns {void}
   */
  #cursor(e) {
    if (this.drag) return;
    this.view.pages.classList.toggle('over-text', Boolean(this.#textAt(e.target, e.clientX, e.clientY)?.at?.inside));
  }

  /**
   * Mouse button pressed on a page: begins, extends or ends a selection.
   * @param {MouseEvent} e Event.
   * @returns {void}
   */
  #press(e) {
    if (e.button !== 0 || e.ctrlKey || !this.view.enabled()) return;
    this.dragged = false;
    const spot = this.#textAt(e.target, e.clientX, e.clientY);
    const layout = spot?.layout ?? null;
    if (e.shiftKey && this.current && spot?.row === this.current.row && spot.side === this.current.side) {
      this.#extend(spot.x, spot.y);
      this.#begin(e, true);
      return;
    }
    this.clear();
    const at = spot?.at;
    if (!at) return;
    const unit = at.inside && e.detail >= 2 ? (e.detail % 2 ? 'line' : 'word') : 'character';
    const anchor = unit === 'word' ? wordAt(layout, at.cell) : unit === 'line' ? lineRange(layout, at.cell) : [at.position, at.position];
    this.current = { row: spot.row, side: spot.side, layout, unit, anchor, from: anchor[0], to: anchor[1], rotation: at.rotation };
    this.paint();
    this.#begin(e, unit !== 'character');
  }

  /**
   * Follows the mouse until the button is released.
   * @param {MouseEvent} e Press event.
   * @param {boolean} active True when the press itself selected something.
   * @returns {void}
   */
  #begin(e, active) {
    // Marked text elsewhere in the window would otherwise be what Ctrl+C copies.
    window.getSelection()?.removeAllRanges();
    this.drag = { startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, active };
    this.dragged = active;
    document.addEventListener('mousemove', this.onMove);
    document.addEventListener('mouseup', this.onUp);
  }

  /**
   * Mouse moved with the button down.
   * @param {MouseEvent} e Event.
   * @returns {void}
   */
  #move(e) {
    const { drag } = this;
    if (!drag) return;
    if (!(e.buttons & 1)) { // released outside the browser window
      this.#end();
      return;
    }
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (!drag.active && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < DRAG_START) return;
    drag.active = true;
    this.dragged = true;
    this.#follow();
    if (!drag.frame) drag.frame = requestAnimationFrame(() => this.#autoScroll());
  }

  /** Extends the selection to where the mouse is. */
  #follow() {
    const { current, drag } = this;
    const side = current ? this.view.sideOf(current.row, current.side) : null;
    if (!side) return;
    const box = side.frame.getBoundingClientRect();
    const scale = box.width / side.model.widthUnits;
    let x = (drag.x - box.left) / scale;
    let y = (drag.y - box.top) / scale;
    if (side.tumble) {
      x = side.model.widthUnits - x;
      y = side.model.heightUnits - y;
    }
    this.#extend(x, y);
  }

  /** Scrolls while the mouse is held at or past the edge of the window. */
  #autoScroll() {
    const { drag } = this;
    if (!drag) return;
    drag.frame = 0;
    const box = this.view.window.getBoundingClientRect();
    const step = (at, low, high) => {
      const past = at < low + SCROLL_EDGE ? at - low - SCROLL_EDGE : Math.max(0, at - high + SCROLL_EDGE);
      return Math.max(-SCROLL_STEP, Math.min(SCROLL_STEP, past / 2));
    };
    const dx = step(drag.x, box.left, box.right);
    const dy = step(drag.y, box.top, box.bottom);
    if (!dx && !dy) return;
    this.view.scrollBy(dx, dy);
    this.#follow();
    drag.frame = requestAnimationFrame(() => this.#autoScroll());
  }

  /**
   * Extends the selection from its anchor to a point of its page.
   * @param {number} x Page x.
   * @param {number} y Page y.
   * @returns {void}
   */
  #extend(x, y) {
    const { current } = this;
    const { layout, unit, anchor, rotation } = current;
    const at = positionAt(layout, x, y, { rotation });
    if (!at) return;
    const [from, to] = unit === 'word' ? wordAt(layout, at.cell) : unit === 'line' ? lineRange(layout, at.cell) : [at.position, at.position];
    current.from = Math.min(anchor[0], from);
    current.to = Math.max(anchor[1], to);
    this.paint();
  }

  /** Mouse button released: the selection is made (or, without a drag, there is none). */
  #end() {
    document.removeEventListener('mousemove', this.onMove);
    document.removeEventListener('mouseup', this.onUp);
    if (this.drag?.frame) cancelAnimationFrame(this.drag.frame);
    this.drag = null;
    const { text } = this;
    if (text) this.view.selected(text);
  }

  /**
   * The selected text.
   * @returns {string} Text, '' without a selection.
   */
  get text() {
    const { current } = this;
    return current && current.to > current.from ? textBetween(current.layout, current.from, current.to) : '';
  }

  /**
   * Selects the whole text of a page.
   * @param {{row: number, side: number, model: object, area: object|null}} page Page.
   * @returns {void}
   */
  selectPage({ row, side, model, area }) {
    this.clear();
    const layout = this.#layout(model, area);
    if (!layout.cells.length) return;
    const all = [0, layout.cells.length];
    // Shift+click afterwards extends from the start of the page.
    this.current = { row, side, layout, unit: 'character', anchor: [0, 0], from: all[0], to: all[1], rotation: layout.lines[0].rotation };
    this.paint();
    if (this.text) this.view.selected(this.text);
  }

  /** Ends the selection. */
  clear() {
    if (this.drag) this.#end();
    this.current = null;
    this.layer?.remove();
  }

  /**
   * Draws the marks on the selection's page if it is shown (also after the page was drawn again).
   * @returns {void}
   */
  paint() {
    const { current } = this;
    const side = current && current.to > current.from ? this.view.sideOf(current.row, current.side) : null;
    if (!side) {
      this.layer?.remove();
      return;
    }
    if (!this.layer) {
      this.layer = document.createElementNS(SVG, 'svg');
      this.layer.setAttribute('class', 'text-selection');
      this.layer.setAttribute('preserveAspectRatio', 'none');
      this.layer.setAttribute('aria-hidden', 'true');
    }
    this.layer.setAttribute('viewBox', `0 0 ${side.model.widthUnits} ${side.model.heightUnits}`);
    this.layer.classList.toggle('tumble', side.tumble);
    this.layer.replaceChildren(...selectionAreas(current.layout, current.from, current.to).map((a) => {
      const rect = document.createElementNS(SVG, 'rect');
      for (const name of ['x', 'y', 'width', 'height']) rect.setAttribute(name, String(a[name]));
      if (a.rotation) rect.setAttribute('transform', `rotate(${a.rotation})`);
      return rect;
    }));
    if (this.layer.parentNode !== side.frame) side.frame.append(this.layer);
  }
}
