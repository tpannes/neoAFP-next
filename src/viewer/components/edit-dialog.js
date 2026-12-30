/**
 * Dialogs of the editor (feature 002-afp-editor, contracts/ui.md): a small modal form built from a
 * list of fields, and a confirmation. Escape or Cancel closes them without a result. Messages
 * from the library (refused values) are shown inside the dialog, which stays open, so the user
 * can correct the input.
 */

import { t } from '../i18n/i18n.js';

/**
 * @typedef {object} DialogField
 * @property {string} key Result key.
 * @property {string} label Label text (already translated).
 * @property {'text'|'select'|'checkbox'|'radio'} type Input type.
 * @property {string|boolean} [value] Initial value.
 * @property {{value: string, label: string}[]} [options] Choices (select, radio).
 * @property {string[]} [suggestions] Suggested texts (text: a datalist).
 * @property {string} [group] Checkboxes of one group (checkbox).
 * @property {boolean} [groupAll] This checkbox ticks or clears every other one of its group and
 *   shows whether all, some or none are ticked.
 */

let lists = 0;

/**
 * Opens a form dialog.
 * @param {{title: string, intro?: string, body?: Node, fields: DialogField[], okLabel?: string,
 *   preview?: (values: object) => Promise<string|Node>, submit: (values: object, changed: Set<string>) => Promise<void>}} spec
 *   Title, introduction, extra content, fields, label of the OK button, optional preview (button
 *   "Preview" shows its result) and the action run on OK (it may throw an error whose message
 *   is shown; it also gets the keys of the fields the user changed).
 * @returns {Promise<boolean>} True when the action ran, false when cancelled.
 */
export function formDialog(spec) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'edit-dialog';
    const form = document.createElement('form');
    form.method = 'dialog';
    const h = document.createElement('h2');
    h.textContent = spec.title;
    // The dialog is named by its title and described by its introduction (T088).
    h.id = `edit-dialog-title-${++lists}`;
    dialog.setAttribute('aria-labelledby', h.id);
    form.append(h);
    if (spec.intro) {
      const p = document.createElement('p');
      p.className = 'edit-dialog-intro';
      p.textContent = spec.intro;
      p.id = `edit-dialog-intro-${lists}`;
      dialog.setAttribute('aria-describedby', p.id);
      form.append(p);
    }
    if (spec.body) form.append(spec.body);
    const inputs = new Map();
    const groups = new Map();
    const changed = new Set();
    for (const f of spec.fields) {
      const row = document.createElement('div');
      row.className = `edit-field edit-field-${f.type}`;
      if (f.type === 'radio') {
        const set = document.createElement('fieldset');
        const legend = document.createElement('legend');
        legend.textContent = f.label;
        set.append(legend);
        const group = `r${++lists}`;
        for (const o of f.options) {
          const l = document.createElement('label');
          const r = document.createElement('input');
          r.type = 'radio';
          r.name = group;
          r.value = o.value;
          r.checked = o.value === f.value;
          l.append(r, ` ${o.label}`);
          set.append(l);
        }
        inputs.set(f.key, () => set.querySelector('input:checked')?.value ?? null);
        row.append(set);
      } else {
        const label = document.createElement('label');
        const text = document.createElement('span');
        text.textContent = f.label;
        let input;
        if (f.type === 'select') {
          input = document.createElement('select');
          for (const o of f.options) input.append(new Option(o.label, o.value, false, o.value === f.value));
        } else {
          input = document.createElement('input');
          input.type = f.type === 'checkbox' ? 'checkbox' : 'text';
          if (f.type === 'checkbox') input.checked = Boolean(f.value);
          else input.value = f.value ?? '';
          if (f.suggestions?.length) {
            const list = document.createElement('datalist');
            list.id = `edit-list-${++lists}`;
            list.append(...f.suggestions.map((s) => new Option(s)));
            input.setAttribute('list', list.id);
            label.append(list);
          }
          input.spellcheck = false;
        }
        if (f.type === 'checkbox' && f.group) {
          if (!groups.has(f.group)) groups.set(f.group, { all: null, members: [] });
          if (f.groupAll) groups.get(f.group).all = input; else groups.get(f.group).members.push(input);
        }
        if (f.type === 'checkbox') label.append(input, text); else label.append(text, input);
        inputs.set(f.key, () => (f.type === 'checkbox' ? input.checked : input.value));
        // Fields the user changed: a field left alone keeps its value exactly, even if the
        // browser showed it changed (line breaks in a one-line field; test report 3 finding 9).
        input.addEventListener(f.type === 'checkbox' || f.type === 'select' ? 'change' : 'input', () => changed.add(f.key));
        row.append(label);
      }
      form.append(row);
    }
    // "All" checkboxes of a group (e.g. every unused resource in the save dialog).
    for (const { all, members } of groups.values()) {
      if (!all || !members.length) continue;
      const show = () => {
        const n = members.filter((m) => m.checked).length;
        all.checked = n === members.length;
        all.indeterminate = n > 0 && n < members.length;
      };
      all.addEventListener('change', () => {
        // Read first: each member's change event updates the "all" box again.
        const on = all.checked;
        for (const m of members) {
          m.checked = on;
          m.dispatchEvent(new Event('change'));
        }
      });
      for (const m of members) m.addEventListener('change', show);
      show();
    }
    const out = document.createElement('div');
    out.className = 'edit-dialog-output';
    out.setAttribute('role', 'status');
    const buttons = document.createElement('div');
    buttons.className = 'edit-dialog-buttons';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = t('edit.cancel');
    cancel.addEventListener('click', () => dialog.close());
    const ok = document.createElement('button');
    ok.type = 'submit';
    ok.className = 'primary';
    ok.textContent = spec.okLabel ?? t('edit.ok');
    if (spec.preview) {
      const preview = document.createElement('button');
      preview.type = 'button';
      preview.textContent = t('edit.preview');
      preview.addEventListener('click', async () => {
        out.classList.remove('error');
        try {
          out.replaceChildren(await spec.preview(values()));
        } catch (e) {
          out.classList.add('error');
          out.textContent = errorText(e);
        }
      });
      buttons.append(preview);
    }
    buttons.append(cancel, ok);
    form.append(out, buttons);
    dialog.append(form);
    const values = () => Object.fromEntries([...inputs].map(([k, get]) => [k, get()]));
    let done = false;
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      ok.disabled = true;
      // The message of the last try does not stand beside the progress of this one.
      if (out.classList.contains('error')) out.textContent = '';
      out.classList.remove('error');
      out.setAttribute('role', 'status');
      try {
        await spec.submit(values(), changed);
        done = true;
        dialog.close();
      } catch (err) {
        out.classList.add('error');
        out.setAttribute('role', 'alert');
        out.textContent = errorText(err);
      } finally {
        ok.disabled = false;
      }
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(done);
    });
    document.body.append(dialog);
    dialog.showModal();
    form.querySelector('input:not([type=radio]):not([type=checkbox]), select')?.focus();
  });
}

