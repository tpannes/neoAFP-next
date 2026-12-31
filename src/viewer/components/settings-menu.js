/**
 * <settings-menu>: the settings at the right end of the top bar, on both screens (FR-103). The
 * menu button (three lines) opens a panel with
 * - Edit: the switch for edit mode in all views (feature 002-afp-editor, FR-001). It is on until
 *   the user turns it off; without an AFP file and in the Resource-Explorer it is disabled and
 *   the text below it says why;
 * - Language: every interface language by its own name with a small flag (local image files: flag
 *   emoji are not drawn on every system);
 * - Theme: system, light or dark (theme.js);
 * - Manual (manual/, in German and English): opens in a new tab;
 * - Release notes and About neoAFP: each opens its dialog and closes the panel.
 * Language and theme are radio buttons, so the arrow keys work as everywhere. A choice applies at
 * once and the panel stays open; Escape (focus back on the button), a click outside or the
 * button closes it.
 */

import { t, applyTranslations, availableLanguages, setLanguage, currentLanguage, onLanguageChange } from '../i18n/i18n.js';
import { icon, iconButton } from '../icons.js';
import { storedTheme, setTheme } from '../theme.js';

/** Flag file (in assets/flags/) per language tag; languages without an entry show no flag. */
const FLAGS = { en: 'gb', de: 'de', fr: 'fr', es: 'es', it: 'it', nl: 'nl', 'zh-Hans': 'cn', ja: 'jp' };
const FLAG_DIR = new URL('../assets/flags/', import.meta.url);

/** The manual; it exists in German and English, the other interface languages open the English one. */
const MANUAL_DIR = new URL('../../../manual/', import.meta.url);
const MANUAL_LANGUAGES = ['de', 'en'];

/** The themes (value, icon, text key); '' follows the system. */
const THEMES = [['', 'themeSystem', 'theme.system'], ['light', 'sun', 'theme.light'], ['dark', 'moon', 'theme.dark']];

/**
 * Creates the flag image of a language.
 * @param {string} tag Language tag.
 * @returns {HTMLImageElement|HTMLSpanElement} Image (decorative), or an empty placeholder.
 */
function flag(tag) {
  const node = document.createElement(FLAGS[tag] ? 'img' : 'span');
  node.className = 'flag';
  if (FLAGS[tag]) {
    node.src = new URL(`${FLAGS[tag]}.svg`, FLAG_DIR).href;
    node.alt = '';
    node.width = 20;
    node.height = 14;
  }
  return node;
}

/**
 * Creates one choice of a group of radio buttons.
 * @param {string} name Group name.
 * @param {string} value Value.
 * @param {boolean} checked Whether it is the current choice.
 * @param {...Node} content Flag or icon, and label.
 * @returns {HTMLLabelElement} The choice.
 */
function choice(name, value, checked, ...content) {
  const label = document.createElement('label');
  label.className = 'settings-choice';
  const input = document.createElement('input');
  input.type = 'radio';
  input.className = 'visually-hidden';
  input.name = name;
  input.value = value;
  input.checked = checked;
  label.append(input, ...content);
  return label;
}

