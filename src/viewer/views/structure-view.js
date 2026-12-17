/**
 * Structure view (user story 2, FR-030–FR-034): the structure of the shown AFP file.
 * - Left: every structured field in a tree (src/lib/modca/tree.js): a Begin field opens a branch
 *   with its triplets, the fields inside and its End field; other fields open to show their
 *   triplets. Branches open and close with a click on the arrow, a double click or the arrow keys.
 *   Each item has an icon for its kind (page, overlay, image, map, descriptor, TLE, NOP …), its
 *   short name, the name it carries and its full name.
 * - Right: the Details panel (field-detail.js) for the selected item and its raw bytes in hex,
 *   with the code page of the hex view's text column (FR-037) and a button that copies the
 *   bytes (of a triplet, or of a whole field) to the clipboard as one hex string.
 * The toolbar closes all branches, switches grouping on and off, finds fields by short name,
 * full name or identifier and by the text they show (names, TLE names and values, NOP texts;
 * next/previous match) and jumps to the field at a byte offset.
 *
 * Grouping (switch in the toolbar, remembered as the `groupStructure` preference, on by
 * default): runs of three or more like items directly after one another — the same field, e.g.
 * TLEs or a document's page groups, or the same triplet — show as one group item ("TLE × 37",
 * tree-groups.js) that opens to the items. Selecting a group shows its first item. Finding,
 * offset jumps and selecting a page (thumbnail clicks) open the group around the item they select.
 *
 * Edit mode (feature 002, 3.0; `setEditing(true)`): the tree shows what the copy will have
 * (changed TLE values and NOP texts, added fields where they go, deleted, deactivated and changed
 * fields marked; details and bytes of a changed or added field are its new ones), and a bar
 * above the details offers what can be done with the selected field: edit or delete a TLE or a
 * NOP (a TLE also emptied), deactivate (make NOPs of), delete or activate again a page element
 * it starts, remove the page or document it begins; whatever was deleted or removed on its own
 * comes back with "Wiederherstellen". F2 edits,
 * Delete deletes the selected field. Each edit emits `structureedit` (detail: { message,
 * content }) after it is done; `refresh()` reads the tree again keeping open branches.
 *
 * Links (FR-034): `inspectPage(page)` selects a page (thumbnail clicks);
 * "Show on page" emits `showonpage` (detail: { page, highlight }); selecting an item on a page
 * emits `pageselect` (detail: { page }) so the thumbnails mark that page.
 */

import '../components/virtual-list.js';
import '../components/field-detail.js';
import '../components/hex-view.js';
import '../components/codepage-settings.js';
import { t, onLanguageChange, applyTranslations } from '../i18n/i18n.js';
import { icon, iconButton, kindIcon } from '../icons.js';
import { loadPrefs, savePrefs } from '../prefs.js';
import { groupNodes } from '../tree-groups.js';
import { formDialog, errorText } from '../components/edit-dialog.js';
import { printableLabel } from '../control-escapes.js';
import { nopTextDialog } from '../nop-text-dialog.js';

