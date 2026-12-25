/**
 * <compare-structure>: the differences in the structured fields of two files (specs/003-afp-compare,
 * FR-040–FR-046). On the left the summary and the kinds that can be hidden, in the middle the
 * differences by resources and pages, on the right the chosen one with both values and the way to
 * its field in the structure view.
 */

import { t, applyTranslations, currentLanguage } from '../i18n/i18n.js';
import { icon, kindIcon } from '../icons.js';

/** Kinds that can be hidden; pages belong to the documents. */
const KINDS = ['content', 'tle', 'nop', 'resource', 'document', 'name', 'encoding'];
/** Signs of the changes. */
const SIGNS = { removed: '−', added: '+', changed: '≠' };
/** Differences of a place drawn at once. */
const BATCH = 200;
/** Places are opened by themselves up to this number of differences. */
const OPEN_UNTIL = 60;
/** Time between two updates while comparing, in milliseconds. */
const UPDATE_DELAY = 120;

/**
 * Creates an element.
 * @param {string} tag Tag name.
 * @param {string|null} className Class.
 * @param {...(Node|string)} children Content.
 * @returns {HTMLElement} Element.
 */
function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

/**
 * A number as the language writes it.
 * @param {number} n Number.
 * @returns {string} E.g. "1.449".
 */
const number = (n) => new Intl.NumberFormat(currentLanguage()).format(n);

/**
 * The kind in the list of kinds.
 * @param {object} d Difference.
 * @returns {string} Kind.
 */
const kindOf = (d) => (d.kind === 'page' ? 'document' : d.kind);

/**
 * A value of a part as text.
 * @param {object} part Part.
 * @param {string|true|null} value Value.
 * @returns {string} Text.
 */
function valueText(part, value) {
  if (value === null) return t('compare.structure.missing');
  if (value === true) return t('compare.structure.present');
  return part.key === 'content' ? t('compare.structure.size', { count: Number(value) }) : value;
}

export class CompareStructure extends HTMLElement {
  /**
   * Connects the element.
   * @param {object} o Connections.
   * @param {import('../compare/structure-run.js').StructureRun} o.run Comparison.
   * @param {(side: 'left'|'right', row: number) => void} o.showField Opens a field in the structure view.
   * @param {() => boolean} o.hasAreas Whether areas are left out of the page comparison.
   * @returns {void}
   */
  attach({ run, showField, hasAreas }) {
    this.run = run;
    this.showField = showField;
    this.hasAreas = hasAreas;
    this.hiddenKinds = new Set();
    this.selected = null;
    this.build();
    run.addEventListener('change', () => {
      // Every step reports a change; the list follows a few times a second.
      this.timer ??= setTimeout(() => {
        this.timer = null;
        this.refresh();
      }, UPDATE_DELAY);
    });
  }

  /** Builds the layout (again after a change of the language). */
  build() {
    this.summary = el('p', 'compare-summary');
    this.announcement = el('p', 'visually-hidden');
    this.announcement.setAttribute('role', 'status');
    this.progress = document.createElement('progress');
    this.progress.dataset.i18nAttr = 'aria-label:compare.progress';
    this.areasNote = el('p', 'compare-note', icon('info'), el('span', null, t('compare.structure.areasNote')));
    this.kindRows = new Map(KINDS.map((kind) => {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = !this.hiddenKinds.has(kind);
      box.addEventListener('change', () => {
        if (box.checked) this.hiddenKinds.delete(kind);
        else this.hiddenKinds.add(kind);
        this.#redraw();
        this.#showSummary();
      });
      const count = el('span', 'compare-count');
      return [kind, { count, label: el('label', null, box, el('span', null, t(`compare.structure.kind.${kind}`)), count) }];
    }));
    const kinds = el('fieldset', 'compare-kinds', el('legend', null, t('compare.structure.kinds')), ...[...this.kindRows.values()].map((r) => r.label));
    this.tree = el('div', 'compare-tree');
    this.tree.setAttribute('role', 'region');
    this.tree.dataset.i18nAttr = 'aria-label:compare.differences';
    this.tree.addEventListener('keydown', (e) => this.#onKey(e));
    this.detail = el('aside', 'compare-details');
    this.detail.dataset.i18nAttr = 'aria-label:compare.structure.selected';
    this.replaceChildren(el('div', 'compare-side-list compare-structure-side', this.summary, this.progress, this.announcement, kinds, this.areasNote), this.tree, this.detail);
    applyTranslations(this);
    this.#redraw();
    this.refresh();
    this.#showDetail();
  }

  /** Shows what was found since the last time. */
  refresh() {
    if (this.drawnFrom !== this.run.sections) {
      this.selected = null;
      this.#redraw();
      this.#showDetail();
    } else this.#append();
    this.areasNote.hidden = !this.hasAreas();
    this.#showSummary();
  }

  /** Draws the places from the start. */
  #redraw() {
    if (this.drawnFrom !== this.run.sections) this.opened = new Map();
    this.drawnFrom = this.run.sections;
    this.drawn = 0;
    this.listed = 0;
    this.tree.replaceChildren();
    this.#append();
  }

