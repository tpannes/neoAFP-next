/**
 * <edit-bar>: edit mode (feature 002-afp-editor, FR-001–FR-008, contracts/ui.md). The switch is in
 * the settings menu; it belongs to neoAFP, not to a file: once on, it stays on until the user
 * turns it off, also after saving and when another file is shown. While it is on, this bar lies
 * below the top bar in every view of the AFP-Viewer: it names the file being edited and offers
 * the editors of documents and pages and of page content (event `openeditor`, detail:
 * { editor: 'pages'|'content' }), Undo, Redo, Discard and Save copy (screen readers hear the
 * number of pending changes).
 *
 * Only one file is edited at a time (FR-002a): while another file than the shown one has pending
 * changes, the bar names that file and offers to save or discard them; until then the shown
 * file can only be viewed.
 *
 * Turning editing off, or leaving the page, with pending changes asks first. Saving builds the
 * copy in the worker and saves it with the browser's save dialog where there is one, else as a
 * download; the original file is only read. The copy then opens like any file (FR-004a).
 *
 * Events: `editmodechange` (detail: { active }) when the shown file can or can no longer be
 * edited, `editsreset` after Undo, Redo or Discard (the views reload their edited state),
 * `pendingchange` (detail: { fileId, count }) when the number of pending changes of a file
 * changes (the file dropdown marks the edited file), `statechange` after every update (the
 * settings menu). `onCopy` (set by the AFP-Viewer) shows a saved copy.
 */

import { t, applyTranslations, onLanguageChange } from '../i18n/i18n.js';
import { icon, iconButton } from '../icons.js';
import { saveBlob } from '../download.js';
import { formDialog, confirmDialog, errorText, shownError } from './edit-dialog.js';

const NO_EDITS = { active: false, count: 0, redoCount: 0, changes: [], copyName: '' };

