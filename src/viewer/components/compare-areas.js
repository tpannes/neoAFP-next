/**
 * <compare-areas>: the areas left out of the comparison (AFP compare, FR-030–FR-034). The element is
 * the panel beside the pages: the buttons for the template and a list of its areas with position
 * and size in millimeters, so that everything also works without drawing. On the pages it shows
 * the areas hatched with their number; while editing, areas are drawn, moved and resized there with
 * the mouse, or with the keyboard (arrow keys move, Shift+arrow keys resize, Delete deletes).
 */

import { t, currentLanguage, applyTranslations } from '../i18n/i18n.js';
import { icon, iconButton } from '../icons.js';
import { formDialog, confirmDialog, shownError } from './edit-dialog.js';
import { MAX_AREAS, MAX_NAME, MAX_TEMPLATES, MIN_AREA, PAGE_RULES, fitArea } from '../../lib/compare/areas.js';

/** Page units per millimeter. */
const UNITS_PER_MM = 1440 / 25.4;
/** Step of the arrow keys in page units (half a millimeter). */
const STEP = UNITS_PER_MM / 2;
/** Drawn rectangles smaller than this (CSS pixels) are clicks. */
const MIN_DRAWN = 4;
/** Areas narrower or lower than this (CSS pixels) have handles at the corners only. */
const SMALL = 36;
/** Height of the number above an area in CSS pixels. */
const NUMBER_HEIGHT = 16;
/** Handles of the selected area: the edges they move. */
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
/** Direction of the arrow keys. */
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export class CompareAreas extends HTMLElement {
  /**
   * Connects the panel.
   * @param {object} o Connections.
   * @param {import('../compare/template-store.js').TemplateStore} o.store Templates.
   * @param {HTMLElement} o.pages The <compare-pages> element.
   * @param {(areas: object[]) => object[]} o.applying Picks the areas that apply to the shown pair.
   * @returns {void}
   */
  attach({ store, pages, applying }) {
    this.store = store;
    this.pages = pages;
    this.applying = applying;
    this.editing = false;
    this.selected = null;
    this.drag = null;
    this.deleted = null;
    this.rows = new Map();
    pages.addEventListener('layout', () => this.#connectLayers());
    store.addEventListener('change', () => this.sync());
    // While drawing or moving, Escape leaves everything as it was.
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this.drag) return;
      e.preventDefault();
      e.stopPropagation();
      this.#endDrag(false);
    }, true);
    this.build();
  }

  /**
   * Turns editing on the pages on or off.
   * @param {boolean} on Whether areas can be drawn and changed.
   * @returns {void}
   */
  setEditing(on) {
    this.editing = on;
    if (!on) {
      this.#endDrag(false);
      this.selected = null;
      this.deleted = null;
    }
    this.sync();
  }

  /** Builds the panel (again after a change of the language). */
  build() {
    const button = (symbol, key, action) => {
      const b = iconButton(symbol, key, { iconOnly: true });
      b.addEventListener('click', action);
      return b;
    };
    const node = (tag, className, text = '') => {
      const e = document.createElement(tag);
      e.className = className;
      e.textContent = text;
      return e;
    };
    this.newButton = button('plus', 'compare.template.new', () => this.#askName('new'));
    this.renameButton = button('edit', 'compare.template.rename', () => this.#askName('rename'));
    this.copyButton = button('copy', 'compare.template.duplicate', () => this.#askName('duplicate'));
    this.deleteButton = button('trash', 'compare.template.delete', () => this.#deleteTemplate());
    this.nameLine = node('p', 'compare-template-name');
    const tools = node('div', 'compare-template');
    tools.append(this.nameLine, this.newButton, this.renameButton, this.copyButton, this.deleteButton);
    this.unkept = node('p', 'compare-note');
    this.unkept.append(icon('warning'), t('compare.template.notKept'));
    this.list = node('ol', 'compare-area-list');
    this.addButton = iconButton('plus', 'compare.area.add');
    this.addButton.addEventListener('click', () => this.#addAtCenter());
    this.notice = node('p', 'compare-area-notice');
    this.notice.setAttribute('role', 'status');
    this.rows.clear();
    this.replaceChildren(node('h2', '', t('compare.areas')), tools, this.unkept, node('p', 'muted', t('compare.area.hint')), this.list, this.addButton, this.notice);
    applyTranslations(this);
    this.sync();
  }

  /** Shows the templates and areas as they are now, in the panel and on the pages. */
  sync() {
    const { store } = this;
    const { active, areas } = store;
    if (this.deleted && this.deleted.template !== store.activeId) this.deleted = null;
    if (!areas.some((a) => a.id === this.selected)) this.selected = null;
    this.nameLine.textContent = active?.name ?? t('compare.template.none');
    this.newButton.disabled = store.templates.length >= MAX_TEMPLATES;
    this.copyButton.disabled = !active || store.templates.length >= MAX_TEMPLATES;
    this.renameButton.disabled = this.deleteButton.disabled = !active;
    this.unkept.hidden = store.kept;
    this.addButton.disabled = areas.length >= MAX_AREAS || (!active && store.templates.length >= MAX_TEMPLATES);
    this.#syncRows(areas);
    this.#syncNotice();
    for (const sheet of this.pages.sheets ?? []) this.#syncLayer(sheet);
  }

  /**
   * Updates the list in place, so that the field with the focus stays.
   * @param {object[]} areas Areas.
   */
  #syncRows(areas) {
    const here = new Set(this.applying(areas).map((a) => a.id));
    for (const [id, row] of this.rows) {
      if (areas.some((a) => a.id === id)) continue;
      row.element.remove();
      this.rows.delete(id);
    }
    areas.forEach((area, i) => {
      let row = this.rows.get(area.id);
      if (!row) this.rows.set(area.id, row = this.#row(area.id));
      if (this.list.children[i] !== row.element) this.list.insertBefore(row.element, this.list.children[i] ?? null);
      const name = t('compare.area.name', { number: i + 1 });
      row.title.textContent = name;
      row.element.setAttribute('aria-label', name);
      row.element.classList.toggle('selected', area.id === this.selected);
      for (const key of ['x', 'y', 'w', 'h']) row[key].value = (area[key] / UNITS_PER_MM).toFixed(1);
      row.pages.value = area.pages;
      row.elsewhere.hidden = here.has(area.id);
    });
  }

  /**
   * Builds the row of an area.
   * @param {string} id Area id.
   * @returns {object} The row and its fields.
   */
  #row(id) {
    const element = document.createElement('li');
    element.setAttribute('role', 'group');
    const title = document.createElement('span');
    title.className = 'compare-area-title';
    const row = { element, title };
    const field = (key, input) => {
      const label = document.createElement('label');
      const text = document.createElement('span');
      text.textContent = t(`compare.area.${key}`);
      label.append(text, input);
      row[key] = input;
      return label;
    };
    const fields = document.createElement('div');
    fields.className = 'compare-area-fields';
    for (const key of ['x', 'y', 'w', 'h']) {
      const input = document.createElement('input');
      input.type = 'number';
      input.step = '0.1';
      input.min = key === 'x' || key === 'y' ? '0' : '0.4';
      input.lang = currentLanguage();
      input.addEventListener('change', () => {
        const mm = input.valueAsNumber;
        if (Number.isFinite(mm)) this.#change(id, { [key]: mm * UNITS_PER_MM });
        else this.sync();
      });
      fields.append(field(key, input));
    }
    const pages = document.createElement('select');
    pages.append(...PAGE_RULES.map((rule) => new Option(t(`compare.area.pages.${rule}`), rule)));
    pages.addEventListener('change', () => this.#change(id, { pages: pages.value }));
    const remove = iconButton('trash', 'compare.area.delete', { iconOnly: true });
    remove.addEventListener('click', () => this.#delete(id, this.addButton));
    const head = document.createElement('div');
    head.className = 'compare-area-head';
    head.append(title, remove);
    row.elsewhere = document.createElement('p');
    row.elsewhere.className = 'muted';
    row.elsewhere.textContent = t('compare.area.elsewhere');
    element.append(head, fields, field('pages', pages), row.elsewhere);
    applyTranslations(element);
    element.addEventListener('focusin', () => this.#select(id));
    element.addEventListener('click', () => this.#select(id));
    return row;
  }

  /** Shows the message about a deleted area, with a button that brings it back. */
  #syncNotice() {
    // A full template has no room for the area until another one is deleted.
    const full = this.store.areas.length >= MAX_AREAS;
    const shown = this.deleted ? `${this.deleted.area.id} ${full}` : null;
    if (this.noticeFor === shown && Boolean(shown) === this.notice.hasChildNodes()) return;
    this.noticeFor = shown;
    this.notice.replaceChildren();
    if (!shown) return;
    const undo = iconButton('undo', 'edit.undo');
    undo.disabled = full;
    undo.addEventListener('click', () => {
      const { area, index } = this.deleted;
      this.deleted = null;
      this.selected = area.id;
      this.store.setAreas(this.store.areas.toSpliced(index, 0, area));
      this.rows.get(area.id)?.x.focus();
    });
    this.notice.append(t('compare.area.deleted'), ' ', ...(full ? [t('compare.area.full', { max: MAX_AREAS }), ' '] : []), undo);
    applyTranslations(this.notice);
  }

  /**
   * Selects an area.
   * @param {string|null} id Area id, or null for none.
   */
  #select(id) {
    if (this.selected === id) return;
    this.selected = id;
    this.sync();
  }

  /**
   * Changes an area.
   * @param {string} id Area id.
   * @param {object} values New values.
   */
  #change(id, values) {
    this.store.setAreas(this.store.areas.map((a) => (a.id === id ? fitArea({ ...a, ...values }) : a)));
  }

  /**
   * Deletes an area; the message offers to bring it back.
   * @param {string} id Area id.
   * @param {HTMLElement} focus Element that gets the focus.
   */
  #delete(id, focus) {
    const index = this.store.areas.findIndex((a) => a.id === id);
    if (index < 0) return;
    this.deleted = { template: this.store.activeId, area: this.store.areas[index], index };
    this.store.setAreas(this.store.areas.toSpliced(index, 1));
    focus.focus();
  }

  /**
   * Adds an area; without a template, one with a default name is made.
   * @param {{x: number, y: number, w: number, h: number}} box Position and size.
   */
  #add(box) {
    const { store } = this;
    if (store.areas.length >= MAX_AREAS || (!store.active && store.templates.length >= MAX_TEMPLATES)) return;
    const area = fitArea({ ...box, id: crypto.randomUUID(), pages: 'all' });
    this.selected = area.id;
    if (store.active) store.setAreas([...store.areas, area]);
    else store.create(this.#freeName(), [area]);
  }

  /** Adds an area of 40 × 10 mm in the middle of the page (without the mouse). */
  #addAtCenter() {
    const { width, height } = this.pages.units ?? { width: 11906, height: 16838 };
    const w = Math.min(width, 40 * UNITS_PER_MM);
    const h = Math.min(height, 10 * UNITS_PER_MM);
    this.#add({ x: (width - w) / 2, y: (height - h) / 2, w, h });
    this.rows.get(this.selected)?.x.focus();
  }

  /**
   * A default name no template has.
   * @returns {string} Name.
   */
  #freeName() {
    for (let number = 1; ; number++) {
      const name = t('compare.template.default', { number });
      if (!this.store.templates.some((o) => o.name === name)) return name;
    }
  }

  /**
   * Asks for a name and makes, renames or copies a template.
   * @param {'new'|'rename'|'duplicate'} action What to do.
   * @returns {Promise<boolean>} True when done, false when cancelled.
   */
  #askName(action) {
    const value = action === 'rename' ? this.store.active.name : this.#freeName();
    return formDialog({
      title: t(`compare.template.${action}`),
      fields: [{ key: 'name', label: t('compare.template.name'), type: 'text', value }],
      submit: async ({ name }) => {
        try {
          if (action === 'rename') this.store.rename(name);
          else if (action === 'duplicate') this.store.duplicate(name);
          else this.store.create(name);
        } catch (e) {
          throw e.reason ? shownError(t(`compare.template.error.${e.reason}`, { max: e.reason === 'full' ? MAX_TEMPLATES : MAX_NAME })) : e;
        }
      },
    });
  }

  /**
   * Deletes the active template after a question.
   * @returns {Promise<void>} Resolves when done or cancelled.
   */
  async #deleteTemplate() {
    const { id, name } = this.store.active;
    if (await confirmDialog(t('compare.template.deleteAsk', { name }), t('compare.template.delete'))) this.store.remove(id);
  }

  /** The pages were laid out anew: listens on their layers and shows the areas. */
  #connectLayers() {
    this.#endDrag(false);
    for (const sheet of this.pages.sheets) {
      const { areas: layer } = sheet;
      layer.addEventListener('pointerdown', (e) => this.#onDown(e, sheet));
      layer.addEventListener('pointermove', (e) => this.#onMove(e));
      layer.addEventListener('pointerup', () => this.#endDrag(true));
      layer.addEventListener('lostpointercapture', () => this.#endDrag(false));
      layer.addEventListener('keydown', (e) => this.#onKey(e, sheet));
    }
    this.sync();
  }

  /**
   * Shows the areas on a page; elements are kept, so that the focus and a drag stay.
   * @param {{side: string, areas: HTMLElement}} sheet Page frame.
   */
  #syncLayer({ side, areas: layer }) {
    const { width, height } = this.pages.units;
    const all = this.store.areas;
    const draft = this.drag?.area;
    const shown = this.applying(all).map((a) => (a.id === draft?.id ? draft : a));
    if (draft && !all.some((a) => a.id === draft.id)) shown.push(draft);
    layer.classList.toggle('editing', this.editing);
    const old = new Map([...layer.children].map((e) => [e.dataset.id, e]));
    for (const area of shown) {
      let box = old.get(area.id);
      old.delete(area.id);
      if (!box) {
        box = document.createElement('div');
        box.className = 'compare-area';
        box.dataset.id = area.id;
        box.setAttribute('role', 'group');
        box.append(Object.assign(document.createElement('span'), { className: 'compare-area-number' }));
        for (const handle of HANDLES) {
          const h = document.createElement('i');
          h.dataset.handle = handle;
          box.append(h);
        }
        box.addEventListener('focus', () => this.#select(area.id));
        layer.append(box);
      }
      const number = all.findIndex((a) => a.id === area.id) + 1 || all.length + 1;
      box.firstChild.textContent = String(number);
      box.setAttribute('aria-label', t('compare.area.name', { number }));
      box.classList.toggle('selected', this.editing && area.id === this.selected);
      // The number stands above the area, so that it hides nothing; at the top edge below its line.
      box.classList.toggle('number-inside', area.y * this.pages.scale < NUMBER_HEIGHT);
      box.classList.toggle('small', Math.min(area.w, area.h) * this.pages.scale < SMALL);
      // One stop for the keyboard per area: the right page shows the same ones.
      if (this.editing) box.tabIndex = side === 'right' ? -1 : 0;
      else box.removeAttribute('tabindex');
      Object.assign(box.style, { left: `${(area.x / width) * 100}%`, top: `${(area.y / height) * 100}%`, width: `${(area.w / width) * 100}%`, height: `${(area.h / height) * 100}%` });
    }
    for (const gone of old.values()) gone.remove();
  }

  /**
   * Position of the mouse on the page.
   * @param {PointerEvent} e Event.
   * @param {HTMLElement} layer Layer of the page.
   * @returns {{x: number, y: number}} Page units, within the page.
   */
  #point(e, layer) {
    const r = layer.getBoundingClientRect();
    const { width, height } = this.pages.units;
    return {
      x: Math.min(width, Math.max(0, ((e.clientX - r.left) / r.width) * width)),
      y: Math.min(height, Math.max(0, ((e.clientY - r.top) / r.height) * height)),
    };
  }

  /**
   * Starts drawing, moving or resizing.
   * @param {PointerEvent} e Event.
   * @param {{areas: HTMLElement}} sheet Page frame.
   */
  #onDown(e, { areas: layer }) {
    if (!this.editing || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    const box = e.target.closest('.compare-area');
    const from = this.#point(e, layer);
    const area = box && this.store.areas.find((a) => a.id === box.dataset.id);
    if (!area && this.addButton.disabled) return;
    this.drag = { layer, from, moved: false, start: area ?? null, area: area ?? null, handle: area ? e.target.dataset.handle ?? 'move' : 'draw', x: e.clientX, y: e.clientY };
    layer.setPointerCapture(e.pointerId);
    if (area) box.focus({ preventScroll: true });
    else this.#select(null);
  }

  /**
   * Goes on drawing, moving or resizing.
   * @param {PointerEvent} e Event.
   */
  #onMove(e) {
    const { drag } = this;
    if (!drag) return;
    // Small movements are part of a click.
    drag.moved ||= Math.abs(e.clientX - drag.x) >= MIN_DRAWN || Math.abs(e.clientY - drag.y) >= MIN_DRAWN;
    if (!drag.moved) return;
    const at = this.#point(e, drag.layer);
    const { from, start, handle } = drag;
    if (handle === 'draw') {
      drag.area = fitArea({ id: 'draft', pages: 'all', x: Math.min(from.x, at.x), y: Math.min(from.y, at.y), w: Math.abs(at.x - from.x), h: Math.abs(at.y - from.y) });
    } else if (handle === 'move') drag.area = this.#moved(start, at.x - from.x, at.y - from.y);
    else drag.area = this.#resized(start, handle, at.x - from.x, at.y - from.y);
    for (const sheet of this.pages.sheets) this.#syncLayer(sheet);
  }

  /**
   * Ends drawing, moving or resizing.
   * @param {boolean} keep Whether the change counts.
   */
  #endDrag(keep) {
    const { drag } = this;
    if (!drag) return;
    this.drag = null;
    if (keep && drag.moved && drag.handle === 'draw') {
      this.#add(drag.area);
      drag.layer.querySelector(`[data-id="${this.selected}"]`)?.focus({ preventScroll: true });
    }
    else if (keep && drag.moved) this.#change(drag.area.id, drag.area);
    else this.sync();
  }

  /**
   * An area moved, within the page.
   * @param {object} area Area.
   * @param {number} dx Distance to the right.
   * @param {number} dy Distance down.
   * @returns {object} New area.
   */
  #moved(area, dx, dy) {
    const { width, height } = this.pages.units;
    return fitArea({ ...area, x: Math.min(area.x + dx, Math.max(area.x, width - area.w)), y: Math.min(area.y + dy, Math.max(area.y, height - area.h)) });
  }

  /**
   * An area with moved edges.
   * @param {object} area Area.
   * @param {string} handle The edges: letters of n, e, s, w.
   * @param {number} dx Distance to the right.
   * @param {number} dy Distance down.
   * @returns {object} New area.
   */
  #resized(area, handle, dx, dy) {
    let { x, y } = area;
    let right = x + area.w;
    let bottom = y + area.h;
    if (handle.includes('w')) x = Math.min(right - MIN_AREA, Math.max(0, x + dx));
    if (handle.includes('e')) right = Math.max(x + MIN_AREA, right + dx);
    if (handle.includes('n')) y = Math.min(bottom - MIN_AREA, Math.max(0, y + dy));
    if (handle.includes('s')) bottom = Math.max(y + MIN_AREA, bottom + dy);
    return fitArea({ ...area, x, y, w: right - x, h: bottom - y });
  }

  /**
   * Moves, resizes, deletes or leaves an area with the keyboard.
   * @param {KeyboardEvent} e Event.
   * @param {{areas: HTMLElement}} sheet Page frame.
   */
  #onKey(e, sheet) {
    const area = this.store.areas.find((a) => a.id === e.target.dataset?.id);
    if (!area || !this.editing || e.ctrlKey || e.metaKey || e.altKey) return;
    const arrow = ARROWS[e.key];
    if (arrow) {
      const [dx, dy] = arrow.map((v) => v * STEP);
      this.#change(area.id, e.shiftKey ? this.#resized(area, 'se', dx, dy) : this.#moved(area, dx, dy));
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      const next = e.target.nextElementSibling ?? e.target.previousElementSibling;
      this.#delete(area.id, next ?? this.addButton);
    } else if (e.key === 'Escape') {
      this.pages.focus({ preventScroll: true });
      this.#select(null);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }
}

customElements.define('compare-areas', CompareAreas);