  /** Adds the places found since. */
  #append() {
    const { sections } = this.run;
    const added = [];
    for (; this.drawn < sections.length; this.drawn++) {
      const section = sections[this.drawn];
      const differences = section.differences.filter((d) => !this.hiddenKinds.has(kindOf(d)));
      if (!differences.length && !section.more) continue;
      // A place opened or closed by hand stays so.
      const open = this.opened.get(section) ?? this.listed + differences.length <= OPEN_UNTIL;
      this.listed += differences.length;
      added.push(this.#sectionNode(section, differences, open));
    }
    this.tree.append(...added);
  }

  /**
   * Draws a place.
   * @param {import('../compare/structure-run.js').Section} section Place.
   * @param {object[]} differences Differences that are not hidden.
   * @param {boolean} open Whether to open it.
   * @returns {HTMLElement} Element.
   */
  #sectionNode(section, differences, open) {
    const items = el('div', 'compare-section-items');
    const head = el('button', 'compare-section-head', icon('next'), el('span', null, this.#sectionName(section)), el('span', 'compare-count', number(differences.length + section.more)));
    head.type = 'button';
    const toggle = (on) => {
      head.setAttribute('aria-expanded', String(on));
      items.hidden = !on;
      if (on && !items.childElementCount) this.#fill(items, section, differences, 0);
    };
    head.addEventListener('click', () => {
      this.opened.set(section, items.hidden);
      toggle(items.hidden);
    });
    toggle(open);
    return el('div', 'compare-section', head, items);
  }

  /**
   * Draws the next differences of a place.
   * @param {HTMLElement} items Element for them.
   * @param {object} section Place.
   * @param {object[]} differences Differences.
   * @param {number} from First one to draw.
   * @returns {void}
   */
  #fill(items, section, differences, from) {
    const to = from + BATCH;
    items.append(...differences.slice(from, to).map((d) => this.#differenceNode(section, d)));
    if (to < differences.length) {
      const next = el('button', null, t('compare.structure.showMore', { count: differences.length - to }));
      next.type = 'button';
      next.addEventListener('click', () => {
        const before = next.previousElementSibling;
        next.remove();
        this.#fill(items, section, differences, to);
        before.nextElementSibling?.focus();
      });
      items.append(next);
    } else if (section.more) items.append(el('p', 'muted', t('compare.structure.more', { count: section.more })));
  }

  /**
   * Draws a difference in the list.
   * @param {object} section Its place.
   * @param {object} d Difference.
   * @returns {HTMLElement} Button.
   */
  #differenceNode(section, d) {
    const sign = el('span', 'compare-sign', d.kind === 'encoding' ? '≈' : SIGNS[d.change]);
    sign.setAttribute('aria-hidden', 'true');
    const [part] = d.parts;
    // The short name of a text control sequence ("AMB – Absolute Move Baseline").
    const name = part?.name?.includes(' – ') ? `${part.name.split(' – ')[0]} ` : '';
    const value = part?.key === 'content' ? t('compare.structure.part.content') : part && d.kind !== 'encoding' ? `${name}${valueText(part, part.left)} → ${valueText(part, part.right)}` : t(`compare.structure.change.${d.kind === 'encoding' ? 'encoding' : d.change}`);
    const b = el('button', 'compare-difference', sign, kindIcon(d.fieldKind), el('b', null, d.shortName ?? `X'${d.idHex}'`), ...(d.label && part?.key !== 'text' ? [el('span', null, d.label.slice(0, 40))] : []), el('span', 'compare-value', value));
    b.type = 'button';
    b.dataset.change = d.change;
    b.setAttribute('aria-pressed', String(d === this.selected?.difference));
    b.addEventListener('click', () => {
      this.tree.querySelector('.compare-difference[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
      b.setAttribute('aria-pressed', 'true');
      this.selected = { section, difference: d };
      this.#showDetail();
    });
    return b;
  }

  /**
   * Name of a place.
   * @param {import('../compare/structure-run.js').Section} section Place.
   * @returns {string} Text.
   */
  #sectionName({ place, pair }) {
    if (!pair || place === 'file') return t(`compare.structure.place.${place}`);
    const page = pair.left === pair.right ? t('compare.page', { page: pair.left }) : t('compare.pagePair', pair);
    return place === 'page' ? page : t(`compare.structure.place.${place}`, { page });
  }

  /** Shows how far the comparison is, what it found and what is hidden. */
  #showSummary() {
    const { run } = this;
    const counts = Object.fromEntries(KINDS.map((k) => [k, 0]));
    let more = 0;
    for (const s of run.sections) {
      more += s.more;
      for (const d of s.differences) counts[kindOf(d)]++;
    }
    let found = 0;
    let hidden = 0;
    for (const [kind, { count, label }] of this.kindRows) {
      count.textContent = number(counts[kind]);
      label.hidden = !counts[kind] && !this.hiddenKinds.has(kind);
      found += counts[kind];
      if (this.hiddenKinds.has(kind)) hidden += counts[kind];
    }
    const text = [];
    if (!run.steps) text.push(t('compare.structure.waiting'));
    else {
      if (!run.finished) text.push(t('compare.structure.running', { done: run.done, count: run.steps.length }));
      if (found + more) text.push(t('compare.structure.found', { count: found + more }));
      else if (run.finished) text.push(t(run.failed ? 'compare.structure.noneFound' : 'compare.structure.none'));
      if (hidden) text.push(t('compare.structure.hidden', { count: hidden }));
      if (more) text.push(t('compare.structure.more', { count: more }));
      if (run.failed) text.push(t('compare.structure.failed', { failed: run.failed }));
    }
    this.summary.textContent = text.join(' ');
    this.progress.hidden = run.finished;
    this.progress.max = run.steps?.length ?? 1;
    this.progress.value = run.done;
    // Screen readers hear the result once, not every step.
    if (run.finished !== this.told) {
      this.told = run.finished;
      this.announcement.textContent = run.finished ? this.summary.textContent : '';
    }
  }

