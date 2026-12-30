/**
 * <compare-pages>: the page pair on screen in AFP compare (specs/003-afp-compare), side by side
 * or laid over each other, with the changed areas framed. The pages are drawn at the zoom; the
 * frames and the overlay come from the comparison, so what is marked does not depend on the zoom.
 * Every page has a layer for the areas left out (compare-areas.js), which hears of new pages by
 * the event `layout`.
 */

import { t } from '../i18n/i18n.js';
import { wordMarks } from '../../lib/compare/labels.js';

/** Page units per CSS pixel at 100 %. */
const UNITS_PER_CSS = 1440 / 96;
/** Zoom steps in percent. */
export const ZOOM_STEPS = [25, 33, 50, 67, 75, 100, 125, 150, 200, 300, 400];
/** Space around and between the pages in CSS pixels. */
const GAP = 16;
/** Pixels of a drawn page at most; larger ones are drawn coarser. */
const MAX_PIXELS = 25e6;

export class ComparePages extends HTMLElement {
  /**
   * Connects the element.
   * @param {object} o Connections.
   * @param {import('../render/canvas-renderer.js').CanvasRenderer} o.renderer Page renderer.
   * @param {(side: 'left'|'right', page: number) => Promise<object>} o.model Fetches a render model.
   * @param {() => Promise<object>} o.overlay Fetches the overlay image of the shown pair.
   * @returns {void}
   */
  attach({ renderer, model, overlay }) {
    this.renderer = renderer;
    this.model = model;
    this.overlay = overlay;
    this.mode = 'side';
    this.zoom = null; // null: fit the width, else percent
    this.pair = null;
    this.token = 0;
    this.width = 0;
    this.tabIndex = 0;
    new ResizeObserver(() => {
      if (this.zoom === null && this.models && this.clientWidth && Math.abs(this.clientWidth - this.width) > 1) this.#layout();
    }).observe(this);
  }

  /**
   * Shows a page pair.
   * @param {{left: number, right: number}|null} pair Page numbers (0: no page), or null for none.
   * @returns {Promise<void>} Resolves when drawn or when something else is shown.
   */
  async show(pair) {
    const token = ++this.token;
    this.pair = pair;
    this.result = null;
    this.sheets = [];
    // Until the pages are loaded there is nothing to lay out: another size, zoom or mode waits for them.
    this.models = null;
    if (!pair) {
      this.replaceChildren();
      return;
    }
    const load = (side) => (pair[side] ? this.model(side, pair[side]).catch(() => null) : null);
    const [left, right] = await Promise.all([load('left'), load('right')]);
    if (token !== this.token) return;
    this.models = { left, right };
    this.scrollTop = 0;
    await this.#layout();
  }

  /**
   * Chooses side by side or overlay.
   * @param {'side'|'overlay'} mode Mode.
   * @returns {void}
   */
  setMode(mode) {
    this.mode = mode;
    if (this.models) this.#layout();
  }

  /**
   * Draws the overlay again after other settings; the page frame stays.
   * @returns {void}
   */
  refreshOverlay() {
    const sheet = this.sheets?.find((s) => s.side === 'overlay');
    if (sheet) this.#drawOverlay(sheet, ++this.token);
  }

  /**
   * Sets the zoom.
   * @param {number|null} zoom Percent, or null to fit the width.
   * @returns {void}
   */
  setZoom(zoom) {
    this.zoom = zoom;
    if (this.models) this.#layout();
  }

  /**
   * The zoom in effect.
   * @returns {number} Percent.
   */
  get percent() {
    return this.zoom ?? (this.scale ?? 1 / UNITS_PER_CSS) * UNITS_PER_CSS * 100;
  }