/**
 * Asks a yes/no question.
 * @param {string} text Question.
 * @param {string} okLabel Label of the confirming button.
 * @returns {Promise<boolean>} True when confirmed.
 */
export function confirmDialog(text, okLabel) {
  return formDialog({ title: text, fields: [], okLabel, submit: async () => {} });
}

/**
 * An error whose message is already written for the user (shown as it is).
 * @param {string} message Translated message.
 * @returns {Error} Error.
 */
export function shownError(message) {
  return Object.assign(new Error(message), { code: 'shown' });
}

/**
 * Turns an error from the library into a message for the user.
 * @param {Error & {code?: string, reason?: string}} e Error (from the worker: name, message, code …).
 * @returns {string} Message.
 */
export function errorText(e) {
  if (e?.code === 'shown') return e.message;
  if (e?.code === 'otherFileEditing') return t('edit.otherFile', { name: e.fileName ?? '', count: e.count ?? '' });
  if (e?.code === 'copyUnreadable') return t('edit.error.copyUnreadable');
  // The browser can no longer read the original (moved, changed, or chosen as the copy's place).
  if (e?.name === 'NotReadableError' || e?.name === 'NotFoundError') return t('edit.error.sourceGone');
  if (e?.code === 'notEncodable') return t('edit.error.notEncodable', { char: e.char ?? '', codePage: e.codePage ?? '' });
  if (e?.code === 'tooLong') return t('edit.error.tooLong', { length: e.length ?? '', max: e.max ?? '' });
  if (e?.reason === 'noOwner') return t('edit.error.noOwner');
  if (e?.reason === 'unresolvedOwner') return t('edit.error.unresolvedOwner');
  if (e?.reason === 'openEnvironment') return t('edit.error.openEnvironment');
  if (e?.reason === 'noSearch') return t('tleEdit.searchMissing');
  if (e?.reason === 'nameExists') return t('tleEdit.nameExists', { name: e.existing ?? '' });
  if (e?.reason === 'noName') return t('tleEdit.nameMissing');
  if (e?.reason === 'segmented') return t('edit.error.segmented');
  if (e?.reason === 'segmentedNop') return t('edit.error.segmentedNop');
  if (e?.reason === 'unknownNop') return t('edit.error.unknownNop');
  if (e?.reason === 'unknownPage') return t('edit.error.unknownPage');
  if (e?.reason === 'noDocument') return t('edit.error.noDocument');
  if (e?.reason === 'removedPlace') return t('edit.error.removedPlace');
  if (e?.reason === 'lastPage') return t('edit.error.lastPage');
  if (e?.reason === 'unknownContent') return t('edit.error.unknownContent');
  if (e?.reason === 'pageRemoved') return t('edit.error.pageRemoved');
  if (e?.reason === 'documentRemoved') return t('edit.error.documentRemoved');
  if (e?.reason === 'insideRemoved') return t('edit.error.insideRemoved');
  if (e?.reason === 'lastDocument') return t('edit.error.lastDocument');
  if (e?.reason === 'unknownDocument') return t('edit.error.unknownDocument');
  if (e?.reason === 'includedPage') return t('edit.error.includedPage', { page: e.page ?? '' });
  if (e?.reason === 'unknownCodePage') return t('edit.error.unknownCodePage', { codePage: e.codePage ?? '' });
  if (e?.reason === 'codePageChoice') return t('edit.error.codePageChoice');
  if (e?.reason === 'copyInvalid') return t('edit.saveBlocked');
  if (e?.reason === 'unknownTle') return t('edit.error.unknownTle');
  if (e?.reason === 'characterSet') return t('edit.error.characterSet', { char: e.char ?? '', characterSet: e.characterSet ?? '' });
  if (e?.reason === 'damagedTle') return t('edit.error.damagedTle', { offset: `X'${(e.offset ?? 0).toString(16).toUpperCase()}'` });
  if (e?.reason === 'readBack') return t('edit.error.readBack');
  if (e?.reason === 'duplicateTle') return t('edit.error.unknownTle');
  if (e?.reason === 'damagedValue') return t('edit.error.damagedValue', { offset: `X'${(e.offset ?? 0).toString(16).toUpperCase()}'` });
  return t('edit.error.other', { message: e?.message ?? String(e) });
}