  /** Shows the chosen difference with both values. */
  #showDetail() {
    if (!this.selected) {
      this.detail.replaceChildren(el('p', 'muted', t('compare.structure.select')));
      return;
    }
    const { section, difference: d } = this.selected;
    const out = [
      el('h2', null, `${d.shortName ?? `X'${d.idHex}'`} – ${d.fullName ?? t('fields.unknown')}`),
      ...(d.label ? [el('p', 'mono', d.label)] : []),
      el('p', 'muted', this.#sectionName(section)),
      el('p', null, t(`compare.structure.change.${d.kind === 'encoding' ? 'encoding' : d.change}`), ...(d.fields > 1 && d.change !== 'changed' ? [' ', t('compare.structure.objectFields', { count: d.fields })] : [])),
    ];
    if (d.parts.length) {
      const head = el('tr', null, el('th', null, t('compare.structure.part')), el('th', 'left', t('compare.left')), el('th', 'right', t('compare.right')));
      for (const cell of head.children) cell.scope = 'col';
      const rows = d.parts.map((p) => {
        const name = el('th', null, [p.name, p.key && t(`compare.structure.part.${p.key}`, { at: p.at })].filter(Boolean).join(' · '));
        name.scope = 'row';
        return el('tr', null, name, ...[p.left, p.right].map((v) => el('td', typeof v === 'string' ? 'mono' : 'muted', valueText(p, v))));
      });
      out.push(el('table', 'compare-parts', el('thead', null, head), el('tbody', null, ...rows)));
      if (d.moreParts) out.push(el('p', 'muted', t('compare.moreChanges', { count: d.moreParts })));
    }
    const show = el('div', 'compare-show');
    for (const side of ['left', 'right']) {
      if (d[side] === null) continue;
      const b = el('button', null, t(`compare.structure.show.${side}`));
      b.type = 'button';
      b.addEventListener('click', () => this.showField(side, d[side]));
      show.append(b);
    }
    this.detail.replaceChildren(...out, show);
    this.detail.scrollTop = 0;
  }

  /**
   * Moves between the entries with the arrow keys.
   * @param {KeyboardEvent} e Key event.
   * @returns {void}
   */
  #onKey(e) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step || e.altKey || e.ctrlKey || e.metaKey) return;
    const all = [...this.tree.querySelectorAll('button')].filter((b) => !b.closest('.compare-section-items[hidden]'));
    const next = all[all.indexOf(document.activeElement) + step];
    if (!next) return;
    e.preventDefault();
    next.focus();
  }
}

customElements.define('compare-structure', CompareStructure);