export class EditBar extends HTMLElement {
  /**
   * Connects the bar.
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @param {HTMLElement} app Application frame (status messages, active screen).
   * @returns {void}
   */
  attach(client, app) {
    this.client = client;
    this.app = app;
    /** Edit mode, as chosen by the user. */
    this.on = false;
    this.fileId = null;
    this.fileName = '';
    this.state = NO_EDITS;
    /** Another file with pending changes: { fileId, name, count }, or null. */
    this.other = null;
    /** Pending changes per file, for the marks and the warning when the page is left. */
    this.pending = new Map();
    /** Saved copies that are open: their file handle, or the copy itself when it was downloaded. */
    this.copies = new Map();
    /** @type {(file: object, show: boolean, replaced: string[]) => Promise<void>} */
    this.onCopy = async () => {};
    this.hidden = true;
    this.className = 'edit-bar';
    this.setAttribute('role', 'group');
    this.dataset.i18nAttr = 'aria-label:edit.mode';
    this.label = document.createElement('span');
    this.label.className = 'edit-bar-label';
    this.live = document.createElement('span');
    this.live.className = 'visually-hidden';
    this.live.setAttribute('aria-live', 'polite');
    this.undoButton = iconButton('undo', 'edit.undo', { iconOnly: true });
    this.undoButton.addEventListener('click', () => this.#run('undo', this.fileId));
    this.redoButton = iconButton('redo', 'edit.redo', { iconOnly: true });
    this.redoButton.addEventListener('click', () => this.#run('redo', this.fileId));
    this.discardButton = iconButton('discardAll', 'edit.discard');
    this.discardButton.addEventListener('click', () => this.#discard());
    this.saveButton = iconButton('save', 'edit.save', { className: 'primary' });
    this.saveButton.addEventListener('click', () => this.#save());
    // The editors of documents and pages and of page content (dialogs; feature 002, 3.0).
    this.pagesButton = iconButton('pages', 'edit.pagesEditor');
    this.pagesButton.addEventListener('click', () => this.dispatchEvent(new CustomEvent('openeditor', { detail: { editor: 'pages' } })));
    this.contentButton = iconButton('layers', 'edit.contentEditor');
    this.contentButton.addEventListener('click', () => this.dispatchEvent(new CustomEvent('openeditor', { detail: { editor: 'content' } })));
    const spacer = document.createElement('span');
    spacer.className = 'spacer';
    this.append(icon('edit'), this.label, this.pagesButton, this.contentButton, spacer, this.undoButton, this.redoButton, this.discardButton, this.saveButton, this.live);
    applyTranslations(this);
    onLanguageChange(() => this.render());
    window.addEventListener('beforeunload', (e) => {
      if ([...this.pending.values()].some((n) => n > 0)) e.preventDefault();
    });
    this.render();
  }

  /**
   * Shows the edit state of another file.
   * @param {string|null} fileId File id.
   * @param {string} [name] File name.
   * @returns {Promise<void>} Resolves when shown.
   */
  async setDocument(fileId, name = '') {
    this.fileId = fileId;
    this.fileName = name;
    await this.refresh();
  }

  /**
   * Reads the edit state of the shown file from the worker (after every edit). While edit mode
   * is on, this makes the shown file the edited one, unless another file has pending changes.
   * @returns {Promise<void>} Resolves when shown.
   */
  async refresh() {
    const { fileId, on } = this;
    let state = NO_EDITS;
    let other = null;
    if (fileId) {
      try {
        state = await this.client.call(on ? 'startEdit' : 'getEditState', fileId);
      } catch (e) {
        if (e.code !== 'otherFileEditing') throw e;
        other = { fileId: e.fileId, name: e.fileName, count: e.count };
      }
    }
    // Another file was shown, or the switch used, meanwhile: that call shows the state.
    if (fileId !== this.fileId || on !== this.on) return;
    const wasActive = this.state.active;
    this.state = state;
    this.other = other;
    const counts = new Map([...this.pending.keys()].map((id) => [id, 0]));
    if (fileId) counts.set(fileId, state.count);
    if (other) counts.set(other.fileId, other.count);
    for (const [id, count] of counts) {
      if ((this.pending.get(id) ?? 0) !== count) this.dispatchEvent(new CustomEvent('pendingchange', { detail: { fileId: id, count } }));
      if (count) this.pending.set(id, count); else this.pending.delete(id);
    }
    this.render();
    if (state.active !== wasActive) this.dispatchEvent(new CustomEvent('editmodechange', { detail: { active: state.active } }));
  }

  /** @returns {boolean} Whether the shown file can be edited. */
  get active() {
    return this.state.active;
  }

  /** @returns {{fileId: string, name: string, count: number}} The file with the pending changes. */
  #target() {
    return this.other ?? { fileId: this.fileId, name: this.fileName, count: this.state.count };
  }

  /** Updates the controls (also called when the frame shows another screen). */
  render() {
    const { count, redoCount } = this.state;
    const target = this.#target();
    this.hidden = !this.on || !this.fileId || this.app.activeScreen === 'resources';
    this.classList.toggle('blocked', Boolean(this.other));
    this.label.textContent = this.other ? t('edit.otherFile', { name: this.other.name, count: this.other.count })
      : t('edit.editing', { name: this.fileName });
    this.label.title = this.label.textContent;
    this.undoButton.hidden = this.redoButton.hidden = Boolean(this.other);
    this.pagesButton.hidden = this.contentButton.hidden = Boolean(this.other);
    this.undoButton.disabled = count === 0;
    this.redoButton.disabled = !redoCount;
    this.discardButton.disabled = target.count === 0;
    // A downloaded copy can be saved again: neoAFP cannot see whether the download was stored.
    this.saveButton.disabled = target.count === 0 && !this.copies.get(target.fileId)?.blob;
    this.live.textContent = this.hidden ? '' : this.other ? this.label.textContent : t('edit.pending', { count });
    this.dispatchEvent(new CustomEvent('statechange'));
  }

  /**
   * Turns edit mode on or off (off with pending changes only after confirmation).
   * @param {boolean} on True to turn it on.
   * @returns {Promise<void>} Resolves when done.
   */
  async setOn(on) {
    if (on === this.on) return;
    if (!on) {
      const target = this.#target();
      if (target.count && !(await this.#confirmDiscard(target))) return;
      if (target.fileId) await this.client.call('stopEdit', target.fileId, { discard: true });
      if (target.count && target.fileId === this.fileId) this.dispatchEvent(new CustomEvent('editsreset'));
    }
    this.on = on;
    await this.refresh();
  }

  /**
   * Asks whether all changes of a file are to be discarded.
   * @param {{name: string, count: number}} target File.
   * @returns {Promise<boolean>} True to discard them.
   */
  #confirmDiscard({ name, count }) {
    return confirmDialog(t('edit.confirmDiscard', { name, count }), t('edit.discard'));
  }

  /**
   * Runs Undo, Redo or Discard in the worker.
   * @param {'undo'|'redo'|'discardChanges'} method Worker method.
   * @param {string} fileId File id.
   * @returns {Promise<void>} Resolves when the views are told.
   */
  async #run(method, fileId) {
    await this.client.call(method, fileId);
    await this.refresh();
    this.dispatchEvent(new CustomEvent('editsreset'));
  }

  /** Discards all changes after confirmation. */
  async #discard() {
    const target = this.#target();
    if (await this.#confirmDiscard(target)) await this.#run('discardChanges', target.fileId);
  }

  /**
   * What saving does besides the changes (FR-006, FR-006a): document index entries adjusted to
   * the copy, and references that stay unchanged and may not match the copy.
   * @param {{indexUpdates: object[], taggingUpdates?: number, unsatisfiedRefs: object[]}} prepared Result of prepareCopy.
   * @returns {HTMLElement|undefined} Notes for the save dialog, or nothing to say.
   */
  #referenceNotes(prepared) {
    const refs = prepared.unsatisfiedRefs.filter((r) => r.kind !== 'separateIndex');
    const separate = prepared.unsatisfiedRefs.some((r) => r.kind === 'separateIndex');
    const problems = prepared.problems ?? [];
    const orphans = prepared.orphanResources ?? [];
    if (!prepared.indexUpdates.length && !prepared.taggingUpdates && !refs.length && !separate && !problems.length && !orphans.length) return undefined;
    const box = document.createElement('div');
    box.className = 'edit-dialog-notes';
    const line = (text, className = 'edit-dialog-intro') => {
      const p = document.createElement('p');
      p.className = className;
      p.textContent = text;
      box.append(p);
    };
    // Fields that would break the copy: saving is refused (FR-009b).
    if (problems.length) {
      line(t('edit.saveBlocked'), 'edit-dialog-intro error');
      const list = document.createElement('ul');
      for (const p of problems.slice(0, 20)) {
        const li = document.createElement('li');
        li.textContent = t(`edit.problem.${p.reason}`, { offset: `X'${p.offset.toString(16).toUpperCase()}'` });
        list.append(li);
      }
      box.append(list);
    }
    if (prepared.indexUpdates.length) line(t('edit.indexAdjusted', { count: prepared.indexUpdates.length }));
    if (prepared.taggingUpdates) line(t('edit.taggingAdjusted', { count: prepared.taggingUpdates }));
    if (refs.length) {
      line(t('edit.refsKept', { count: refs.length }));
      const list = document.createElement('ul');
      for (const r of refs.slice(0, 20)) {
        const li = document.createElement('li');
        li.textContent = referenceText(r);
        list.append(li);
      }
      if (refs.length > 20) {
        const li = document.createElement('li');
        li.textContent = '…';
        list.append(li);
      }
      box.append(list);
    }
    if (separate) line(t('edit.ref.separateIndex'));
    if (orphans.length) line(t('edit.orphanIntro', { count: orphans.length }));
    return box;
  }

  /**
   * Passes the copy through while it is written and shows how much is written, at most four
   * times a second (SC-006: progress at least every second; writing hundreds of megabytes takes
   * seconds).
   * @param {number} total Size of the copy in bytes.
   * @returns {TransformStream<Uint8Array, Uint8Array>} The counting stream.
   */
  #writeProgress(total) {
    let done = 0;
    let shown = 0;
    return new TransformStream({
      transform: (chunk, controller) => {
        done += chunk.byteLength;
        const now = performance.now();
        if (now - shown >= 250) {
          shown = now;
          this.app.setStatus(t('edit.savingProgress', { percent: total ? Math.floor((done * 100) / total) : 100 }));
        }
        controller.enqueue(chunk);
      },
    });
  }

  /**
   * Saves the copy: asks for the name, builds it in the worker, saves it and opens it. Saved from
   * the notice about another file, the shown file stays in view.
   */
  async #save() {
    const target = this.#target();
    const { fileId } = target;
    if (!target.count) {
      const { blob, name } = this.copies.get(fileId) ?? {};
      if (blob) saveBlob(blob, name);
      return;
    }
    const show = !this.other;
    const picker = typeof window.showSaveFilePicker === 'function';
    let prepared;
    try {
      prepared = await this.client.call('prepareCopy', fileId);
    } catch (e) {
      this.app.setStatus(errorText(e));
      return;
    }
    let opened = null;
    let message = null;
    const orphans = prepared.orphanResources ?? [];
    await formDialog({
      title: t('edit.saveTitle'),
      intro: `${t('edit.saveNote', { count: target.count })}${picker ? ` ${t('edit.saveNewName')}` : ''}`,
      body: this.#referenceNotes(prepared),
      fields: [
        { key: 'name', label: t('edit.saveName'), type: 'text', value: prepared.name },
        // Inline resources only removed pages or documents used (FR-033): kept unless ticked.
        // With two or more, one box ticks them all.
        ...(orphans.length > 1 ? [{ key: 'orphanAll', type: 'checkbox', value: false, group: 'orphans', groupAll: true,
          label: t('edit.orphanAll', { count: orphans.length }) }] : []),
        ...orphans.map((r, k) => ({ key: `orphan${k}`, type: 'checkbox', value: false, group: 'orphans',
          label: t('edit.orphanResource', { name: r.name, type: t(`resource.type.${r.type}`) }) })),
      ],
      okLabel: t('edit.save'),
      submit: async ({ name, orphanAll, ...ticked }) => {
        const removeResources = orphans.filter((r, k) => ticked[`orphan${k}`]).map((r) => r.id);
        if (prepared.problems?.length) throw shownError(t('edit.saveBlocked'));
        const fileName = name.trim() || prepared.name;
        // The save dialog needs the click that opened it, so it comes before the copy is built.
        let handle = null;
        if (picker) {
          this.#refuseOpenName(fileName, fileId);
          try {
            handle = await window.showSaveFilePicker({ suggestedName: fileName });
          } catch (e) {
            if (e.name === 'AbortError') throw shownError(t('edit.saveCancelled'));
            handle = null;
          }
          // Before anything is written: the name may have been changed in the save dialog.
          if (handle) this.#refuseOpenName(handle.name, fileId);
        }
        this.app.setStatus(t('edit.saving'));
        const { blob } = await this.client.call('buildCopy', fileId, { removeResources });
        if (handle) {
          const writable = await handle.createWritable();
          await blob.stream().pipeThrough(this.#writeProgress(blob.size)).pipeTo(writable);
        } else {
          saveBlob(blob, fileName);
        }
        const savedName = handle?.name ?? fileName;
        // The file as it is on the disk now, or the copy in memory after a download.
        try {
          const file = await this.app.openCopy(fileId, handle ? await handle.getFile() : blob, savedName);
          opened = { file, handle, blob: handle ? null : blob, name: savedName };
          message = t(handle ? 'edit.saved' : 'edit.savedDownload', { name: savedName });
        } catch (e) {
          message = t('edit.copyNotOpened', { name: savedName, message: errorText(e) });
        }
      },
    }).catch((e) => this.app.setStatus(errorText(e)));
    if (opened) {
      const replaced = await this.#replacedCopies(opened.handle);
      this.copies.set(opened.file.id, opened);
      await this.onCopy(opened.file, show, replaced);
    }
    if (message) this.app.setStatus(message);
  }

  /**
   * Refuses to save under the name of the original or of another file the user opened (FR-004:
   * none of them is ever written to). The browser does not tell where an opened file lies, so the
   * name decides, also for a file in another folder. Earlier copies may be replaced, except the
   * one being edited: the new copy is made from it.
   * @param {string} name Name for the copy.
   * @param {string} fileId The edited file.
   * @returns {void}
   * @throws {Error} Message for the save dialog.
   */
  #refuseOpenName(name, fileId) {
    const wanted = name.toLowerCase();
    for (const file of this.app.files.values()) {
      if (file.name.split('/').pop().toLowerCase() !== wanted) continue;
      if (file.id === fileId || !this.copies.has(file.id)) throw shownError(t('edit.error.nameOpen', { name }));
    }
  }

