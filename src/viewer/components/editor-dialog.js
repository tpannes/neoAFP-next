/**
 * The frame of the large editor dialogs (documents and pages, page content; feature 002, 3.0):
 * a modal dialog over most of the window with a title, a close button, a body the editor fills
 * and a status line for what an edit did or why it was refused. Escape closes it.
 */

import { t } from '../i18n/i18n.js';
import { iconButton } from '../icons.js';
import { applyTranslations } from '../i18n/i18n.js';

let dialogs = 0;

/**
 * Opens an editor dialog.
 * @param {{title: string, className: string}} spec Title and the editor's class (for its layout).
 * @returns {{dialog: HTMLDialogElement, body: HTMLElement, toolbar: HTMLElement,
 *   status: (message: string, error?: boolean) => void, closed: Promise<void>}} Parts.
 */
export function openEditorDialog(spec) {
  const dialog = document.createElement('dialog');
  dialog.className = `editor-dialog ${spec.className}`;
  const head = document.createElement('header');
  head.className = 'editor-dialog-head';
  const h = document.createElement('h2');
  h.textContent = spec.title;
  h.id = `editor-dialog-title-${++dialogs}`;
  dialog.setAttribute('aria-labelledby', h.id);
  const close = iconButton('close', 'editor.close', { iconOnly: true });
  applyTranslations(close);
  close.addEventListener('click', () => dialog.close());
  head.append(h, close);
  const toolbar = document.createElement('div');
  toolbar.className = 'editor-dialog-toolbar';
  const body = document.createElement('div');
  body.className = 'editor-dialog-body';
  const line = document.createElement('p');
  line.className = 'editor-dialog-status';
  line.setAttribute('role', 'status');
  dialog.append(head, toolbar, body, line);
  const status = (message, error = false) => {
    line.textContent = message;
    line.classList.toggle('error', error);
    line.setAttribute('role', error ? 'alert' : 'status');
  };
  const closed = new Promise((resolve) => dialog.addEventListener('close', () => {
    dialog.remove();
    resolve();
  }));
  document.body.append(dialog);
  dialog.showModal();
  return { dialog, body, toolbar, status, closed, title: t };
}

/**
 * Builds an element with a class and text.
 * @param {string} tag Tag name.
 * @param {string} [className] Class.
 * @param {string} [text] Text.
 * @returns {HTMLElement} Element.
 */
export function make(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

/**
 * A labelled number input with a button (jump to a document or page).
 * @param {string} label Label (translated).
 * @param {string} button Button text (translated).
 * @param {(n: number) => void} go Called with the number.
 * @returns {HTMLFormElement} Form.
 */
export function jumpForm(label, button, go) {
  const form = make('form', 'editor-jump');
  const l = make('label');
  const input = make('input');
  input.type = 'number';
  input.min = '1';
  input.inputMode = 'numeric';
  l.append(make('span', '', label), input);
  const b = make('button', '', button);
  b.type = 'submit';
  form.append(l, b);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const n = Number(input.value);
    if (Number.isInteger(n) && n > 0) go(n);
  });
  form.input = input;
  return form;
}
