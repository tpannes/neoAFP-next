/**
 * <page-search>: search in the page text of the shown AFP file (FR-060–FR-063): a search box,
 * the position among the hits ("2 / 7": every occurrence of the search words) and buttons for the
 * previous and next hit; Enter goes to the next hit, Shift+Enter to the previous one. A word
 * matches when it contains the search term (see src/lib/search).
 * The page text index is built in the parser worker in short low-priority slices the first time a
 * search is typed and again after files were added or the text code page changed; meanwhile hits
 * found so far are shown and the box says that indexing is running. For very large files the
 * library stops indexing at a memory limit (T230); the hit count then gets a "*" whose tooltip
 * names the pages searched.
 * The library returns the numbers of all pages with hits and how many occurrences each has, so the
 * count is exact however many pages there are; it gets a "+" while indexing may still add hits. The
 * occurrences themselves (`marks`) come with the first pages and are fetched (resolveSearchHit) for
 * the others when the search gets there or the page is shown (marksOf). After the user scrolled
 * elsewhere (`viewPage`), the next hit is searched from the page shown, the previous one before it.
 * Events: `hit` (detail: { pageNumber, itemIndex, charStart, charEnd }) for the page viewer to
 * show; `clear` when the box was emptied or the query has no hits; `marks` when the occurrences of
 * more pages are known, to draw them.
 */

import { t, onLanguageChange, applyTranslations } from '../i18n/i18n.js';
import { iconButton, icon } from '../icons.js';

let hints = 0;

/** Pages whose occurrences come with the answer to a query (the library resolves the first ones). */
const FIRST_RESULTS = 20;
/** The answer to an empty query. */
const NO_HITS = { results: [], terms: [], pages: new Int32Array(0), occurrences: new Uint32Array(0) };

/**
 * Position of the first page from a page number on.
 * @param {Int32Array} pages Page numbers, ascending.
 * @param {number} from Page number.
 * @returns {number} Index; the number of pages when all lie before it.
 */
function firstFrom(pages, from) {
  let low = 0;
  let high = pages.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (pages[middle] < from) low = middle + 1;
    else high = middle;
  }
  return low;
}

export class PageSearch extends HTMLElement {
  /** Starts without a query. */
  constructor() {
    super();
    /** Index of the current page in `pages`, −1 for none; occurrence on it (see #placeOf). */
    this.position = -1;
    this.occurrence = 0;
    /** The last hit shown, to find its place again after the text was edited. */
    this.anchor = null;
    /** Set while the place of `anchor` has to be found again. */
    this.unplaced = false;
    /** Page the viewer shows (set by the document view). */
    this.viewPage = null;
    this.#setResults(NO_HITS, '');
  }