  /**
   * Shows the result of the comparison: frames around the changed areas.
   * @param {object|null} result Result of the pair (PairResult).
   * @param {number} [focus] Index of a word change to stress, −1 for none.
   * @returns {void}
   */
  mark(result, focus = -1) {
    this.result = result;
    this.focused = focus;
    for (const { side, marks } of this.sheets ?? []) {
      marks.replaceChildren();
      if (!result) continue;
      const frame = (box, className) => {
        const f = document.createElement('div');
        f.className = `compare-mark ${className}`;
        Object.assign(f.style, { left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` });
        marks.append(f);
        return f;
      };
      for (const box of result.boxes) frame(box, 'image');
      // Words are framed where the image does not show the change, or when chosen in the list.
      const sides = side === 'overlay' ? ['left', 'right'] : [side];
      wordMarks(result, sides).forEach((boxes, i) => {
        if (i === focus) for (const box of sides.flatMap((s) => result.words[i][s])) frame(box, 'focus');
        else for (const box of boxes) frame(box, 'words');
      });
    }
  }

  /**
   * Scrolls the first marked area, or the stressed word change, into view.
   * @returns {void}
   */
  scrollToMark() {
    const mark = this.querySelector('.compare-mark.focus') ?? this.querySelector('.compare-mark');
    mark?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }

  /**
   * Lays out and draws the pages for the mode and zoom.
   * @returns {Promise<void>} Resolves when drawn.
   */
  async #layout() {
    const token = ++this.token;
    const { left, right } = this.models;
    const sides = this.mode === 'side' ? ['left', 'right'] : ['overlay'];
    this.width = this.clientWidth;
    /** Size of the frame in page units. */
    const units = this.units = {
      width: Math.max(left?.widthUnits ?? 0, right?.widthUnits ?? 0, 1),
      height: Math.max(left?.heightUnits ?? 0, right?.heightUnits ?? 0, 1),
    };
    const room = Math.max(120, (this.width - GAP * (sides.length + 1)) / sides.length);
    this.scale = this.zoom === null ? room / units.width : this.zoom / 100 / UNITS_PER_CSS;
    const width = Math.round(units.width * this.scale);
    const height = Math.round(units.height * this.scale);
    this.sheets = sides.map((side) => this.#sheet(side, width, height));
    this.replaceChildren(...this.sheets.map((s) => s.element));
    this.mark(this.result, this.focused);
    this.dispatchEvent(new Event('zoomchange'));
    this.dispatchEvent(new Event('layout'));
    for (const sheet of this.sheets) {
      if (sheet.side === 'overlay') await this.#drawOverlay(sheet, token);
      else if (this.models[sheet.side]) await this.#drawPage(sheet, this.models[sheet.side], token);
      if (token !== this.token) return;
    }
  }

  /**
   * Builds the frame of a page.
   * @param {'left'|'right'|'overlay'} side Side.
   * @param {number} width Width in CSS pixels.
   * @param {number} height Height in CSS pixels.
   * @returns {{side: string, element: HTMLElement, canvas: HTMLCanvasElement, marks: HTMLElement, areas: HTMLElement}} Parts.
   */
  #sheet(side, width, height) {
    const page = this.pair[side];
    const element = document.createElement('figure');
    element.className = `compare-page ${side}`;
    const caption = document.createElement('figcaption');
    const label = side === 'overlay' ? t('compare.overlay') : `${t(`compare.${side}`)}: ${page ? t('compare.page', { page }) : t('compare.noPage')}`;
    caption.textContent = label;
    const sheet = document.createElement('div');
    sheet.className = 'compare-sheet';
    sheet.style.width = `${width}px`;
    sheet.style.height = `${height}px`;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', label);
    const marks = document.createElement('div');
    marks.className = 'compare-marks';
    marks.setAttribute('aria-hidden', 'true');
    const areas = document.createElement('div');
    areas.className = 'compare-areas-layer';
    sheet.append(canvas, marks, areas);
    if (side !== 'overlay' && !this.models[side]) {
      sheet.classList.add('missing');
      const note = document.createElement('p');
      note.textContent = page ? t('compare.state.failed') : t('compare.noPage');
      canvas.hidden = true;
      sheet.append(note);
    }
    element.append(caption, sheet);
    return { side, element, canvas, marks, areas };
  }

  /**
   * Draws a page at the zoom.
   * @param {{canvas: HTMLCanvasElement}} sheet Frame.
   * @param {object} model Render model.
   * @param {number} token Layout this belongs to.
   * @returns {Promise<void>} Resolves when drawn.
   */
  async #drawPage(sheet, model, token) {
    const area = model.widthUnits * model.heightUnits * this.scale ** 2;
    const pixelRatio = Math.min(devicePixelRatio || 1, Math.sqrt(MAX_PIXELS / Math.max(1, area)));
    if (token !== this.token) return;
    await this.renderer.draw(sheet.canvas, model, { scale: this.scale, pixelRatio });
  }

  /**
   * Shows the overlay image.
   * @param {{canvas: HTMLCanvasElement, element: HTMLElement}} sheet Frame.
   * @param {number} token Layout this belongs to.
   * @returns {Promise<void>} Resolves when shown.
   */
  async #drawOverlay(sheet, token) {
    sheet.element.setAttribute('aria-busy', 'true');
    const image = await this.overlay().catch(() => null);
    if (token !== this.token) return;
    sheet.element.removeAttribute('aria-busy');
    // Without an image the one of other settings must not stay.
    sheet.canvas.hidden = !image;
    sheet.element.querySelector('figcaption').textContent = t(image ? 'compare.overlay' : 'compare.state.failed');
    if (!image) return;
    sheet.canvas.width = image.width;
    sheet.canvas.height = image.height;
    sheet.canvas.style.width = '100%';
    sheet.canvas.style.height = '100%';
    sheet.canvas.getContext('2d').putImageData(new ImageData(image.overlay, image.width, image.height), 0, 0);
  }
}

customElements.define('compare-pages', ComparePages);
