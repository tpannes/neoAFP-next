/**
 * <thumbnail-strip>: small previews of all pages (FR-016). Only visible thumbnails are drawn,
 * at low priority, so the current page always comes first; the current page is highlighted and
 * clicking a thumbnail navigates to it. Before a file is open it shows four sample pages — a
 * letter, an invoice, a report with a chart and a form with a bar code — drawn in the theme's
 * colors and fading in one after the other, as a hint of what will appear here.
 *
 * Its toolbar (as tall as the view toolbar beside it, --view-header-height set by afp-viewer.js,
 * so the columns line up) chooses whether a row shows a page or a sheet — the sheets as printed
 * (formdef/sheets.js, the real duplex and N-up of the form definition), front and back side by
 * side, a back only where it carries a page. Clicking a sheet goes to its first page; the sheet
 * holding the current page is marked.
 *
 * The thumbnails zoom steplessly (as in neoPCL): the grip at the strip's right edge changes its
 * width, by dragging or with the arrow keys, and the thumbnails follow it at once (the drawn
 * pictures are stretched); when the drag ends they are drawn again at the new size. Both choices
 * are kept as preferences (thumbWidth: thumbnail width in CSS pixels, thumbMode).
 * In edit mode (US4, FR-030) every row gets a checkbox: ticked pages (Shift+click ticks a run of
 * them; a sheet ticks all its pages) are removed with the button in the toolbar. Pages that
 * pending changes remove are dimmed and labelled "removed" until the changes are saved or undone.
 *
 * Emits `navigate` (detail: { page }) and `removepages` (detail: { pages }).
 */

import './virtual-list.js';
import { t, onLanguageChange } from '../i18n/i18n.js';
import { icon, iconButton } from '../icons.js';
import { loadPrefs, savePrefs } from '../prefs.js';

/** Thumbnail width limits in CSS pixels; pages are drawn at this width. */
export const THUMB_WIDTH = Object.freeze({ min: 64, max: 320, initial: 120 });
/** Horizontal space in the strip besides the thumbnails (row margins and padding). */
const STRIP_CHROME = 48;
/** Gap between front and back in a sheet row. */
const SIDE_GAP = 8;
/** Share of the width each side gets in a sheet row (two sides side by side). */
const SIDE_SHARE = 0.62;

/**
 * Draws text lines of a sample page (120 × 160 units).
 * @param {number} x Left edge.
 * @param {number} y Top of the first line.
 * @param {number[]} widths Width of each line.
 * @param {number} [step] Distance between lines.
 * @returns {string} SVG markup.
 */
const lines = (x, y, widths, step = 6) => widths.map((w, i) => `<rect class="sk-ink" x="${x}" y="${y + i * step}" width="${w}" height="2.4" rx="1.2"/>`).join('');

