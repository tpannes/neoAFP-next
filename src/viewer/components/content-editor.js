/**
 * Editor of page content (feature 002, 3.0): a modal dialog, opened from the edit bar, that
 * deletes, deactivates (makes NOPs of) and activates again the elements of a page that produce
 * output (text objects and their text fields, images, graphics, bar codes, object containers,
 * page segments, overlays, included objects), and brings deleted ones back.
 *
 * Left the page as the copy will print it, with a frame around every element (deleted ones
 * dashed, deactivated ones dimmed); a click on the page ticks the innermost element there
 * (Ctrl/Cmd or Shift adds to the ticked ones). Right the list of elements with a check box each;
 * hovering a row shows its frame. The toolbar goes to another page. The buttons act on the
 * ticked elements, each as one change.
 */

import { t } from '../i18n/i18n.js';
import { iconButton } from '../icons.js';
import { applyTranslations } from '../i18n/i18n.js';
import { openEditorDialog, make, jumpForm } from './editor-dialog.js';
import { errorText } from './edit-dialog.js';

/**
 * Opens the editor.
 * @param {{client: object, fileId: string, renderer: object, page: number, pageCount: number,
 *   onChange: () => Promise<void>}} ctx Worker client, file, page renderer, the page shown in the
 *   viewer, the number of pages, and what to do after an edit (the viewer updates its views).
 * @returns {Promise<void>} Resolves when the dialog is closed.
 */
export async function openContentEditor(ctx) {
  const ui = openEditorDialog({ title: t('contentEditor.title'), className: 'content-editor' });
  const editor = new ContentEditor(ctx, ui);
  await editor.showPage(Math.min(Math.max(1, ctx.page ?? 1), ctx.pageCount));
  await ui.closed;
}

class ContentEditor {
  /**
   * @param {object} ctx Context (openContentEditor).
   * @param {object} ui Dialog parts (openEditorDialog).
   */
  constructor(ctx, ui) {
    Object.assign(this, { ctx, ui });
    this.page = null;
    this.elements = [];
    this.ticks = new Set();
    this.#build();
  }

  /** Builds the toolbar, the page and the list. */
  #build() {
    const { toolbar, body } = this.ui;
    const prev = iconButton('previous', 'contentEditor.previous', { iconOnly: true });
    const next = iconButton('next', 'contentEditor.next', { iconOnly: true });
    applyTranslations(prev);
    applyTranslations(next);
    prev.addEventListener('click', () => this.showPage(this.page - 1));
    next.addEventListener('click', () => this.showPage(this.page + 1));
    this.jump = jumpForm(t('pagesEditor.page'), t('pagesEditor.go'), (n) => this.showPage(n));
    this.jump.input.max = String(this.ctx.pageCount);
    this.pageInfo = make('span', 'editor-summary');
    const legend = make('span', 'content-legend');
    for (const state of ['active', 'deactivated', 'deleted']) legend.append(make('span', `legend-${state}`, t(`contentEditor.legend.${state}`)));
    toolbar.append(prev, this.jump, next, this.pageInfo, make('span', 'spacer'), legend);