export class StructureView extends HTMLElement {
  /**
   * Connects the view.
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @param {HTMLElement} app Application frame (for status messages).
   * @returns {Promise<void>} Resolves when built.
   */
  async attach(client, app) {
    this.client = client;
    this.app = app;
    this.classList.add('structure-view');
    const bar = document.createElement('div');
    bar.className = 'browser-toolbar';
    const findForm = document.createElement('form');
    findForm.className = 'search-box';
    this.findInput = document.createElement('input');
    this.findInput.type = 'search';
    this.findInput.dataset.i18nAttr = 'placeholder:structure.find,aria-label:structure.find';
    this.findInput.addEventListener('input', () => { this.matches = null; this.findCount.textContent = ''; });
    findForm.append(icon('search'), this.findInput);
    findForm.addEventListener('submit', (e) => { e.preventDefault(); this.#find(1); });
    this.findCount = document.createElement('span');
    this.findCount.className = 'table-count';
    this.findCount.setAttribute('role', 'status');
    const prev = iconButton('up', 'search.previous', { iconOnly: true });
    const next = iconButton('down', 'search.next', { iconOnly: true });
    prev.addEventListener('click', () => this.#find(-1));
    next.addEventListener('click', () => this.#find(1));
    const offsetForm = document.createElement('form');
    offsetForm.className = 'offset-jump';
    this.offsetInput = document.createElement('input');
    this.offsetInput.dataset.i18nAttr = 'placeholder:fields.offset,aria-label:fields.offset';
    this.offsetInput.size = 12;
    const go = iconButton('locate', 'fields.go', { iconOnly: true });
    go.type = 'submit';
    offsetForm.append(this.offsetInput, go);
    offsetForm.addEventListener('submit', (e) => { e.preventDefault(); this.#jumpToOffset(); });
    this.collapseButton = iconButton('collapseAll', 'structure.collapseAll', { iconOnly: true });
    this.collapseButton.addEventListener('click', () => this.collapseAll());
    this.grouping = loadPrefs().groupStructure;
    this.groupButton = iconButton('groupItems', 'structure.group', { iconOnly: true, className: 'toggle' });
    this.groupButton.setAttribute('aria-pressed', String(this.grouping));
    this.groupButton.addEventListener('click', () => this.setGrouping(!this.grouping));
    const spacer = document.createElement('span');
    spacer.className = 'spacer';
    bar.append(this.collapseButton, this.groupButton, findForm, prev, next, this.findCount, spacer, offsetForm);

    this.tree = document.createElement('virtual-list');
    this.tree.className = 'field-tree';
    this.tree.setAttribute('role', 'tree');
    this.tree.dataset.i18nAttr = 'aria-label:structure.tree';
    this.tree.renderRow = (node, label) => this.#renderNode(node, label);
    this.tree.addEventListener('select', (e) => this.#onSelect(e.detail.item));
    this.tree.addEventListener('activate', (e) => this.tree.toggle(e.detail.item));
    this.editing = false;
    // Edit mode: F2 edits and Delete deletes the selected field (capture: before the tree's keys).
    this.tree.addEventListener('keydown', (e) => {
      if (!this.editing || e.altKey || e.ctrlKey || e.metaKey) return;
      const action = e.key === 'F2' ? this.actionList?.edit : e.key === 'Delete' ? this.actionList?.remove : null;
      if (!action) return;
      e.preventDefault();
      e.stopPropagation();
      action();
    }, true);
    this.actions = document.createElement('div');
    this.actions.className = 'structure-actions';
    this.actions.setAttribute('role', 'toolbar');
    this.actions.dataset.i18nAttr = 'aria-label:structure.actions';
    this.actions.hidden = true;
    this.detail = document.createElement('field-detail');
    this.detail.addEventListener('showonpage', (e) => this.#showOnPage(e.detail.fieldIndex));
    const hexHead = document.createElement('div');
    hexHead.className = 'hex-head';
    const hexTitle = document.createElement('h4');
    hexTitle.dataset.i18n = 'hex.label';
    this.settings = document.createElement('codepage-settings');
    await this.settings.attach(client, ['text']);
    this.settings.addEventListener('change', () => {
      this.hex.refresh();
      this.dispatchEvent(new CustomEvent('codepagechange', { bubbles: true }));
    });
    this.copyButton = iconButton('copy', 'hex.copy', { iconOnly: true });
    this.copyButton.disabled = true;
    this.copyButton.addEventListener('click', () => this.#copyHex());
    hexHead.append(hexTitle, this.copyButton, this.settings);
    this.hex = document.createElement('hex-view');
    const right = document.createElement('aside');
    right.className = 'structure-detail';
    right.append(this.actions, this.detail, hexHead, this.hex);
    const body = document.createElement('div');
    body.className = 'structure-body';
    body.append(this.tree, right);
    this.append(bar, body);
    applyTranslations(this);
    onLanguageChange(() => this.tree.refresh());
  }

  /**
   * Shows the structure of a document (loaded when the view is shown).
   * @param {string|null} documentId Document id.
   * @returns {void}
   */
  setDocument(documentId) {
    this.fileId = documentId;
    this.loadedFor = null;
    this.matches = null;
  }

  /**
   * Loads the tree if the document changed since it was last loaded.
   * @returns {Promise<void>} Resolves when the top level is shown.
   */
  async ensureLoaded() {
    if (this.fileId && this.loadedFor === this.fileId && this.stale) {
      await this.refresh();
      return;
    }
    if (!this.fileId || this.loadedFor === this.fileId) return;
    this.stale = false;
    const id = this.fileId;
    this.loadedFor = id;
    this.detail.show(null, null, null);
    this.hex.clear();
    this.copyButton.disabled = true;
    const group = (nodes) => (this.grouping ? groupNodes(nodes) : nodes);
    this.tree.loadChildren = async (node) => (node.type === 'group' ? node.members : group(await this.client.call('getTree', id, node.id)));
    const roots = await this.client.call('getTree', id);
    if (id === this.fileId) this.tree.roots = group(roots);
  }

  /**
   * Switches grouping of like items on or off; the tree is built again and the selected item
   * stays selected.
   * @param {boolean} on True to group.
   * @returns {Promise<void>} Resolves when the tree is shown again.
   */
  async setGrouping(on) {
    this.grouping = on;
    savePrefs({ groupStructure: on });
    this.groupButton.setAttribute('aria-pressed', String(on));
    await this.rebuild();
  }

  /**
   * Reads the tree again after an edit, undo or redo: open branches stay open and the selected
   * item stays selected with its details. While the view is hidden this waits until it is shown.
   * @returns {Promise<void>} Resolves when shown again.
   */
  async refresh() {
    if (!this.loadedFor || this.loadedFor !== this.fileId) return;
    if (!this.offsetParent) {
      this.stale = true;
      return;
    }
    this.stale = false;
    const id = this.fileId;
    const group = (nodes) => (this.grouping ? groupNodes(nodes) : nodes);
    const roots = group(await this.client.call('getTree', id));
    if (id !== this.fileId) return;
    await this.tree.reloadTree(roots);
    const selected = this.tree.items[this.tree.selectedIndex]?.node;
    if (selected) await this.#onSelect(selected, { keepScroll: true });
  }

  /**
   * Turns edit mode on or off.
   * @param {boolean} active Edit mode on.
   * @returns {void}
   */
  setEditing(active) {
    if (active === this.editing) return;
    this.editing = active;
    const selected = this.tree?.items[this.tree.selectedIndex]?.node;
    this.#showActions(selected ? (selected.type === 'group' ? selected.members[0] : selected) : null);
  }

  /**
   * Builds the tree again (e.g. after the TLE or NOP code page changed: the previews are decoded
   * anew); the selected item stays selected.
   * @returns {Promise<void>} Resolves when the tree is shown again.
   */
  async rebuild() {
    if (!this.loadedFor) return;
    const selected = this.tree.items[this.tree.selectedIndex]?.node;
    this.loadedFor = null;
    await this.ensureLoaded();
    if (!selected) return;
    const target = selected.type === 'group' ? selected.members[0] : selected;
    const ids = await this.client.call('getTreePath', this.fileId, { row: target.row });
    if (target.type === 'triplet') ids.push(target.id);
    await this.#reveal(ids);
  }

  /**
   * Opens the branches above an item, and the groups it lies in, and selects it.
   * @param {string[]} ids Node ids from the top level down to the item (getTreePath).
   * @returns {Promise<boolean>} True if the item was found.
   */
  async #reveal(ids) {
    const rowOf = (id) => this.tree.items.find((r) => r.node.id === id);
    for (const [i, id] of ids.entries()) {
      let row = rowOf(id);
      if (!row) {
        const groupRow = this.tree.items.find((r) => r.node.type === 'group' && r.node.memberIds.has(id));
        if (!groupRow) return false;
        if (!this.tree.expanded.has(groupRow.node.id)) await this.tree.toggle(groupRow.node);
        row = rowOf(id);
        if (!row) return false;
      }
      if (i < ids.length - 1 && !this.tree.expanded.has(id)) await this.tree.toggle(row.node);
    }
    const index = this.tree.items.findIndex((r) => r.node.id === ids[ids.length - 1]);
    if (index >= 0) this.tree.select(index);
    return index >= 0;
  }

  /** Closes every branch; a selected item inside a closed branch passes the selection on to its top-level item. */
  collapseAll() {
    const before = this.tree.items[this.tree.selectedIndex]?.node.id;
    this.tree.collapseAll();
    const after = this.tree.items[this.tree.selectedIndex]?.node;
    if (after && after.id !== before) this.tree.select(this.tree.selectedIndex);
    else this.#keepSelectionInView();
  }

  /** Scrolls the selected item into view after the rows above it changed. */
  #keepSelectionInView() {
    if (this.tree.selectedIndex >= 0) this.tree.mark(this.tree.selectedIndex);
  }

  /**
   * Draws one tree item: icon, short name (or triplet identifier), carried name, full name.
   * @param {object} node Tree node.
   * @param {HTMLElement} label Label element.
   * @returns {void}
   */
  #renderNode(node, label) {
    const short = document.createElement('span');
    short.className = 'node-short mono';
    const triplet = node.type === 'triplet' || node.memberType === 'triplet';
    short.textContent = triplet ? `X'${node.code}'` : node.shortName ?? `X'${node.code}'`;
    const group = node.type === 'group';
    // A group is no item of the file, only a way of showing like items together: icon and bold
    // identifier as for its items, then the count, in a dashed frame with muted text (CSS .node-group).
    const parts = [kindIcon(node.kind), short];
    if (group) {
      const count = document.createElement('span');
      count.className = 'node-count';
      count.textContent = `× ${node.count.toLocaleString()}`;
      parts.push(count);
    }
    if (node.label) {
      const name = document.createElement('span');
      name.className = 'node-name mono';
      name.textContent = node.label;
      parts.push(name);
    }
    const full = document.createElement('span');
    full.className = 'node-full';
    full.textContent = node.fullName ?? (triplet ? t('detail.unknownTriplet') : t('detail.unknownField'));
    // Previews as small badges: a TLE shows name | value and a NOP its text in place of the field
    // name (which stays in the tooltip), so the rows of a page group read like its index values;
    // a triplet keeps its name and gets what it says (FQN type | name, color, size …) after it.
    let preview = null;
    if (!group && node.tle) preview = { key: node.tle.name || '?', value: node.tle.value, color: null };
    else if (!group && node.nop !== undefined && node.nop !== null) preview = { key: null, value: node.nop, color: null };
    else if (!group && node.preview) preview = node.preview;
    const replaces = Boolean(node.tle || (node.nop !== undefined && node.nop !== null));
    if (!(preview && replaces)) parts.push(full);
    if (preview) parts.push(previewBadge(preview));
    // Pending changes (US5, FR-043): deleted, deactivated (becomes a NOP) or changed.
    if (node.edit) {
      const mark = document.createElement('span');
      mark.className = 'node-edit';
      mark.textContent = t(`structure.edit.${node.edit}`);
      parts.push(mark);
    }
    label.className = `node-label kind-${node.kind}${group ? ' node-group' : ''}${node.edit ? ` edit-${node.edit}` : ''}`;
    label.replaceChildren(...parts);
    const said = preview ? `: ${preview.key ? `${preview.key} = ` : ''}${preview.value}` : '';
    label.title = group
      ? t('structure.groupTitle', { count: node.count.toLocaleString(), name: `${short.textContent} ${full.textContent}` })
      : `${short.textContent} ${node.label} ${full.textContent}${said}`.replace(/\s+/g, ' ').trim();
  }

  /**
   * Shows the details and bytes of the selected item.
   * @param {object} node Tree node.
   * @returns {Promise<void>} Resolves when shown.
   */
  async #onSelect(selected, { keepScroll = false } = {}) {
    // A group shows its first item.
    const node = selected.type === 'group' ? selected.members[0] : selected;
    if (node.pageNumber && !keepScroll) this.dispatchEvent(new CustomEvent('pageselect', { detail: { page: node.pageNumber } }));
    const token = (this.selectToken = (this.selectToken ?? 0) + 1);
    this.copyButton.disabled = true;
    this.#showActions(node);
    // A field pending changes add has no row of the file: its key instead (edit mode).
    const added = node.row === null;
    const [field, location, path, xmp] = await Promise.all([
      this.client.call('getField', this.fileId, node.row, node.key ?? null),
      added ? null : this.client.call('locate', this.fileId, node.row),
      added ? this.#parentNames(node.parentRow) : this.#pathNames(node),
      node.type === 'field' && !added ? this.client.call('getFieldXmp', this.fileId, node.row).catch(() => []) : [],
    ]);
    if (token !== this.selectToken) return;
    this.detail.show(node, field, location, path, xmp);
    // In edit mode the bytes are those of the copy.
    const target = this.editing ? { row: node.row, key: node.key ?? null } : null;
    await this.hex.show(this.client, this.fileId, node.offset ?? 0, node.length, target);
    if (token === this.selectToken) this.copyButton.disabled = false;
  }

  /**
   * Names a Begin field and the items above it.
   * @param {number} row Begin row (-1: the top level).
   * @returns {Promise<string[]>} Names, outermost first.
   */
  async #parentNames(row) {
    if (row === undefined || row < 0) return [];
    return this.#pathNames({ type: 'begin', row });
  }

  /**
   * Shows what can be done with the selected field in edit mode (the bar above the details).
   * @param {object|null} node Tree node.
   * @returns {Promise<void>} Resolves when shown.
   */
  async #showActions(node) {
    const token = (this.actionToken = (this.actionToken ?? 0) + 1);
    this.actionList = null;
    const buttons = [];
    const list = {};
    const add = (iconName, key, run, what = '') => {
      const button = iconButton(iconName, key);
      applyTranslations(button);
      if (what) button.setAttribute('aria-label', `${t(key)}: ${what}`);
      button.addEventListener('click', () => run());
      buttons.push(button);
      return run;
    };
    // Whatever was deleted or removed on its own can be brought back: a TLE, a NOP, a page
    // element, a page or a document (a field inside something removed: that comes back first).
    if (this.editing && node?.type === 'field' && node.edit === 'deleted' && node.row !== null) {
      const tle = node.tle ? await this.client.call('getTleOfField', this.fileId, { row: node.row }).catch(() => null) : null;
      const target = tle?.value === null ? null : await this.client.call('getRestorable', this.fileId, node.row).catch(() => null);
      const what = tle ? `TLE ${tle.name}` : this.#nodeName(node);
      const label = t('structure.restoreLabel', { what });
      if (tle?.value === null && !tle.inRemoved) list.restore = add('undo', 'structure.action.restore', () => this.#act('restoreTles', [[tle.id], label]), what);
      else if (target) list.restore = add('undo', 'structure.action.restore', () => this.#act('restoreRemoved', [target, label], 'structure.restored'), what);
    } else if (this.editing && node?.type === 'field' && node.edit !== 'deleted') {
      const id = this.fileId;
      const target = { row: node.row, key: node.key ?? null };
      if (node.tle) {
        const tle = await this.client.call('getTleOfField', id, target).catch(() => null);
        if (tle && tle.value !== null) {
          list.edit = add('edit', 'structure.action.edit', () => this.#editTle(tle), `TLE ${tle.name}`);
          if (tle.value !== '') add('eraser', 'structure.action.empty', () => this.#act('setTleValues', [[{ id: tle.id, value: '' }], `TLE ${tle.name}: ""`]), `TLE ${tle.name}`);
          list.remove = add('trash', 'structure.action.delete', () => this.#act('setTleValues', [[{ id: tle.id, value: null }], `TLE ${tle.name} ✕`]), `TLE ${tle.name}`);
        }
      } else if (node.nop !== undefined && node.nop !== null) {
        const nopId = node.key ?? node.row;
        list.edit = add('edit', 'structure.action.edit', () => this.#editNop(nopId), 'NOP');
        list.remove = add('trash', 'structure.action.delete', () => this.#act('deleteNops', [[nopId], `NOP ${this.#where(node)} ✕`]), 'NOP');
      } else if (node.row !== null) {
        // A page or document (Begin field): removed in the copy, as from the thumbnails or the editor of documents and pages.
        const removable = await this.client.call('getRemovable', id, node.row).catch(() => null);
        if (removable?.page) {
          const page = removable.page;
          list.remove = add('trash', 'structure.action.removePage', () => this.#act('removePages', [[page], t('removeEdit.pagesLabel', { pages: String(page) })], 'removeEdit.pagesDone'), node.label || String(page));
        } else if (removable?.document) {
          const name = node.label || String(removable.document);
          list.remove = add('trash', 'structure.action.removeDocument', () => this.#act('removeDocuments', [[removable.document], t('removeEdit.documentLabel', { name })], () => t('removeEdit.documentDone', { name })), name);
        }
        const found = await this.client.call('getContentElement', id, node.row).catch(() => null);
        if (found) {
          const { page, element: e } = found;
          const what = `${t(`contentEdit.type.${e.type}`)}${e.name ? ` ${e.name}` : ''}`;
          if (!e.state) {
            add('notApplicable', 'contentEdit.deactivate', () => this.#act('deactivateContent', [page, [e.id], t('contentEdit.deactivateLabel', { what, page })], 'contentEdit.deactivated'), what);
            list.remove = add('trash', 'contentEdit.delete', () => this.#act('deleteContent', [page, [e.id], t('contentEdit.deleteLabel', { what, page })], 'contentEdit.deleted'), what);
          } else if (e.state === 'deactivated') {
            add('undo', 'contentEdit.activate', () => this.#act('activateContent', [page, [e.id], t('contentEdit.activateLabel', { what, page })], 'contentEdit.activated'), what);
          }
        }
      }
    }
    if (token !== this.actionToken) return;
    this.actionList = list;
    this.actions.replaceChildren(...buttons);
    this.actions.hidden = !buttons.length;
  }

  /**
   * The name of a field for labels: short name and the name it carries.
   * @param {object} node Tree node.
   * @returns {string} E.g. "BPG PAGE0001".
   */
  #nodeName(node) {
    return [node.shortName ?? `X'${node.code}'`, node.label, node.nop ?? ''].filter(Boolean).join(' ');
  }

  /**
   * Where a field is, for the change list.
   * @param {object} node Tree node.
   * @returns {string} Offset, or the page of an added field.
   */
  #where(node) {
    if (node.offset !== null && node.offset !== undefined) return t('nopEdit.atOffset', { offset: node.offset });
    return node.pageNumber ? t('nopEdit.onPage', { page: node.pageNumber }) : t('nopEdit.new');
  }

  /**
   * Runs an edit in the worker and tells the viewer (which updates every view, this one too).
   * @param {string} method Worker method.
   * @param {Array} args Arguments after the file id.
   * @param {string|Function|null} [done] Message key (count) or function (worker answer) for
   *   edits of pages, documents and content, null for TLE and NOP edits.
   * @returns {Promise<void>} Resolves when done; errors are shown in the status bar.
   */
  async #act(method, args, done = null) {
    try {
      await this.#edit(method, args, done);
    } catch (e) {
      this.app.setStatus(errorText(e));
    }
  }

  /**
   * Runs an edit in the worker and tells the viewer; errors are thrown (dialogs show them).
   * @param {string} method Worker method.
   * @param {Array} args Arguments after the file id.
   * @param {string|Function|null} [done] Message key or function for edits of pages, documents
   *   and content (all views are drawn again), null for TLE and NOP edits.
   * @returns {Promise<void>} Resolves when done.
   */
  async #edit(method, args, done = null) {
    const result = await this.client.call(method, this.fileId, ...args);
    const count = result?.touched ?? 0;
    const message = typeof done === 'function' ? done(result) : done ? t(done, { count }) : t('structure.edited');
    this.dispatchEvent(new CustomEvent('structureedit', { bubbles: true, detail: { message, content: Boolean(done) } }));
  }

  /**
   * Changes the value of a TLE (FR-010).
   * @param {{id: string, name: string, value: string}} tle TLE (getTleOfField).
   * @returns {Promise<void>} Resolves when the dialog is closed.
   */
  async #editTle(tle) {
    await formDialog({
      title: t('structure.editTleTitle', { name: tle.name }),
      fields: [{ key: 'value', label: t('tleEdit.value'), type: 'text', value: tle.value }],
      submit: async (v) => {
        if (v.value === tle.value) return;
        await this.#edit('setTleValues', [[{ id: tle.id, value: v.value }], `TLE ${tle.name}: ${v.value}`]);
      },
    });
  }

  /**
   * Changes the text of a NOP (FR-020).
   * @param {number|string} id NOP (row, or key of an added NOP).
   * @returns {Promise<void>} Resolves when the dialog is closed.
   */
  async #editNop(id) {
    try {
      await nopTextDialog(this.client, this.fileId, id, (text) => this.#edit('setNopText', [[id], text, `NOP: ${printableLabel(text)}`]));
    } catch (e) {
      this.app.setStatus(errorText(e));
    }
  }

  /**
   * Copies the raw bytes of the selected item (a triplet, or a whole field) to the clipboard as
   * one hex string, e.g. "0C028BC1C6D7F0F0F0F0F1", and confirms it in the status bar.
   * @returns {Promise<void>} Resolves when copied.
   */
  async #copyHex() {
    const hex = this.hex.hexString();
    if (!hex) return;
    try {
      await navigator.clipboard.writeText(hex);
      this.app.setStatus(t('hex.copied', { count: hex.length / 2 }));
    } catch {
      this.app.setStatus(t('hex.copyFailed'));
    }
  }

  /**
   * Names the items above a node (from the rows of the tree that are open).
   * @param {object} node Tree node.
   * @returns {Promise<string[]>} Names, outermost first.
   */
  async #pathNames(node) {
    const ids = await this.client.call('getTreePath', this.fileId, { row: node.row });
    if (node.type === 'field') ids.pop();
    const byId = new Map(this.tree.items.map((r) => [r.node.id, r.node]));
    return ids.map((id) => byId.get(id)).filter(Boolean).map((n) => [n.shortName, n.label].filter(Boolean).join(' '));
  }

  /**
   * Selects a field: opens the branches above it and selects it.
   * @param {number} row Field row.
   * @returns {Promise<void>} Resolves when selected.
   */
  async selectField(row) {
    await this.ensureLoaded();
    await this.#reveal(await this.client.call('getTreePath', this.fileId, { row }));
  }

  /**
   * Selects a page (thumbnail clicks).
   * @param {number} pageNumber Page number.
   * @returns {Promise<void>} Resolves when the page is selected.
   */
  async inspectPage(pageNumber) {
    await this.ensureLoaded();
    await this.#reveal(await this.client.call('getTreePath', this.fileId, { pageNumber }));
  }

  /**
   * Finds the next or previous field whose type (short name, full name, identifier) or shown text
   * (name it carries, TLE name and value, NOP text) contains the text in the find box, from the
   * selected item on, wrapping around. The first search in a file reads the fields' texts.
   * @param {number} direction 1 or −1.
   * @returns {Promise<void>} Resolves when selected.
   */
  async #find(direction) {
    const text = this.findInput.value.trim();
    if (!text || !this.fileId) return;
    if (!this.matches) {
      const { fileId } = this;
      this.findCount.textContent = t('structure.searching');
      const rows = await this.client.call('findFields', fileId, text);
      if (fileId !== this.fileId || text !== this.findInput.value.trim()) return;
      this.matches = rows;
    }
    const m = this.matches;
    if (!m.length) {
      this.findCount.textContent = t('search.none');
      return;
    }
    const current = this.tree.items[this.tree.selectedIndex]?.node.row ?? -1;
    let i = direction > 0 ? m.findIndex((r) => r > current) : m.findLastIndex((r) => r < current);
    if (i < 0) i = direction > 0 ? 0 : m.length - 1;
    this.findCount.textContent = t('search.position', { index: i + 1, count: m.length });
    await this.selectField(m[i]);
  }

  /** Selects the field at the byte offset in the offset box. */
  async #jumpToOffset() {
    const text = this.offsetInput.value.trim();
    const value = /^(0x|x')/i.test(text) ? Number.parseInt(text.replace(/^(0x|x')/i, '').replace(/'$/, ''), 16) : Number(text);
    this.offsetInput.setCustomValidity(Number.isFinite(value) && value >= 0 ? '' : t('fields.offsetInvalid'));
    if (!this.offsetInput.reportValidity() || !this.fileId) return;
    const row = await this.client.call('findFieldAtOffset', this.fileId, value);
    if (row === null) {
      this.app.setStatus(t('fields.offsetNotFound', { offset: value }));
      return;
    }
    await this.selectField(row);
  }

  /**
   * Asks to show the page of a field with the field's object highlighted.
   * @param {number} row Field row.
   * @returns {Promise<void>} Resolves when asked.
   */
  async #showOnPage(row) {
    const { pageNumber, sourceField, textField, dataField } = await this.client.call('locate', this.fileId, row);
    if (!pageNumber) return;
    // A PTX field marks only its own text, not the whole text object.
    const marked = textField ?? dataField ?? sourceField;
    this.dispatchEvent(new CustomEvent('showonpage', { detail: { page: pageNumber, highlight: marked === null ? null : new Set([marked]) } }));
  }
}

customElements.define('structure-view', StructureView);

/**
 * Builds the preview badge of a tree item: an optional key on a muted ground (TLE name, FQN type,
 * color space), an optional color swatch, then the value (cut with an ellipsis when the row is too
 * narrow). An empty value after a key is left out and the badge marked; without a key it shows
 * as a dash.
 * @param {{key: string|null, value: string, color: string|null}} preview Preview.
 * @returns {HTMLElement} Badge.
 */
function previewBadge({ key, value, color }) {
  const badge = document.createElement('span');
  badge.className = 'node-badge';
  if (key) {
    const name = document.createElement('span');
    name.className = 'node-badge-key';
    name.textContent = key;
    badge.append(name);
    // A key without a value (a TLE with an empty attribute value) shows only the key, marked.
    if (!value) {
      badge.classList.add('no-value');
      return badge;
    }
  }
  const text = document.createElement('span');
  text.className = `node-badge-value${value ? '' : ' empty'}`;
  if (color) {
    const swatch = document.createElement('span');
    swatch.className = 'node-badge-swatch';
    swatch.style.background = color;
    text.append(swatch);
  }
  text.append(value || '–');
  badge.append(text);
  return badge;
}