/** Sample pages shown before a file is open (inner SVG, viewBox 0 0 120 160). */
const SAMPLE_PAGES = [
  // Letter: logo, sender line, address, date, body text, signature.
  `<circle class="sk-accent" cx="18" cy="18" r="6"/><rect class="sk-accent" x="27" y="15" width="26" height="3.4" rx="1.7"/>
   <rect class="sk-ink" x="27" y="20.5" width="18" height="2" rx="1"/>
   ${lines(12, 38, [40, 34, 30])}<rect class="sk-ink" x="84" y="38" width="24" height="2.4" rx="1.2"/>
   <rect class="sk-dark" x="12" y="62" width="48" height="3.2" rx="1.6"/>
   ${lines(12, 72, [96, 92, 96, 70])}${lines(12, 100, [96, 88, 60])}
   <path class="sk-stroke" d="M14 134c4-6 7-6 9 0s5 6 8-1 6-5 9 1"/><rect class="sk-ink" x="12" y="140" width="34" height="2" rx="1"/>`,
  // Invoice: header band, address, table with rows, total.
  `<rect class="sk-accent" x="0" y="0" width="120" height="22"/><rect class="sk-paper" x="12" y="8" width="30" height="4" rx="2"/>
   <rect class="sk-paper" x="84" y="9" width="24" height="3" rx="1.5" opacity=".7"/>
   ${lines(12, 32, [36, 30, 26])}
   <rect class="sk-soft" x="12" y="56" width="96" height="8" rx="1.5"/>
   ${[0, 1, 2, 3, 4].map((i) => `<rect class="sk-ink" x="15" y="${70 + i * 9}" width="${[46, 38, 50, 32, 42][i]}" height="2.4" rx="1.2"/><rect class="sk-ink" x="90" y="${70 + i * 9}" width="15" height="2.4" rx="1.2"/>`).join('')}
   <rect class="sk-rule" x="12" y="116" width="96" height="0.8"/>
   <rect class="sk-dark" x="66" y="122" width="16" height="3.2" rx="1.6"/><rect class="sk-accent" x="86" y="121" width="22" height="5" rx="2.5"/>
   ${lines(12, 142, [70, 54], 5)}`,
  // Report: title, text, bar chart, more text.
  `<rect class="sk-dark" x="12" y="14" width="58" height="4.4" rx="2.2"/><rect class="sk-ink" x="12" y="22" width="40" height="2.4" rx="1.2"/>
   ${lines(12, 34, [96, 90, 94])}
   <rect class="sk-soft" x="12" y="54" width="96" height="52" rx="3"/>
   ${[[20, 30], [34, 20], [48, 38], [62, 26], [76, 44], [90, 34]].map(([x, h], i) => `<rect class="${i % 2 ? 'sk-accent2' : 'sk-accent'}" x="${x}" y="${100 - h}" width="9" height="${h}" rx="1.5"/>`).join('')}
   <rect class="sk-rule" x="16" y="100" width="88" height="0.8"/>
   ${lines(12, 116, [96, 92, 96, 66])}`,
  // Form: title, labelled fields, check boxes, bar code.
  `<rect class="sk-dark" x="12" y="14" width="50" height="4.4" rx="2.2"/>
   ${[30, 48, 66].map((y) => `<rect class="sk-ink" x="12" y="${y}" width="22" height="2" rx="1"/><rect class="sk-field" x="12" y="${y + 4}" width="96" height="8" rx="1.5"/>`).join('')}
   ${[0, 1, 2].map((i) => `<rect class="sk-field" x="${12 + i * 34}" y="90" width="6" height="6" rx="1"/><rect class="sk-ink" x="${21 + i * 34}" y="92" width="18" height="2" rx="1"/>`).join('')}
   <path class="sk-check" d="M13.5 93l1.6 1.6 3-3.4"/>
   <g class="sk-bars">${[0, 3, 5, 9, 11, 12, 16, 18, 21, 24, 25, 29, 31, 34, 36, 37, 41, 44].map((x, i) => `<rect x="${12 + x * 1.3}" y="118" width="${i % 3 ? 0.9 : 1.8}" height="22"/>`).join('')}</g>
   ${lines(76, 120, [32, 24, 28], 6)}`,
];

export class ThumbnailStrip extends HTMLElement {
  /** Creates an empty strip; call `setDocument()`. */
  constructor() {
    super();
    this.page = 1;
    /** @type {Map<number, HTMLCanvasElement>} page → drawn thumbnail */
    this.cache = new Map();
    this.pending = new Set();
    /** Edit mode: rows have checkboxes. */
    this.editing = false;
    /** Ticked pages. @type {Set<number>} */
    this.marked = new Set();
    /** Pages pending changes remove. @type {Set<number>} */
    this.removed = new Set();
    /** Last item ticked or unticked (start of a Shift+click run). */
    this.lastMarked = null;
  }