  /**
   * Open copies whose file was just overwritten by a new copy; their content no longer exists.
   * @param {FileSystemFileHandle|null} handle File the new copy was written to.
   * @returns {Promise<string[]>} File ids.
   */
  async #replacedCopies(handle) {
    const ids = [];
    for (const [id, copy] of this.copies) {
      if (handle && copy.handle && await handle.isSameEntry(copy.handle)) ids.push(id);
    }
    return ids;
  }
}

/**
 * One reference of the save dialog as text (FR-006).
 * @param {{kind: string, name?: string, reason?: string, pageNumber?: number|null}} r Reference
 *   (prepareCopy).
 * @returns {string} Text.
 */
function referenceText(r) {
  if (r.kind === 'indexEntry') {
    const reason = t(`edit.indexReason.${r.reason}`);
    return r.name ? t('edit.ref.indexEntry', { name: r.name, reason }) : t('edit.ref.indexEntryNoName', { reason });
  }
  if (r.kind === 'afpTag') return t(`edit.ref.afpTag.${r.reason}`, { page: r.pageNumber ?? '–' });
  if (r.kind === 'link') return t('edit.ref.link', { name: r.name });
  if (r.kind === 'documentTle') return t('edit.ref.documentTle', { count: r.count });
  if (r.kind === 'damagedInput') return t('edit.ref.damagedInput');
  if (r.kind === 'characterSetUnchecked') return t('edit.ref.characterSetUnchecked', { count: r.count });
  return r.kind;
}

customElements.define('edit-bar', EditBar);
