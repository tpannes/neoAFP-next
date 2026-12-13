/**
 * <edit-bar>: edit mode of the shown AFP file (feature 002-afp-editor, FR-001–FR-008,
 * contracts/ui.md), in the toolbar of the TLE view (editing covers only TLEs). An on/off switch turns editing on and off
 * for this file only; while it is on, the bar shows Undo, Discard and Save copy (screen readers
 * hear the number of pending changes). Turning editing off, or leaving the page, with pending
 * changes asks first. Saving builds the copy in the worker and saves it with the browser's save
 * dialog where there is one, else as a download; the original file is only read.
 *
 * Events: `editmodechange` (detail: { active }) when the switch changes, `editsreset` after
 * Undo or Discard (the views reload their edited state), `pendingchange` (detail: { fileId,
 * count }) when the number of pending changes of a file changes (the file dropdown marks
 * edited files).
 */

import { t, applyTranslations, onLanguageChange } from '../i18n/i18n.js';
import { iconButton } from '../icons.js';
import { saveBlob } from '../download.js';
import { formDialog, confirmDialog, errorText } from './edit-dialog.js';

export class EditBar extends HTMLElement {
  /**
   * Connects the bar.
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @param {HTMLElement} app Application frame (status messages).
   * @returns {void}
   */
  attach(client, app) {
    this.client = client;
    this.app = app;
    this.fileId = null;
    this.state = { active: false, count: 0, changes: [], copyName: '' };
    /** Pending changes per file, for the warning when the page is left. */
    this.pending = new Map();
    this.className = 'edit-bar';
    // The switch: a track with a sliding knob and the label "Edit".
    this.toggle = document.createElement('button');
    this.toggle.type = 'button';
    this.toggle.className = 'edit-toggle';
    this.toggle.setAttribute('role', 'switch');
    this.toggle.setAttribute('aria-checked', 'false');
    this.toggle.dataset.i18nAttr = 'title:edit.modeTitle';
    const track = document.createElement('span');
    track.className = 'switch-track';
    track.setAttribute('aria-hidden', 'true');
    track.append(document.createElement('span'));
    const label = document.createElement('span');
    label.dataset.i18n = 'edit.mode';
    this.toggle.append(track, label);
    this.toggle.addEventListener('click', () => this.#toggle());
    this.live = document.createElement('span');
    this.live.className = 'visually-hidden';
    this.live.setAttribute('aria-live', 'polite');
    this.undoButton = iconButton('undo', 'edit.undo', { iconOnly: true });
    this.undoButton.addEventListener('click', () => this.#run('undo'));
    this.redoButton = iconButton('redo', 'edit.redo', { iconOnly: true });
    this.redoButton.addEventListener('click', () => this.#run('redo'));
    this.discardButton = iconButton('discardAll', 'edit.discard', { iconOnly: true });
    this.discardButton.addEventListener('click', () => this.#discard());
    this.saveButton = iconButton('save', 'edit.save', { className: 'primary' });
    this.saveButton.addEventListener('click', () => this.#save());
    this.tools = document.createElement('span');
    this.tools.className = 'edit-tools';
    this.tools.append(this.undoButton, this.redoButton, this.discardButton, this.saveButton);
    this.append(this.toggle, this.tools, this.live);
    applyTranslations(this);
    onLanguageChange(() => this.#render());
    window.addEventListener('beforeunload', (e) => {
      if ([...this.pending.values()].some((n) => n > 0)) e.preventDefault();
    });
    this.#render();
  }

  /**
   * Shows the edit state of another file.
   * @param {string|null} fileId File id.
   * @returns {Promise<void>} Resolves when shown.
   */
  async setDocument(fileId) {
    this.fileId = fileId;
    await this.refresh();
  }

  /**
   * Reads the edit state of the shown file from the worker (after every edit).
   * @returns {Promise<void>} Resolves when shown.
   */
  async refresh() {
    if (!this.fileId) {
      this.state = { active: false, count: 0, changes: [], copyName: '' };
    } else {
      this.state = await this.client.call('getEditState', this.fileId);
      if ((this.pending.get(this.fileId) ?? 0) !== this.state.count) {
        this.dispatchEvent(new CustomEvent('pendingchange', { bubbles: true, detail: { fileId: this.fileId, count: this.state.count } }));
      }
      this.pending.set(this.fileId, this.state.count);
    }
    this.#render();
  }

  /** @returns {boolean} Whether the shown file is in edit mode. */
  get active() {
    return this.state.active;
  }

  /** Updates the controls. */
  #render() {
    const { active, count } = this.state;
    this.hidden = !this.fileId;
    this.toggle.setAttribute('aria-checked', String(active));
    this.tools.hidden = !active;
    this.undoButton.disabled = count === 0;
    this.redoButton.disabled = !this.state.redoCount;
    this.discardButton.disabled = count === 0;
    this.saveButton.disabled = count === 0;
    this.live.textContent = active ? t('edit.pending', { count }) : '';
  }

  /** Turns edit mode on or off (off with pending changes only after confirmation). */
  async #toggle() {
    if (!this.fileId) return;
    if (this.state.active) {
      if (this.state.count && !(await confirmDialog(t('edit.confirmDiscard', { count: this.state.count }), t('edit.discard')))) return;
      await this.client.call('stopEdit', this.fileId, { discard: true });
    } else {
      await this.client.call('startEdit', this.fileId);
    }
    await this.refresh();
    this.dispatchEvent(new CustomEvent('editmodechange', { bubbles: true, detail: { active: this.state.active } }));
  }

  /**
   * Runs Undo in the worker.
   * @param {'undo'|'redo'|'discardChanges'} method Worker method.
   * @returns {Promise<void>} Resolves when the views are told.
   */
  async #run(method) {
    await this.client.call(method, this.fileId);
    await this.refresh();
    this.dispatchEvent(new CustomEvent('editsreset', { bubbles: true }));
  }

  /** Discards all changes after confirmation. */
  async #discard() {
    if (await confirmDialog(t('edit.confirmDiscard', { count: this.state.count }), t('edit.discard'))) await this.#run('discardChanges');
  }

  /**
   * What saving does besides the changes (FR-006, FR-006a): document index entries adjusted to
   * the copy, and references that stay unchanged and may not match the copy.
   * @param {{indexUpdates: object[], unsatisfiedRefs: object[]}} prepared Result of prepareCopy.
   * @returns {HTMLElement|undefined} Notes for the save dialog, or nothing to say.
   */
  #referenceNotes(prepared) {
    const refs = prepared.unsatisfiedRefs.filter((r) => r.kind !== 'separateIndex');
    const separate = prepared.unsatisfiedRefs.some((r) => r.kind === 'separateIndex');
    const problems = prepared.problems ?? [];
    if (!prepared.indexUpdates.length && !refs.length && !separate && !problems.length) return undefined;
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

  /** Saves the copy: asks for the name, builds it in the worker and saves it. */
  async #save() {
    if (!this.state.count) return;
    let prepared;
    try {
      prepared = await this.client.call('prepareCopy', this.fileId);
    } catch (e) {
      this.app.setStatus(errorText(e));
      return;
    }
    await formDialog({
      title: t('edit.saveTitle'),
      intro: t('edit.saveNote', { count: this.state.count }),
      body: this.#referenceNotes(prepared),
      fields: [{ key: 'name', label: t('edit.saveName'), type: 'text', value: this.state.copyName }],
      okLabel: t('edit.save'),
      submit: async ({ name }) => {
        if (prepared.problems?.length) throw new Error(t('edit.saveBlocked'));
        const fileName = name.trim() || this.state.copyName;
        // The save dialog needs the click that opened it, so it comes before the copy is built.
        let handle = null;
        if (typeof window.showSaveFilePicker === 'function') {
          try {
            handle = await window.showSaveFilePicker({ suggestedName: fileName });
          } catch (e) {
            if (e.name === 'AbortError') throw new Error(t('edit.saveCancelled'));
            handle = null;
          }
        }
        this.app.setStatus(t('edit.saving'));
        const { blob } = await this.client.call('buildCopy', this.fileId);
        if (handle) {
          const writable = await handle.createWritable();
          await blob.stream().pipeThrough(this.#writeProgress(blob.size)).pipeTo(writable);
        } else {
          saveBlob(blob, fileName);
        }
        this.app.setStatus(t('edit.saved', { name: handle?.name ?? fileName }));
      },
    }).catch((e) => this.app.setStatus(errorText(e)));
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
