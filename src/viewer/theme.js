/**
 * Light and dark theme (FR-095): by default neoAFP follows the system setting
 * (`prefers-color-scheme`); the settings menu offers system, light and dark. The choice is the `theme` preference (prefs.js), kept across browser sessions; "system"
 * is stored as no value, and then the system setting applies, also when it changes while neoAFP
 * is open.
 *
 * An explicit choice is set as `data-theme="light"|"dark"` on <html> (theme-init.js does this
 * before the page is drawn); base.css switches its colors on it, and on the system setting when
 * the attribute is missing.
 */

import { loadPrefs, savePrefs } from './prefs.js';

const system = window.matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set();

/**
 * The theme chosen in the settings menu.
 * @returns {'light'|'dark'|null} The stored choice, or null to follow the system.
 */
export function storedTheme() {
  return loadPrefs().theme;
}

/**
 * The theme in effect: the stored choice, else the system setting.
 * @returns {'light'|'dark'} Theme.
 */
export function currentTheme() {
  return storedTheme() ?? (system.matches ? 'dark' : 'light');
}

/**
 * Sets the theme and remembers it.
 * @param {'light'|'dark'|null} theme Theme, or null to follow the system again.
 * @returns {void}
 */
export function setTheme(theme) {
  savePrefs({ theme });
  apply();
}

/**
 * Calls a function whenever the theme in effect may have changed.
 * @param {(theme: 'light'|'dark') => void} fn Listener.
 * @returns {() => void} Removes the listener.
 */
export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Sets the attribute on <html> and tells the listeners. */
function apply() {
  const theme = storedTheme();
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  for (const fn of listeners) fn(currentTheme());
}

system.addEventListener('change', () => { if (!storedTheme()) apply(); });
apply();
