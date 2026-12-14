/**
 * <release-notes>: the notes of every major version, newest first, opened from the settings menu
 * (FR-104). The What's New card on the start page shows the notes of the running version only,
 * and only until it is closed; here they can be read again at any time.
 * A modal dialog; Escape, the close button or a click on the backdrop closes it.
 */

import { t, onLanguageChange } from '../i18n/i18n.js';
import { icon, iconButton } from '../icons.js';
import { releaseHistory } from '../whats-new.js';

/**
 * Creates an element with a translated text that follows the language.
 * @param {string} tag Tag name.
 * @param {string} key Text key.
 * @returns {HTMLElement} Element.
 */
function text(tag, key) {
  const node = document.createElement(tag);
  node.dataset.i18n = key;
  node.textContent = t(key);
  return node;
}

/**
 * The notes of one major version as a list: a title and a sentence per item (also used by the
 * What's New card).
 * @param {string} major Major version, e.g. "2".
 * @param {string[]} items Items (whats-new.js).
 * @returns {HTMLUListElement} List.
 */
export function notesList(major, items) {
  const list = document.createElement('ul');
  list.className = 'whats-new-list';
  for (const item of items) {
    const li = document.createElement('li');
    const body = document.createElement('span');
    body.append(text('strong', `whatsNew.${major}.${item}`), text('span', `whatsNew.${major}.${item}.text`));
    li.append(icon('sparkle', 'whats-new-bullet'), body);
    list.append(li);
  }
  return list;
}

export class ReleaseNotes extends HTMLElement {
  /** Builds the dialog. */
  connectedCallback() {
    if (this.dialog) return;
    this.dialog = document.createElement('dialog');
    this.dialog.className = 'about-dialog release-notes';
    this.dialog.setAttribute('aria-labelledby', 'release-notes-title');
    this.dialog.addEventListener('click', (e) => { if (e.target === this.dialog) this.dialog.close(); });
    this.append(this.dialog);
    onLanguageChange(() => this.#render());
  }

  /** Opens the dialog. */
  open() {
    this.#render();
    this.dialog.showModal();
    this.dialog.scrollTop = 0;
  }

  /** Fills the dialog in the current language. */
  #render() {
    const head = document.createElement('header');
    head.className = 'about-head';
    const title = text('h2', 'releaseNotes.title');
    title.id = 'release-notes-title';
    title.className = 'about-title';
    const close = iconButton('close', 'about.close', { iconOnly: true, className: 'dialog-close' });
    close.title = t('about.close');
    close.setAttribute('aria-label', t('about.close'));
    close.addEventListener('click', () => this.dialog.close());
    head.append(title, close);
    this.dialog.replaceChildren(head, ...releaseHistory().map(({ version, major, items }) => {
      const section = document.createElement('section');
      const heading = document.createElement('h3');
      heading.textContent = t('about.version', { version });
      section.append(heading, notesList(major, items));
      return section;
    }));
  }
}

customElements.define('release-notes', ReleaseNotes);
