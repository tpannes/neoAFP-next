/**
 * The templates of excluded areas (AFP compare, FR-031, FR-033), kept in the browser across
 * sessions. They hold names, positions and page rules only, nothing of the files. Without
 * storage (private window, full) they last for the session, and `kept` is false. A change made in
 * another tab is taken over.
 */

import { readTemplates, fitArea, nameProblem, MAX_AREAS, MAX_TEMPLATES } from '../../lib/compare/areas.js';

/** Storage key; separate from the preferences, so that a damaged value costs only one of them. */
export const STORAGE_KEY = 'neoafp.compareTemplates';

/** The templates; sends `change` after every change. */
export class TemplateStore extends EventTarget {
  /**
   * Reads the stored templates.
   * @param {Storage|null} storage Browser storage, or null if there is none.
   */
  constructor(storage) {
    super();
    this.storage = storage;
    /** Whether the templates outlast the session. */
    this.kept = Boolean(storage);
    let text = null;
    try {
      text = storage?.getItem(STORAGE_KEY) ?? null;
    } catch {
      this.kept = false;
    }
    this.#read(text);
  }

  /**
   * Takes over stored text.
   * @param {string|null} text JSON text.
   */
  #read(text) {
    let stored = null;
    try {
      stored = JSON.parse(text ?? 'null');
    } catch {
      // Damaged: starts without templates.
    }
    const { templates, active } = readTemplates(stored);
    /** @type {import('../../lib/compare/areas.js').Template[]} */
    this.templates = templates;
    this.activeId = active;
  }

  /** Stores the templates and tells the listeners. */
  #save() {
    try {
      this.storage?.setItem(STORAGE_KEY, JSON.stringify({ version: 1, active: this.activeId, templates: this.templates }));
      this.kept = Boolean(this.storage);
    } catch {
      this.kept = false;
    }
    this.dispatchEvent(new Event('change'));
  }

  /**
   * Takes over a change made in another tab.
   * @param {{key: string|null, newValue: string|null}} event `storage` event.
   * @returns {void}
   */
  follow({ key, newValue }) {
    if (key !== STORAGE_KEY && key !== null) return;
    this.#read(newValue);
    this.dispatchEvent(new Event('change'));
  }

  /**
   * The active template.
   * @returns {import('../../lib/compare/areas.js').Template|null} Template, or null for none.
   */
  get active() {
    return this.templates.find((o) => o.id === this.activeId) ?? null;
  }

  /**
   * The areas of the active template.
   * @returns {import('../../lib/compare/areas.js').Area[]} Areas; empty without a template.
   */
  get areas() {
    return this.active?.areas ?? [];
  }

  /**
   * Chooses the active template.
   * @param {string|null} id Id, or null for none.
   * @returns {void}
   */
  select(id) {
    this.activeId = this.templates.some((o) => o.id === id) ? id : null;
    this.#save();
  }

  /**
   * Checks a name.
   * @param {string} name Name.
   * @param {string|null} [own] Id of the template that gets the name.
   * @returns {string} The name without spaces at the ends; throws an error with `reason` if it cannot be used.
   */
  #name(name, own = null) {
    const text = name.trim();
    const reason = nameProblem(text, this.templates.filter((o) => o.id !== own));
    if (reason) throw Object.assign(new Error(`template name: ${reason}`), { reason });
    return text;
  }

  /**
   * Adds a template and makes it the active one.
   * @param {string} name Name.
   * @param {import('../../lib/compare/areas.js').Area[]} [areas] Its areas.
   * @returns {import('../../lib/compare/areas.js').Template} Template.
   */
  create(name, areas = []) {
    if (this.templates.length >= MAX_TEMPLATES) throw Object.assign(new Error('too many templates'), { reason: 'full' });
    const template = { id: crypto.randomUUID(), name: this.#name(name), areas };
    this.templates = [...this.templates, template];
    this.activeId = template.id;
    this.#save();
    return template;
  }

  /**
   * Copies the active template; the copy becomes the active one.
   * @param {string} name Name of the copy.
   * @returns {import('../../lib/compare/areas.js').Template} Copy.
   */
  duplicate(name) {
    return this.create(name, this.areas.map((a) => ({ ...a, id: crypto.randomUUID() })));
  }

  /**
   * Renames the active template.
   * @param {string} name New name.
   * @returns {void}
   */
  rename(name) {
    const text = this.#name(name, this.activeId);
    this.templates = this.templates.map((o) => (o.id === this.activeId ? { ...o, name: text } : o));
    this.#save();
  }

  /**
   * Deletes a template; if it was the active one, none is active then.
   * @param {string|null} [id] Id; the active one if left out.
   * @returns {void}
   */
  remove(id = this.activeId) {
    this.templates = this.templates.filter((o) => o.id !== id);
    if (this.activeId === id) this.activeId = null;
    this.#save();
  }

  /**
   * Replaces the areas of the active template.
   * @param {import('../../lib/compare/areas.js').Area[]} areas Areas; more than 100 are refused with an
   *   error, so that none gets lost without a word.
   * @returns {void}
   */
  setAreas(areas) {
    if (areas.length > MAX_AREAS) throw Object.assign(new Error('too many areas'), { reason: 'full' });
    const next = areas.map(fitArea);
    this.templates = this.templates.map((o) => (o.id === this.activeId ? { ...o, areas: next } : o));
    this.#save();
  }
}