    const left = make('section', 'editor-column editor-preview');
    this.stage = make('div', 'editor-stage content-stage');
    this.stage.addEventListener('click', (e) => this.#onPageClick(e));
    left.append(this.stage);

    const right = make('section', 'editor-column');
    this.head = make('h3');
    const tickBar = make('div', 'editor-range');
    const all = make('button', '', t('contentEditor.all'));
    const none = make('button', '', t('pagesEditor.none'));
    all.type = none.type = 'button';
    all.addEventListener('click', () => {
      for (const e of this.elements) this.ticks.add(e.id);
      this.#render();
    });
    none.addEventListener('click', () => {
      this.ticks.clear();
      this.#render();
    });
    tickBar.append(all, none);
    this.list = make('ul', 'content-list editor-content-list');
    this.list.setAttribute('aria-label', t('contentEditor.elements'));
    const actions = make('div', 'editor-actions');
    this.buttons = {};
    for (const [key, method, done, cls] of [
      ['deactivate', 'deactivateContent', 'contentEdit.deactivated', ''],
      ['delete', 'deleteContent', 'contentEdit.deleted', 'danger'],
      ['activate', 'activateContent', 'contentEdit.activated', ''],
      ['restore', 'restoreRemoved', 'contentEditor.restored', ''],
    ]) {
      const b = make('button', cls);
      b.type = 'button';
      b.addEventListener('click', () => this.#act(key, method, done));
      this.buttons[key] = b;
      actions.append(b);
    }
    right.append(this.head, make('p', 'detail-note', t('contentEditor.intro')), tickBar, this.list, actions);
    body.append(left, right);
  }

  /**
   * Shows a page: draws it and lists its elements.
   * @param {number} page Page number.
   * @returns {Promise<void>} Resolves when shown.
   */
  async showPage(page) {
    if (!Number.isInteger(page) || page < 1 || page > this.ctx.pageCount) {
      this.ui.status(t('pagesEditor.noSuchPage', { max: this.ctx.pageCount }), true);
      return;
    }
    if (page !== this.page) this.ticks.clear();
    this.page = page;
    this.jump.input.value = String(page);
    const token = (this.token = (this.token ?? 0) + 1);
    const { client, fileId } = this.ctx;
    try {
      const [content, model, removed] = await Promise.all([
        client.call('getPageContent', fileId, page),
        client.request({ method: 'getRenderModel', args: [fileId, page], priority: 'high' }),
        client.call('getRemoved', fileId),
      ]);
      if (token !== this.token) return;
      this.elements = content.elements;
      this.contentUnits = content.unitsPerInch;
      this.pageRemoved = removed.pages.includes(page);
      for (const id of [...this.ticks]) if (!this.elements.some((e) => e.id === id)) this.ticks.delete(id);
      await this.#draw(model);
      if (token !== this.token) return;
      this.pageInfo.textContent = t('contentEditor.pageInfo', { page, count: this.ctx.pageCount });
      this.ui.status(this.pageRemoved ? t('contentEditor.pageRemoved') : '');
      this.#render();
    } catch (e) {
      if (token === this.token) this.ui.status(errorText(e), true);
    }
  }

  /**
   * Draws the page as the copy prints it, with a frame layer for the elements.
   * @param {object} model Render model.
   * @returns {Promise<void>} Resolves when drawn.
   */
  async #draw(model) {
    const w = Math.max(200, this.stage.clientWidth - 16);
    const h = Math.max(260, this.stage.clientHeight - 16);
    this.scale = Math.min(w / model.widthUnits, h / model.heightUnits);
    const canvas = document.createElement('canvas');
    await this.ctx.renderer.draw(canvas, model, { scale: this.scale, pixelRatio: window.devicePixelRatio || 1 });
    this.frames = make('div', 'content-frames');
    this.sheet = make('div', 'content-sheet');
    this.sheet.classList.toggle('removed', Boolean(this.pageRemoved));
    this.sheet.append(canvas, this.frames);
    this.stage.replaceChildren(this.sheet);
  }