  /** Builds the list. */
  connectedCallback() {
    if (this.list) return;
    this.className = 'thumbnail-strip';
    const prefs = loadPrefs();
    this.width = clampWidth(prefs.thumbWidth);
    this.mode = prefs.thumbMode;
    this.header = document.createElement('div');
    this.header.className = 'thumb-header';
    this.modeButtons = this.#group([['pages', 'page'], ['sheets', 'sheetSides']], 'thumbs.mode', (v) => this.#setMode(v));
    // Edit mode: removes the ticked pages.
    this.removeButton = iconButton('trash', 'thumbs.removePages', { iconOnly: true, className: 'thumb-remove' });
    this.removeButton.hidden = true;
    this.removeButton.addEventListener('click', () => {
      if (!this.marked.size) return;
      this.dispatchEvent(new CustomEvent('removepages', { detail: { pages: [...this.marked].sort((a, b) => a - b) } }));
    });
    this.header.append(this.modeButtons.box, this.removeButton);
    // The grip at the right edge: drag (or arrow keys) to zoom the thumbnails steplessly.
    this.grip = document.createElement('div');
    this.grip.className = 'thumb-resizer';
    this.grip.setAttribute('role', 'separator');
    this.grip.setAttribute('aria-orientation', 'vertical');
    this.grip.tabIndex = 0;
    this.grip.setAttribute('aria-valuemin', String(THUMB_WIDTH.min));
    this.grip.setAttribute('aria-valuemax', String(THUMB_WIDTH.max));
    this.#enableResize();
    onLanguageChange(() => this.#labelButtons());
    this.list = document.createElement('virtual-list');
    this.list.setAttribute('data-i18n-attr', 'aria-label:thumbs.label');
    this.list.setAttribute('aria-label', t('thumbs.label'));
    this.list.renderRow = (page, el) => this.#renderRow(page, el);
    this.list.addEventListener('select', (e) => {
      // A sheet row goes to the sheet's first page.
      const page = this.mode === 'sheets' && this.layout ? this.layout.firstPage[e.detail.item - 1] : e.detail.item;
      this.dispatchEvent(new CustomEvent('navigate', { detail: { page } }));
    });
    // Before a file is open: sample pages that hint at what will appear here.
    this.hint = document.createElement('div');
    this.hint.className = 'thumb-skeleton';
    this.hint.setAttribute('aria-hidden', 'true');
    SAMPLE_PAGES.forEach((svg, i) => {
      const page = document.createElement('div');
      page.className = 'thumb-placeholder thumb-sample';
      page.style.setProperty('--i', String(i));
      page.innerHTML = `<svg viewBox="0 0 120 160">${svg}</svg>`;
      this.hint.append(page);
    });
    this.append(this.header, this.list, this.hint, this.grip);
    this.#applySize();
    this.#labelButtons();
  }

  /**
   * Builds a group of icon buttons of which one is pressed.
   * @param {[string, string][]} options Value and icon of each button.
   * @param {string} keyPrefix Locale key prefix of the labels ("<prefix>.<value>").
   * @param {(value: string) => void} choose Called with the chosen value.
   * @returns {{box: HTMLElement, buttons: Map<string, HTMLButtonElement>, keyPrefix: string}} Group.
   */
  #group(options, keyPrefix, choose) {
    const box = document.createElement('div');
    box.className = 'segmented thumb-tools';
    box.setAttribute('role', 'group');
    const buttons = new Map(options.map(([value, iconName]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'icon-only';
      b.append(icon(iconName));
      b.addEventListener('click', () => choose(value));
      box.append(b);
      return [value, b];
    }));
    return { box, buttons, keyPrefix };
  }