  /** Builds the controls. */
  connectedCallback() {
    if (this.input) return;
    this.className = 'page-search';
    this.setAttribute('role', 'search');
    const box = document.createElement('label');
    box.className = 'search-box';
    this.input = document.createElement('input');
    this.input.type = 'search';
    this.input.dataset.i18nAttr = 'placeholder:search.placeholder,aria-label:search.placeholder';
    box.append(icon('search'), this.input);
    this.count = document.createElement('span');
    this.count.className = 'search-count';
    this.count.setAttribute('aria-live', 'polite');
    this.prev = iconButton('up', 'search.previous', { iconOnly: true });
    this.next = iconButton('down', 'search.next', { iconOnly: true });
    this.prev.addEventListener('click', () => this.step(-1));
    this.next.addEventListener('click', () => this.step(1));
    let timer = null;
    this.input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => this.run(), 250); });
    this.input.addEventListener('keydown', (e) => {
      // In edit mode F2 corrects the text at the current hit (US6 by keyboard).
      if (e.key === 'F2' && this.editable && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        this.dispatchEvent(new CustomEvent('edittext', { detail: this.current() }));
        return;
      }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      this.step(e.shiftKey ? -1 : 1);
    });
    // Announced with the field in edit mode.
    this.keysHint = document.createElement('span');
    this.keysHint.className = 'visually-hidden';
    this.keysHint.id = `search-edit-keys-${++hints}`;
    this.keysHint.dataset.i18n = 'textEdit.searchKey';
    this.append(box, this.count, this.prev, this.next, this.keysHint);
    applyTranslations(this);
    onLanguageChange(() => this.#showCount());
    this.#showCount();
  }

  /**
   * The occurrences on a page for marking, or null when not known (yet). Unknown occurrences of a
   * page with hits are fetched; a `marks` event follows.
   * @param {number} page Page number.
   * @returns {{itemIndex: number, charStart: number, charEnd: number}[]|null} Occurrences.
   */
  marksOf(page) {
    if (this.marks.has(page)) return this.marks.get(page);
    const position = firstFrom(this.pages, page);
    if (this.pages[position] !== page || this.pendingPages.has(page)) return null;
    this.pendingPages.add(page);
    const key = this.marksKey;
    this.#resolve(position).then(() => {
      if (this.marksKey === key) this.dispatchEvent(new CustomEvent('marks'));
    }).catch(() => {}).finally(() => this.pendingPages.delete(page));
    return null;
  }

  /**
   * Takes the answer to a query and keeps the occurrences already known.
   * @param {{results: object[], terms: string[], pages: Int32Array, occurrences: Uint32Array}} found
   *   Answer (Workspace.search of one document).
   * @param {string} key Query and file.
   * @returns {void}
   */
  #setResults({ results, terms, pages, occurrences }, key) {
    if (key !== this.marksKey) {
      this.marksKey = key;
      /** @type {Map<number, object[]>} page → occurrences (marks) of the current query */
      this.marks = new Map();
      this.pendingPages = new Set();
    }
    this.terms = terms;
    /** Pages with hits, ascending. */
    this.pages = pages;
    /** Occurrences on each of them. */
    this.occurrences = occurrences;
    this.total = occurrences.reduce((sum, n) => sum + n, 0);
    for (const [page, marks] of this.marks) this.#setCount(page, marks.length);
    for (const r of results) if (r.resolved !== false) this.#remember(r);
  }

  /**
   * Keeps the occurrences of a resolved result.
   * @param {object} hit Resolved search result.
   * @returns {void}
   */
  #remember(hit) {
    const { location } = hit;
    let marks = location.marks ?? [];
    if (!marks.length && location.itemIndex !== undefined && location.itemIndex !== null) marks = [{ itemIndex: location.itemIndex, charStart: location.charStart, charEnd: location.charEnd }];
    this.marks.set(location.pageNumber, marks);
    this.#setCount(location.pageNumber, marks.length);
  }

  /**
   * Corrects the number of occurrences of a page once they are known (at least 1 for a page with
   * hits).
   * @param {number} page Page number.
   * @param {number} count Occurrences found on it.
   * @returns {void}
   */
  #setCount(page, count) {
    const i = firstFrom(this.pages, page);
    if (this.pages[i] !== page) return;
    this.total += Math.max(1, count) - this.occurrences[i];
    this.occurrences[i] = Math.max(1, count);
  }

  /**
   * Connects the search to the worker.
   * @param {import('../worker-client.js').WorkerClient} client Worker client.
   * @returns {void}
   */
  attach(client) {
    this.client = client;
    client.on('progress', (p) => {
      if (p.phase !== 'search') return;
      // Only the shown document counts (it is indexed first; see #index). Once it is complete,
      // its final hits are fetched at once.
      const complete = p.done >= p.total || Boolean(p.completeFiles?.includes(this.fileId));
      if (complete && this.indexing && this.input.value.trim()) {
        // The "+" stays until the final hits are there; fetched once per document.
        if (this.finalFor !== this.fileId) {
          this.finalFor = this.fileId;
          this.run(true);
        }
        return;
      }
      this.indexing = !complete;
      // Show new hits now and then while the index grows; less often when searching takes long
      // (hundreds of thousands of pages), so the searches do not slow indexing down.
      const pause = Math.max(1500, 10 * (this.lastDuration ?? 0));
      if (this.input.value.trim() && Date.now() - (this.lastRun ?? 0) > pause) this.run(true);
      this.#showCount();
    });
  }

  /**
   * Sets the file to search in and clears the hits.
   * @param {string|null} fileId Document id.
   * @returns {void}
   */
  setFile(fileId) {
    this.fileId = fileId;
    this.finalFor = null;
    this.#setResults(NO_HITS, '');
    this.position = -1;
    this.anchor = null;
    this.viewPage = null;
    if (this.input?.value.trim()) this.run();
    else this.#showCount();
  }

  /**
   * Builds the index again (after files were added, the text code page changed or the text was
   * edited): positions known so far may no longer hold.
   */
  invalidate() {
    this.finalFor = null;
    this.marksKey = null;
    this.unplaced = true;
    if (this.started) this.#index();
    if (this.input?.value.trim()) this.run(true);
  }

  /** Builds the index in slices until it is complete; repeated calls join the running loop. */
  async #index() {
    this.started = true;
    this.pending = true;
    if (this.building) return;
    this.building = true;
    try {
      while (this.pending) {
        this.pending = false;
        for (;;) {
          const { done } = await this.client.request({ method: 'buildSearchIndex', args: [{ budgetMs: 100, firstFileId: this.fileId }], priority: 'low' });
          if (done) break;
        }
      }
    } finally {
      this.building = false;
      // With a query the new results set the state; until then the old count keeps its "+".
      if (this.input.value.trim()) this.run(true);
      else this.indexing = false;
    }
  }

  /**
   * Runs the current query.
   * @param {boolean} [keep] Keep the current hit (when hits are added while indexing).
   * @returns {Promise<void>} Resolves when the hits are known.
   */
  async run(keep = false) {
    const text = this.input.value.trim();
    this.lastRun = Date.now();
    const token = (this.token = (this.token ?? 0) + 1);
    if (!keep) this.anchor = null;
    if (!this.anchor) this.unplaced = false;
    if (!text || !this.fileId) {
      this.#setResults(NO_HITS, '');
      this.position = -1;
      this.#showCount();
      this.dispatchEvent(new CustomEvent('clear'));
      return;
    }
    if (!this.started) this.#index();
    const started = Date.now();
    const found = await this.client.request({ method: 'search', args: [{ text, fileId: this.fileId }, FIRST_RESULTS], priority: 'high' });
    this.lastDuration = Date.now() - started;
    if (token !== this.token) return;
    this.#setResults(found, `${this.fileId}\n${text}`);
    this.limited = found.limited;
    this.indexing = found.indexing && !found.limited; // the shown document only (see Workspace.search)
    if (keep && this.anchor) {
      const at = firstFrom(this.pages, this.anchor.pageNumber);
      this.position = this.pages[at] === this.anchor.pageNumber ? at : -1;
      if (this.unplaced) {
        // Its page may still wait to be indexed again; then the next run finds the place.
        if (this.position >= 0) {
          await this.#resolve(this.position);
          if (token !== this.token) return;
          this.occurrence = this.#placeOf(this.anchor);
          this.unplaced = false;
        }
        this.dispatchEvent(new CustomEvent('marks'));
      }
      this.#showCount();
    } else {
      this.position = -1;
      this.occurrence = 0;
      this.#showCount();
      if (this.pages.length) this.step(1);
      else this.dispatchEvent(new CustomEvent('clear'));
    }
  }

  /**
   * The occurrence a hit is now, after the text of its page was read again. When it is gone (the
   * text was corrected), the place between the ones before and after it: the next step then goes to
   * the one after it and not past it.
   * @param {{pageNumber: number, itemIndex?: number, charStart?: number}} hit Hit shown before.
   * @returns {number} Index among the marks of its page; a half between two of them.
   */
  #placeOf({ pageNumber, itemIndex = 0, charStart = 0 }) {
    const marks = this.marks.get(pageNumber) ?? [];
    const i = marks.findIndex((m) => m.itemIndex > itemIndex || (m.itemIndex === itemIndex && m.charStart >= charStart));
    if (i < 0) return marks.length - 0.5;
    return marks[i].itemIndex === itemIndex && marks[i].charStart === charStart ? i : i - 0.5;
  }

  /**
   * Fetches the occurrences on a page that came without them (T230).
   * @param {number} position Index in `pages`.
   * @returns {Promise<void>} Resolves when they are known.
   */
  async #resolve(position) {
    const pageNumber = this.pages[position];
    if (this.marks.has(pageNumber)) return;
    const key = this.marksKey;
    const hit = { terms: this.terms, location: { fileId: this.fileId, pageNumber } };
    const full = await this.client.request({ method: 'resolveSearchHit', args: [hit], priority: 'high' });
    if (this.marksKey === key) this.#remember(full);
  }

  /**
   * Goes to the next or previous occurrence, across pages (wrapping around). When the viewer shows
   * another page than the current hit's (the user scrolled), it goes to the first occurrence from
   * that page on (or the last one before it).
   * @param {number} delta 1 or −1.
   * @returns {Promise<void>} Resolves when the hit is shown.
   */
  async step(delta) {
    const { pages } = this;
    if (!pages.length) {
      if (this.input.value.trim()) this.run();
      return;
    }
    const token = (this.stepToken = (this.stepToken ?? 0) + 1);
    const here = this.viewPage;
    const inPage = delta > 0 ? Math.floor(this.occurrence) + 1 : Math.ceil(this.occurrence) - 1;
    if (this.position < 0 || (here && here !== pages[this.position])) {
      const from = here ?? this.anchor?.pageNumber ?? 1;
      let i = delta > 0 ? firstFrom(pages, from) : firstFrom(pages, from + 1) - 1;
      if (i < 0) i = pages.length - 1;
      if (i === pages.length) i = 0;
      if (!(await this.#enter(i, delta < 0, token, pages))) return;
    } else if (inPage >= 0 && inPage < this.occurrences[this.position]) {
      this.occurrence = inPage;
    } else if (!(await this.#enter((this.position + delta + pages.length) % pages.length, delta < 0, token, pages))) {
      return;
    }
    this.#showCount();
    this.anchor = this.#detail(this.position, this.occurrence);
    this.unplaced = false;
    this.dispatchEvent(new CustomEvent('hit', { detail: this.anchor }));
  }

  /**
   * Makes a page with hits current: its first occurrence, or its last one (going back). Shows the
   * page at once when its occurrences must be fetched first.
   * @param {number} position Index in `pages`.
   * @param {boolean} last Start at the last occurrence.
   * @param {number} token Step token (a newer step wins).
   * @param {Int32Array} pages The pages the step started with.
   * @returns {Promise<boolean>} False when the step was overtaken or failed.
   */
  async #enter(position, last, token, pages) {
    this.position = position;
    this.occurrence = 0;
    this.#showCount();
    if (!this.marks.has(pages[position])) {
      this.dispatchEvent(new CustomEvent('hit', { detail: { fileId: this.fileId, pageNumber: pages[position] } }));
      try {
        await this.#resolve(position);
      } catch {
        return false;
      }
      if (token !== this.stepToken || this.pages !== pages) return false;
    }
    if (last) this.occurrence = this.occurrences[position] - 1;
    return true;
  }

  /**
   * Whether F2 corrects the text at the current hit (edit mode).
   * @param {boolean} on On.
   */
  set editable(on) {
    this.editing = Boolean(on);
    if (!this.input) return;
    if (this.editing) this.input.setAttribute('aria-describedby', this.keysHint.id);
    else this.input.removeAttribute('aria-describedby');
  }

  /** @returns {boolean} Whether F2 corrects text. */
  get editable() {
    return Boolean(this.editing);
  }

  /**
   * The current occurrence: its page and glyph run range.
   * @returns {object|null} Detail as the `hit` event gives it (without a glyph run when the hit is
   *   gone), or null without a current hit.
   */
  current() {
    return this.position >= 0 ? this.#detail(this.position, this.occurrence) : null;
  }

  /**
   * The event detail for one occurrence: the page and the glyph run range of the occurrence.
   * @param {number} position Index in `pages`.
   * @param {number} occurrence Index among its marks.
   * @returns {object} Detail.
   */
  #detail(position, occurrence) {
    const pageNumber = this.pages[position];
    const mark = this.marks.get(pageNumber)?.[occurrence];
    return { fileId: this.fileId, pageNumber, ...(mark && { itemIndex: mark.itemIndex, charStart: mark.charStart, charEnd: mark.charEnd }) };
  }

  /** Shows the hit position, "no hits" or the indexing state. */
  #showCount() {
    if (!this.count) return;
    const text = this.input.value.trim();
    const n = this.pages.length;
    let label = '';
    if (text && n) {
      // Occurrences before the current one, and of all pages; "+" while indexing may add more.
      let index = 0;
      if (this.position >= 0) {
        index = Math.floor(this.occurrence) + 1;
        for (let i = 0; i < this.position; i++) index += this.occurrences[i];
      }
      label = t('search.position', { index, count: this.indexing ? `${this.total}+` : this.total });
    }
    else if (text && this.indexing) label = t('search.indexingShort');
    else if (text) label = t('search.none');
    // Indexing stopped at the memory limit: mark the count, the tooltip says which pages.
    if (text && this.limited) label = `${label} *`;
    this.count.textContent = label;
    this.count.title = this.limited ? t('search.limited', { pages: this.limited.pages, total: this.limited.totalPages }) : '';
    this.count.classList.toggle('limited', Boolean(this.limited && text));
    this.count.classList.toggle('busy', Boolean(this.indexing && text));
    this.prev.disabled = this.next.disabled = n === 0;
  }
}

customElements.define('page-search', PageSearch);