export class SettingsMenu extends HTMLElement {
  /**
   * Builds the button and the panel.
   * @param {HTMLElement} app Application frame (active screen).
   * @param {import('./edit-bar.js').EditBar} editBar Holds edit mode.
   * @returns {Promise<void>} Resolves when the languages are listed.
   */
  async attach(app, editBar) {
    this.app = app;
    this.editBar = editBar;
    this.button = iconButton('settings', 'settings.menu', { className: 'settings-button' });
    // Narrow windows show only the icon, so the name is set here too.
    this.button.dataset.i18nAttr = 'title:settings.title,aria-label:settings.menu';
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.button.setAttribute('aria-expanded', 'false');
    this.button.setAttribute('aria-controls', 'settings-panel');
    this.button.addEventListener('click', () => this.toggle());
    this.panel = document.createElement('div');
    this.panel.id = 'settings-panel';
    this.panel.className = 'settings-panel';
    this.panel.setAttribute('role', 'dialog');
    this.panel.dataset.i18nAttr = 'aria-label:settings.title';
    this.panel.hidden = true;
    this.languages = this.#group('toolbar.language', 'settings-languages');
    this.themes = this.#group('theme.title', 'settings-themes');
    for (const [value, iconName, key] of THEMES) {
      const text = document.createElement('span');
      text.dataset.i18n = key;
      this.themes.append(choice('theme', value, (storedTheme() ?? '') === value, icon(iconName), text));
    }
    this.themes.addEventListener('change', (e) => setTheme(e.target.value || null));
    this.languages.addEventListener('change', (e) => setLanguage(e.target.value));
    this.panel.append(this.#editSection(), this.languages.parentElement, this.themes.parentElement, this.#dialogSection());
    this.append(this.button, this.panel);
    this.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || this.panel.hidden) return;
      // Only the panel closes: Escape also ends other modes (Inspect, a text selection).
      e.stopPropagation();
      this.toggle(false);
      this.button.focus();
    });
    document.addEventListener('pointerdown', (e) => {
      // A question of the edit switch (discard changes?) opens above the panel.
      if (!this.contains(e.target) && !e.target.closest?.('dialog')) this.toggle(false);
    });
    this.editBar.addEventListener('statechange', () => this.update());
    onLanguageChange(() => this.update());
    const current = currentLanguage();
    this.languages.append(...(await availableLanguages()).map(({ tag, name }) => {
      const text = document.createElement('span');
      text.lang = tag;
      text.textContent = name;
      return choice('language', tag, tag === current, flag(tag), text);
    }));
    applyTranslations(this);
    this.update();
  }

  /**
   * Builds the section with the edit switch: a track with a sliding knob, and what it does or why
   * it is disabled.
   * @returns {HTMLElement} Section.
   */
  #editSection() {
    const section = document.createElement('section');
    this.editSwitch = document.createElement('button');
    this.editSwitch.type = 'button';
    this.editSwitch.className = 'edit-toggle';
    this.editSwitch.setAttribute('role', 'switch');
    this.editSwitch.setAttribute('aria-describedby', 'settings-edit-hint');
    const label = document.createElement('span');
    label.className = 'settings-title';
    label.dataset.i18n = 'edit.mode';
    const track = document.createElement('span');
    track.className = 'switch-track';
    track.setAttribute('aria-hidden', 'true');
    track.append(document.createElement('span'));
    this.editSwitch.append(label, track);
    this.editSwitch.addEventListener('click', () => this.editBar.setOn(!this.editBar.on));
    this.editHint = document.createElement('p');
    this.editHint.id = 'settings-edit-hint';
    this.editHint.className = 'settings-hint';
    section.append(this.editSwitch, this.editHint);
    return section;
  }

  /**
   * Builds the section with the manual and the items that open a dialog.
   * @returns {HTMLElement} Section.
   */
  #dialogSection() {
    const section = document.createElement('section');
    section.className = 'settings-links';
    this.manual = document.createElement('a');
    this.manual.className = 'settings-link with-icon';
    this.manual.target = '_blank';
    this.manual.rel = 'noopener';
    const name = document.createElement('span');
    name.dataset.i18n = 'manual.open';
    this.manual.append(icon('book'), name);
    this.manual.addEventListener('click', () => this.toggle(false));
    section.append(this.manual);
    for (const [iconName, key, dialog] of [['sparkle', 'releaseNotes.title', this.app.releaseNotes], ['info', 'about.open', this.app.about]]) {
      const item = iconButton(iconName, key, { className: 'settings-link' });
      item.setAttribute('aria-haspopup', 'dialog');
      item.addEventListener('click', () => {
        // The focus goes back to the settings button when the dialog closes.
        this.toggle(false);
        this.button.focus();
        dialog.open();
      });
      section.append(item);
    }
    return section;
  }

  /**
   * Builds a section with a title and a group of choices.
   * @param {string} key Text key of the title.
   * @param {string} className Class of the group.
   * @returns {HTMLElement} The group (its parent is the section).
   */
  #group(key, className) {
    const section = document.createElement('section');
    const title = document.createElement('h2');
    title.className = 'settings-title';
    title.id = `${className}-title`;
    title.dataset.i18n = key;
    const group = document.createElement('div');
    group.className = className;
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-labelledby', title.id);
    section.append(title, group);
    return group;
  }

  /**
   * Opens or closes the panel.
   * @param {boolean} [open] True to open; toggles when omitted.
   * @returns {void}
   */
  toggle(open = this.panel.hidden) {
    if (open === !this.panel.hidden) return;
    this.panel.hidden = !open;
    this.button.setAttribute('aria-expanded', String(open));
    if (open) this.panel.querySelector('button:not(:disabled), input:checked')?.focus();
  }

  /** Shows the state of the edit switch (edit mode, shown file or screen changed) and the manual of the language. */
  update() {
    const language = currentLanguage();
    this.manual.href = new URL(`${MANUAL_LANGUAGES.includes(language) ? language : 'en'}.html`, MANUAL_DIR).href;
    const reason = this.app.activeScreen === 'resources' ? 'settings.editResources'
      : this.app.activeScreen === 'compare' ? 'settings.editCompare'
      : this.editBar.fileId ? null : 'settings.editNoFile';
    this.editSwitch.setAttribute('aria-checked', String(this.editBar.on));
    this.editSwitch.disabled = reason !== null;
    this.editHint.textContent = t(reason ?? 'edit.modeTitle');
  }
}

customElements.define('settings-menu', SettingsMenu);