  /** Writes labels and pressed states of the toolbar buttons. */
  #labelButtons() {
    this.#showMarks();
    this.grip.title = t('thumbs.resize');
    this.grip.setAttribute('aria-label', t('thumbs.resize'));
    for (const [group, current] of [[this.modeButtons, this.mode]]) {
      group.box.setAttribute('aria-label', t(group.keyPrefix));
      for (const [value, b] of group.buttons) {
        const label = t(`${group.keyPrefix}.${value}`);
        b.title = label;
        b.setAttribute('aria-label', label);
        b.setAttribute('aria-pressed', String(value === current));
      }
    }
  }

  /**
   * Dragging the grip (or the arrow keys on it) zooms the thumbnails: the strip follows the
   * pointer and the thumbnails are stretched at once; at the end they are drawn again at the new
   * size and the width is stored.
   * @returns {void}
   */
  #enableResize() {
    const start = () => {
      if (!this.resizing) this.resizing = { width: this.width };
      this.classList.add('resizing');
    };
    const done = () => {
      if (!this.resizing) return;
      const changed = this.resizing.width !== this.width;
      this.resizing = null;
      this.classList.remove('resizing');
      if (!changed) return;
      savePrefs({ thumbWidth: this.width });
      this.cache.clear();
      this.list.items = this.list.items;
    };
    this.grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      start();
      const startX = e.clientX;
      const startStrip = this.#stripWidth(this.width);
      this.grip.setPointerCapture?.(e.pointerId);
      const move = (ev) => this.#setWidth(this.#widthForStrip(startStrip + ev.clientX - startX));
      const up = () => {
        this.grip.removeEventListener('pointermove', move);
        this.grip.removeEventListener('pointerup', up);
        this.grip.removeEventListener('pointercancel', up);
        done();
      };
      this.grip.addEventListener('pointermove', move);
      this.grip.addEventListener('pointerup', up);
      this.grip.addEventListener('pointercancel', up);
    });
    this.grip.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -8, ArrowRight: 8, Home: -Infinity, End: Infinity }[e.key];
      if (step === undefined) return;
      e.preventDefault();
      start();
      this.#setWidth(Number.isFinite(step) ? this.width + step : step < 0 ? THUMB_WIDTH.min : THUMB_WIDTH.max);
      clearTimeout(this.keyTimer);
      this.keyTimer = setTimeout(done, 300);
    });
  }

  /**
   * Sets the thumbnail width while zooming: rows and strip follow, the drawn pictures are
   * stretched to the new size, and the row at the top of the visible part stays there.
   * @param {number} width Thumbnail width in CSS pixels.
   * @returns {void}
   */
  #setWidth(width) {
    const w = clampWidth(width);
    if (w === this.width) return;
    const oldRow = this.list.rowHeight;
    const anchor = this.list.scrollTop / oldRow;
    this.width = w;
    this.#applySize();
    for (const canvas of this.list.querySelectorAll('.thumb-canvas')) this.#stretch(canvas);
    this.list.items = this.list.items;
    if (this.list.rowHeight !== oldRow) this.list.scrollTop = anchor * this.list.rowHeight;
  }

  /**
   * Stretches a drawn thumbnail to the current size until it is drawn again.
   * @param {HTMLCanvasElement} canvas Thumbnail.
   * @returns {void}
   */
  #stretch(canvas) {
    const box = canvas.dataset.side ? this.#sideWidth() : this.width;
    const ratio = box / Number(canvas.dataset.box);
    canvas.style.width = `${Math.round(Number(canvas.dataset.cssWidth) * ratio)}px`;
    canvas.style.height = `${Math.round(Number(canvas.dataset.cssHeight) * ratio)}px`;
  }

  /**
   * Width of the strip for a thumbnail width (as #applySize sets it).
   * @param {number} w Thumbnail width.
   * @returns {number} CSS pixels.
   */
  #stripWidth(w) {
    if (this.mode !== 'sheets') return w + STRIP_CHROME;
    const two = this.layout?.hasBack.includes(1);
    const side = two ? Math.round(w * SIDE_SHARE) : w;
    return (two ? 2 * side + SIDE_GAP : side) + STRIP_CHROME;
  }

  /**
   * Thumbnail width for a strip width (the inverse of #stripWidth).
   * @param {number} strip Strip width in CSS pixels.
   * @returns {number} Thumbnail width.
   */
  #widthForStrip(strip) {
    const inner = strip - STRIP_CHROME;
    if (this.mode === 'sheets' && this.layout?.hasBack.includes(1)) return (inner - SIDE_GAP) / 2 / SIDE_SHARE;
    return inner;
  }

  /**
   * Switches between one row per page and one per sheet.
   * @param {'pages'|'sheets'} mode Mode.
   * @returns {void}
   */
  #setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    savePrefs({ thumbMode: mode });
    this.#applySize();
    this.#labelButtons();
    this.#fill();
  }

  /** Sets row height and strip width for the size and mode. */
  #applySize() {
    const w = this.width;
    const side = this.#sideWidth();
    const two = this.mode === 'sheets' && this.layout?.hasBack.includes(1);
    // A portrait page (4:3) plus its label and 8px padding above and below.
    const rowHeight = Math.round((this.mode === 'sheets' ? side : w) * 4 / 3) + 44;
    this.list.rowHeight = rowHeight;
    this.list.style.setProperty('--row-height', `${rowHeight}px`);
    this.style.setProperty('--thumb-strip-width', `${(this.mode === 'sheets' ? (two ? 2 * side + SIDE_GAP : side) : w) + STRIP_CHROME}px`);
    this.grip?.setAttribute('aria-valuenow', String(Math.round(w)));
  }

  /**
   * Width of one side in a sheet row: shared with the back side when any sheet has one, else the
   * full thumbnail width.
   * @returns {number} CSS pixels.
   */
  #sideWidth() {
    const w = this.width;
    return this.layout?.hasBack.includes(1) ? Math.round(w * SIDE_SHARE) : w;
  }

  /**
   * Fills the list for the current mode (pages, or sheets once their layout is known).
   * @returns {Promise<void>} Resolves when filled.
   */
  async #fill() {
    if (!this.documentId) return;
    if (this.mode === 'sheets') {
      const { documentId } = this;
      this.layout ??= await this.client.request({ method: 'getSheetLayout', args: [documentId], priority: 'normal' }).catch(() => null);
      if (documentId !== this.documentId) return;
      if (!this.layout) { this.mode = 'pages'; return this.#fill(); }
      this.#applySize();
      this.list.items = Array.from({ length: this.layout.count }, (_, i) => i + 1);
    } else {
      this.list.items = Array.from({ length: this.pageCount }, (_, i) => i + 1);
    }
    if (this.page) this.setCurrent(this.page);
    else this.list.scrollToStart();
  }

  /**
   * Finds the sheet that holds a page (binary search in the layout).
   * @param {number} page Page number.
   * @returns {number} Sheet number.
   */
  #sheetOf(page) {
    const first = this.layout.firstPage;
    let lo = 0;
    let hi = this.layout.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (first[mid] <= page) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  }

  /**
   * Shows the pages of a document.
   * @param {object} client Worker client.
   * @param {import('../render/canvas-renderer.js').CanvasRenderer} renderer Renderer.
   * @param {string} documentId Document id.
   * @param {number} pageCount Number of pages.
   * @returns {void}
   */
  setDocument(client, renderer, documentId, pageCount) {
    this.client = client;
    this.renderer = renderer;
    this.documentId = documentId;
    this.pageCount = pageCount;
    this.layout = null;
    this.page = null;
    this.cache.clear();
    this.pending = new Set();
    this.marked.clear();
    this.removed.clear();
    this.lastMarked = null;
    this.#showMarks();
    this.hint.hidden = true;
    this.#fill();
  }

  /**
   * Turns edit mode on or off: checkboxes in the rows and the remove button.
   * @param {boolean} active Edit mode.
   * @returns {void}
   */
  setEditing(active) {
    this.editing = active;
    if (!active) {
      this.marked.clear();
      this.removed.clear();
    }
    this.#showMarks();
  }

  /**
   * Shows which pages pending changes remove; they can no longer be ticked.
   * @param {number[]} pages Page numbers.
   * @returns {void}
   */
  setRemoved(pages) {
    this.removed = new Set(pages);
    for (const p of this.removed) this.marked.delete(p);
    this.#showMarks();
  }

  /** Clears the ticks (after the pages were removed). */
  clearMarks() {
    this.marked.clear();
    this.lastMarked = null;
    this.#showMarks();
  }

  /** Updates the remove button and redraws the rows. */
  #showMarks() {
    if (!this.removeButton) return;
    this.removeButton.hidden = !this.editing;
    this.removeButton.disabled = !this.marked.size;
    this.removeButton.classList.toggle('has-marks', this.marked.size > 0);
    const label = this.marked.size ? t('thumbs.removeMarked', { count: this.marked.size }) : t('thumbs.removePages');
    this.removeButton.title = label;
    this.removeButton.setAttribute('aria-label', label);
    if (this.list?.items) this.list.items = this.list.items;
  }

  /**
   * The pages of a row: the page, or the pages of a sheet.
   * @param {number} item Page or sheet number.
   * @returns {number[]} Page numbers.
   */
  #pagesOf(item) {
    if (this.mode !== 'sheets' || !this.layout) return [item];
    const first = this.layout.firstPage[item - 1];
    const next = item < this.layout.count ? this.layout.firstPage[item] : this.pageCount + 1;
    return Array.from({ length: next - first }, (_, i) => first + i);
  }

  /**
   * Ticks or unticks a row, or with Shift the rows from the last one ticked to it.
   * @param {number} item Page or sheet number.
   * @param {boolean} on Tick.
   * @param {boolean} range Shift was held.
   * @returns {void}
   */
  #mark(item, on, range) {
    const from = range && this.lastMarked !== null ? Math.min(this.lastMarked, item) : item;
    const to = range && this.lastMarked !== null ? Math.max(this.lastMarked, item) : item;
    for (let i = from; i <= to; i++) {
      for (const p of this.#pagesOf(i)) {
        if (on && !this.removed.has(p)) this.marked.add(p); else this.marked.delete(p);
      }
    }
    this.lastMarked = item;
    this.#showMarks();
  }

  /**
   * The checkbox of a row in edit mode.
   * @param {number} item Page or sheet number.
   * @param {number[]} pages Its pages.
   * @returns {HTMLElement} Checkbox, or the "removed" label.
   */
  #checkbox(item, pages) {
    const live = pages.filter((p) => !this.removed.has(p));
    if (!live.length) {
      const gone = document.createElement('span');
      gone.className = 'thumb-removed-label';
      gone.textContent = t('thumbs.removed');
      return gone;
    }
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'thumb-check';
    box.checked = live.every((p) => this.marked.has(p));
    box.setAttribute('aria-label', t('thumbs.markPage', { page: pages.length === 1 ? pages[0] : `${pages[0]}–${pages.at(-1)}` }));
    // The row's click navigates; the checkbox only ticks.
    box.addEventListener('mousedown', (e) => e.stopPropagation());
    box.addEventListener('click', (e) => {
      e.stopPropagation();
      this.#mark(item, box.checked, e.shiftKey);
    });
    return box;
  }

  /**
   * Marks the current page.
   * @param {number} page Page number.
   * @returns {void}
   */
  setCurrent(page) {
    this.page = page;
    const index = this.mode === 'sheets' && this.layout ? this.#sheetOf(page) - 1 : page - 1;
    this.list.selectedIndex = index;
    this.list.items = this.list.items; // redraw rows
    this.list.showIndex(index);
  }

  /** Forgets drawn thumbnails (after resources were added or the form definition changed). */
  invalidate() {
    this.cache.clear();
    if (this.layout) {
      // Sheets depend on the form definition: read the layout again.
      this.layout = null;
      this.#fill();
    } else this.list.items = this.list.items;
  }

  /**
   * Fills one row: a page (or a sheet's sides) and its label; thumbnails are drawn on demand.
   * @param {number} item Page or sheet number.
   * @param {HTMLElement} el Row element.
   * @returns {void}
   */
  #renderRow(item, el) {
    el.replaceChildren();
    el.classList.add('thumb-row');
    const label = document.createElement('div');
    label.className = 'thumb-label';
    const pics = document.createElement('div');
    pics.className = 'thumb-sides';
    if (this.mode === 'sheets' && this.layout) {
      const first = this.layout.firstPage[item - 1];
      const last = this.layout.firstPage[item] - 1;
      el.classList.toggle('current', this.page >= first && this.page <= last);
      label.textContent = t('thumbs.sheetLabel', { sheet: item, pages: first === last ? first : `${first}–${last}` });
      const sides = this.layout.hasBack[item - 1] ? ['front', 'back'] : ['front'];
      for (const side of sides) pics.append(this.#picture(`s${item}${side}`, () => this.#drawSheet(item, side)));
    } else {
      el.classList.toggle('current', item === this.page);
      label.textContent = String(item);
      pics.append(this.#picture(`p${item}`, () => this.#drawPage(item)));
    }
    const pages = this.#pagesOf(item);
    const gone = pages.every((p) => this.removed.has(p));
    el.classList.toggle('removed', gone);
    el.classList.toggle('marked', this.editing && pages.some((p) => this.marked.has(p)));
    if (this.editing) label.prepend(this.#checkbox(item, pages));
    el.append(pics, label);
  }

  /**
   * Returns the drawn thumbnail for a key, or a placeholder while it is being drawn.
   * @param {string} key Cache key.
   * @param {() => Promise<object>} load Loads the render model.
   * @returns {HTMLElement} Canvas or placeholder.
   */
  #picture(key, load) {
    const canvas = this.cache.get(key);
    if (canvas) return canvas;
    const box = document.createElement('div');
    box.className = 'thumb-placeholder';
    // While the grip is dragged nothing new is drawn; the drag's end draws at the final size.
    if (!this.resizing) this.#draw(key, load);
    return box;
  }

  /**
   * Loads the render model of a page.
   * @param {number} page Page number.
   * @returns {Promise<object>} Render model.
   */
  #drawPage(page) {
    return this.client.request({ method: 'getRenderModel', args: [this.documentId, page], priority: 'low' });
  }

  /**
   * Loads the render model of one side of a sheet (its pages at their positions, medium overlays).
   * @param {number} sheet Sheet number.
   * @param {'front'|'back'} side Side.
   * @returns {Promise<object>} Render model.
   */
  #drawSheet(sheet, side) {
    return this.client.request({ method: 'getSheetRenderModel', args: [this.documentId, sheet, side], priority: 'low' });
  }

  /**
   * Draws a thumbnail in the background, fitted into the thumbnail box of the current size.
   * @param {string} key Cache key.
   * @param {() => Promise<object>} load Loads the render model.
   * @returns {Promise<void>} Resolves when drawn.
   */
  async #draw(key, load) {
    const { pending, documentId } = this;
    if (pending.has(key) || !this.client) return;
    pending.add(key);
    try {
      const model = await load();
      if (documentId !== this.documentId) return;
      const w = this.width;
      const boxW = key.startsWith('s') ? this.#sideWidth() : w;
      const scale = Math.min(boxW / model.widthUnits, (boxW * 4 / 3) / model.heightUnits);
      const canvas = document.createElement('canvas');
      canvas.className = 'thumb-canvas';
      await this.renderer.draw(canvas, model, { scale, pixelRatio: window.devicePixelRatio || 1 });
      if (documentId !== this.documentId || w !== this.width) return; // zoomed meanwhile
      // The size it was drawn for, to stretch it while the grip is dragged.
      Object.assign(canvas.dataset, { box: String(boxW), cssWidth: canvas.style.width.replace('px', ''), cssHeight: canvas.style.height.replace('px', '') });
      if (key.startsWith('s')) canvas.dataset.side = '1';
      this.cache.set(key, canvas);
      this.list.items = this.list.items;
    } catch {
      // A failing thumbnail stays empty; the page itself shows the problem.
    } finally {
      pending.delete(key);
    }
  }
}

/**
 * Keeps a thumbnail width within THUMB_WIDTH.
 * @param {number} w Width in CSS pixels.
 * @returns {number} Width, rounded.
 */
function clampWidth(w) {
  return Math.round(Math.min(THUMB_WIDTH.max, Math.max(THUMB_WIDTH.min, Number.isFinite(w) ? w : THUMB_WIDTH.initial)));
}

customElements.define('thumbnail-strip', ThumbnailStrip);