  /** Draws the frames, the list, the heading and the buttons for the current state. */
  #render() {
    const { elements, ticks } = this;
    this.head.textContent = t('contentEditor.head', { page: this.page, count: elements.length, ticked: ticks.size });
    // Frames: larger elements first, so the inner ones lie on top and get the clicks.
    this.frames.replaceChildren();
    const area = (e) => (e.box ? e.box.width * e.box.height : 0);
    for (const e of [...elements].filter((x) => x.box).sort((a, b) => area(b) - area(a))) {
      const f = make('div', `content-frame state-${e.state ?? 'active'}${ticks.has(e.id) ? ' ticked' : ''}`);
      f.dataset.id = String(e.id);
      Object.assign(f.style, {
        left: `${e.box.x * this.scale}px`, top: `${e.box.y * this.scale}px`,
        width: `${Math.max(2, e.box.width * this.scale)}px`, height: `${Math.max(2, e.box.height * this.scale)}px`,
      });
      f.title = this.#what(e);
      this.frames.append(f);
    }
    // List.
    const mm = (v, axis) => Math.round((v / this.unitsPerInch(axis)) * 25.4);
    this.list.replaceChildren(...elements.map((e) => {
      const li = make('li', `content-row${e.parent !== null ? ' child' : ''}${e.state ? ` edit-${e.state}` : ''}${ticks.has(e.id) ? ' selected' : ''}`);
      li.dataset.id = String(e.id);
      const box = make('input');
      box.type = 'checkbox';
      box.checked = ticks.has(e.id);
      box.setAttribute('aria-label', this.#what(e));
      box.addEventListener('change', () => {
        if (box.checked) ticks.add(e.id); else ticks.delete(e.id);
        this.#render();
      });
      const head = make('label', 'content-head');
      head.append(box, make('span', 'content-type', t(`contentEdit.type.${e.type}`)));
      if (e.name) head.append(make('span', 'mono', e.name));
      if (e.state) head.append(make('span', 'detail-removed-note', t(`contentEdit.state.${e.state}`)));
      li.append(head, make('div', 'content-facts', e.box ? t('contentEdit.position', { x: mm(e.box.x, 'x'), y: mm(e.box.y, 'y') }) : t('contentEdit.notDrawn')));
      if (e.text) li.append(make('div', 'content-text mono', e.text));
      li.addEventListener('mouseenter', () => this.#hover(e.id, true));
      li.addEventListener('mouseleave', () => this.#hover(e.id, false));
      return li;
    }));
    if (!elements.length) this.list.append(make('li', 'detail-none', t('contentEdit.none')));
    // Buttons: how many ticked elements each one acts on.
    const picked = elements.filter((e) => ticks.has(e.id));
    const counts = {
      deactivate: picked.filter((e) => !e.state).length,
      delete: picked.filter((e) => !e.state).length,
      activate: picked.filter((e) => e.state === 'deactivated').length,
      restore: picked.filter((e) => e.state === 'deleted').length,
    };
    for (const [key, b] of Object.entries(this.buttons)) {
      b.textContent = t(`contentEditor.${key}`, { count: counts[key] });
      b.disabled = counts[key] === 0 || this.pageRemoved;
    }
  }

  /**
   * Page units per inch along an axis (for positions in millimetres).
   * @param {'x'|'y'} axis Axis.
   * @returns {number} Units per inch.
   */
  unitsPerInch(axis) {
    return this.contentUnits?.[axis] ?? 1440;
  }

  /**
   * The name of an element for labels.
   * @param {object} e Element.
   * @returns {string} E.g. "Bild IMG1".
   */
  #what(e) {
    return `${t(`contentEdit.type.${e.type}`)}${e.name ? ` ${e.name}` : ''}`;
  }

  /**
   * Shows an element's frame strongly while its row is hovered.
   * @param {number} id Element id.
   * @param {boolean} on Hovered.
   * @returns {void}
   */
  #hover(id, on) {
    this.frames?.querySelector(`[data-id="${id}"]`)?.classList.toggle('hover', on);
  }

  /**
   * A click on the page ticks the innermost element there (with Ctrl/Cmd or Shift: adds it).
   * @param {MouseEvent} e Click.
   * @returns {void}
   */
  #onPageClick(e) {
    if (!this.sheet) return;
    const r = this.sheet.getBoundingClientRect();
    const x = (e.clientX - r.left) / this.scale;
    const y = (e.clientY - r.top) / this.scale;
    const hits = this.elements.filter((el) => el.box && x >= el.box.x && x <= el.box.x + el.box.width && y >= el.box.y && y <= el.box.y + el.box.height);
    const area = (el) => el.box.width * el.box.height;
    const hit = hits.sort((a, b) => area(a) - area(b))[0];
    const add = e.ctrlKey || e.metaKey || e.shiftKey;
    if (!add) this.ticks.clear();
    if (hit) {
      if (add && this.ticks.has(hit.id)) this.ticks.delete(hit.id); else this.ticks.add(hit.id);
    }
    this.#render();
    if (hit) this.list.querySelector(`[data-id="${hit.id}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  /**
   * Runs an edit on the ticked elements it applies to.
   * @param {'deactivate'|'delete'|'activate'|'restore'} key Action.
   * @param {string} method Worker method.
   * @param {string} done Message key (placeholder {count}).
   * @returns {Promise<void>} Resolves when done.
   */
  async #act(key, method, done) {
    const fits = { deactivate: (e) => !e.state, delete: (e) => !e.state, activate: (e) => e.state === 'deactivated', restore: (e) => e.state === 'deleted' }[key];
    const picked = this.elements.filter((e) => this.ticks.has(e.id) && fits(e));
    if (!picked.length) return;
    const what = picked.map((e) => this.#what(e)).join(', ');
    const label = key === 'restore'
      ? t('structure.restoreLabel', { what })
      : t(`contentEdit.${key}Label`, { what, page: this.page });
    const args = key === 'restore'
      ? [picked.map((e) => ({ content: { page: this.page, id: e.id } })), label]
      : [this.page, picked.map((e) => e.id), label];
    try {
      const result = await this.ctx.client.call(method, this.ctx.fileId, ...args);
      this.ticks.clear();
      await this.ctx.onChange();
      await this.showPage(this.page);
      this.ui.status(t(done, { count: result.touched }));
    } catch (e) {
      this.ui.status(errorText(e), true);
    }
  }
}
