/**
 * A comparison of two files (specs/003-afp-compare): pairs the pages, compares every pair in the
 * background, the shown one first, and keeps the results. Has no user interface: the compare
 * screen listens to `change` events. Drawing and comparing are handed in, so that tests can run it
 * without a browser.
 */

import { matchPages, alikePages, inkSignature, INK_DPI, SAME_SIZE } from '../../lib/compare/page-match.js';
import { compareWords } from '../../lib/compare/text-compare.js';
import { areasOfPage, areaPixels, firstPages, whiten, wordsOutside } from '../../lib/compare/areas.js';
import { COMPARE_DPI, toleranceRadius } from '../../lib/compare/image-compare.js';

/** Page units per millimeter. */
const UNITS_PER_MM = 1440 / 25.4;
/** Pairs worked on at the same time: one is drawn while another one is compared. */
const LANES = 2;

/**
 * @typedef {object} PairResult
 * @property {'waiting'|'same'|'different'|'onlyLeft'|'onlyRight'|'failed'} state State.
 * @property {('image'|'words'|'pageSize')[]} reasons What differs.
 * @property {object[]} boxes Changed areas (fractions of the frame).
 * @property {object[]} words Changed words (compareWords).
 * @property {{left: number[], right: number[]}|null} sizes Page sizes in page units.
 * @property {boolean} identical Not a single pixel or word differs, areas left out included: the
 *   result holds at every tolerance and with any areas.
 * @property {boolean} substituted Drawn with a substitute font or without a missing resource.
 * @property {{left: boolean, right: boolean}} [testPrint] Whether a test print was found on the pages.
 */

/**
 * Whether two pages have the same words in the same order at the same places.
 * @param {object[]} a Words on the left.
 * @param {object[]} b Words on the right.
 * @returns {boolean} True when no tolerance and no area can make a difference.
 */
const sameWords = (a, b) => a.length === b.length && a.every((w, i) => w.text === b[i].text && w.box.every((v, k) => v === b[i].box[k]));

/**
 * The comparison.
 */
export class CompareRun extends EventTarget {
  /**
   * Creates a comparison without files.
   * @param {object} o Connections.
   * @param {(method: string, args: any[], high: boolean) => Promise<any>} o.request Calls the parser worker.
   * @param {(model: object, dpi: number) => Promise<object>} o.raster Draws a page into pixels.
   * @param {(left: object|null, right: object|null, options: object) => Promise<object>} o.compare
   *   Compares two drawn pages (compareImages).
   */
  constructor({ request, raster, compare }) {
    super();
    this.request = request;
    this.raster = raster;
    this.compare = compare;
    this.left = null;
    this.right = null;
    this.tolerance = 0;
    /** @type {import('../../lib/compare/areas.js').Area[]} Areas that do not count. */
    this.areas = [];
    /** @type {{left: Set<number>, right: Set<number>}|null} First pages of the documents; null: not read yet. */
    this.firstPages = null;
    /** @type {{left: number, right: number}[]} Page numbers; 0: no such page. */
    this.pairs = [];
    /** @type {PairResult[]} */
    this.results = [];
    /** Whether the pairs come from the content; until then pages are paired by number. */
    this.matched = false;
    /** Whether some pages could only be paired in order (matchPages). */
    this.unaligned = false;
    /** Pages that could not be read for the pairing: they, and pages near them, may be paired wrongly. */
    this.unread = 0;
    this.pagesRead = 0;
    /** Position of the pair on screen (from 0). */
    this.shown = 0;
    /** Counts the settings: work begun before the last change is thrown away. */
    this.generation = 0;
    this.running = false;
  }

  /** Tells the listeners that something changed. */
  #changed() {
    this.dispatchEvent(new Event('change'));
  }

  /**
   * Chooses the two files; everything is compared anew when start() is called.
   * @param {{id: string, pageCount: number}|null} left Left file.
   * @param {{id: string, pageCount: number}|null} right Right file.
   * @returns {void}
   */
  setFiles(left, right) {
    this.#halt();
    this.unaligned = false;
    this.unread = 0;
    this.left = left;
    this.right = right;
    this.pagesRead = 0;
    this.firstPages = null;
    /** Whether the pairs came from the content before the areas changed. */
    this.pairedOnce = false;
    const n = left && right ? left.pageCount : 0;
    const m = left && right ? right.pageCount : 0;
    this.pairs = Array.from({ length: Math.max(n, m) }, (_, i) => ({ left: i < n ? i + 1 : 0, right: i < m ? i + 1 : 0 }));
    this.matched = Boolean(left && right) && left.id === right.id;
    this.shown = 0;
    this.results = this.pairs.map((p) => this.#blank(p));
    this.#changed();
  }

  /**
   * The result of a pair before it is compared.
   * @param {{left: number, right: number}} pair Pair.
   * @returns {PairResult} Result.
   */
  #blank(pair) {
    const state = !this.matched ? 'waiting' : !pair.right ? 'onlyLeft' : !pair.left ? 'onlyRight' : this.left.id === this.right.id ? 'same' : 'waiting';
    return { state, reasons: [], boxes: [], words: [], sizes: null, identical: false, substituted: false };
  }

  /**
   * Sets the shift that is no difference. Results that hold at every tolerance are kept.
   * @param {number} mm Millimeters.
   * @returns {void}
   */
  setTolerance(mm) {
    if (mm === this.tolerance) return;
    this.tolerance = mm;
    const again = this.running;
    this.#halt();
    this.results = this.results.map((r, i) => (r.state !== 'same' && r.state !== 'different' ? r : r.identical || this.left.id === this.right.id ? r : this.#blank(this.pairs[i])));
    if (again) this.start();
    this.#changed();
  }

  /**
   * Sets the areas that do not count. Results they do not touch are kept. The pages are paired
   * again, because the words in the areas have no say in it; until then the pairs stay.
   * @param {import('../../lib/compare/areas.js').Area[]} areas Areas.
   * @returns {void}
   */
  setAreas(areas) {
    if (JSON.stringify(areas) === JSON.stringify(this.areas)) return;
    const before = this.pairs.map((p) => JSON.stringify(this.areasOf(p)));
    this.areas = areas;
    const again = this.running;
    this.#halt();
    if (this.left && this.right && this.left.id !== this.right.id) {
      this.results = this.results.map((r, i) => {
        const compared = r.state === 'same' || r.state === 'different';
        return !compared || r.identical || before[i] === JSON.stringify(this.areasOf(this.pairs[i])) ? r : { ...this.#blank(this.pairs[i]), state: 'waiting' };
      });
      this.matched = false;
      this.pagesRead = 0;
    }
    // Before the listeners hear of it: who waits for the pairs sees that the work goes on.
    if (again) this.start();
    this.#changed();
  }

  /**
   * The areas that apply to a pair. The left page decides whether it is a first page.
   * @param {{left: number, right: number}} pair Pair.
   * @param {import('../../lib/compare/areas.js').Area[]} [areas] Areas to pick from.
   * @returns {import('../../lib/compare/areas.js').Area[]} Areas; all of them while the first
   *   pages are not known yet.
   */
  areasOf(pair, areas = this.areas) {
    if (!this.firstPages) return areas;
    return areasOfPage(areas, pair.left ? this.firstPages.left.has(pair.left) : this.firstPages.right.has(pair.right));
  }

  /**
   * Waits until the pages are paired with the present settings, for a report.
   * @param {() => void} onStep Called while pages are read.
   * @param {() => boolean} cancelled Whether nobody waits any more.
   * @returns {Promise<void>} Resolves when paired, stopped or cancelled (see `matched`).
   */
  async whenMatched(onStep, cancelled) {
    if (this.matched) return;
    this.start();
    if (!this.running) return;
    await new Promise((resolve) => {
      const step = () => {
        if (!this.matched && this.running && !cancelled()) {
          onStep();
          return;
        }
        this.removeEventListener('change', step);
        resolve();
      };
      this.addEventListener('change', step);
    });
  }

  /** Stops the work; start() goes on where it stopped. */
  pause() {
    const stopped = this.running;
    this.#halt();
    if (stopped) this.#changed();
  }

  /** Stops the work without a word: the caller changes the settings and tells of that. */
  #halt() {
    this.generation++;
    this.running = false;
  }

  /**
   * Compares what is not compared yet.
   * @returns {Promise<void>} Resolves when all pairs are done or the work was stopped.
   */
  async start() {
    if (this.running || !this.left || !this.right) return;
    this.running = true;
    const mine = this.generation;
    if (!this.firstPages) {
      const [left, right] = await Promise.all([this.left, this.right].map((f) => this.#firstPages(f)));
      if (mine !== this.generation) return;
      this.firstPages = { left, right };
      this.#changed();
    }
    const taken = new Set();
    // Changed areas: the pair on screen comes before the pairing, so that the effect shows at once.
    const shown = this.results[this.shown];
    if (this.pairedOnce && shown?.state === 'waiting' && this.pairs[this.shown].left && this.pairs[this.shown].right) await this.#compareAt(this.shown, mine);
    if (mine !== this.generation) return;
    if (!this.matched) await this.#match(mine);
    if (mine !== this.generation) return;
    await Promise.all(Array.from({ length: LANES }, () => this.#lane(mine, taken)));
    if (mine !== this.generation) return;
    this.running = false;
    this.#changed();
  }

  /**
   * Compares a failed pair again. If pages could not be read for the pairing, all are paired again.
   * @param {number} i Position of the pair.
   * @returns {Promise<void>} Resolves when done.
   */
  retry(i) {
    this.results[i] = this.#blank(this.pairs[i]);
    if (this.unread) {
      this.#halt();
      this.matched = false;
    }
    this.#changed();
    return this.running ? Promise.resolve() : this.start();
  }

  /**
   * Compares one waiting pair after the other, the one on screen first.
   * @param {number} mine Generation this work belongs to.
   * @param {Set<number>} taken Pairs some lane works on.
   * @returns {Promise<void>} Resolves when nothing is left or the work was stopped.
   */
  async #lane(mine, taken) {
    while (mine === this.generation) {
      const free = (r, i) => r.state === 'waiting' && !taken.has(i);
      const i = this.results[this.shown] && free(this.results[this.shown], this.shown) ? this.shown : this.results.findIndex(free);
      if (i < 0) return;
      taken.add(i);
      await this.#compareAt(i, mine);
      taken.delete(i);
    }
  }

  /**
   * Compares the pair at a position and keeps the result.
   * @param {number} i Position.
   * @param {number} mine Generation this work belongs to.
   * @returns {Promise<void>} Resolves when done; a result of an older generation is thrown away.
   */
  async #compareAt(i, mine) {
    let result;
    try {
      result = await this.#comparePair(this.pairs[i]);
    } catch {
      result = { ...this.#blank(this.pairs[i]), state: 'failed' };
    }
    if (mine !== this.generation) return;
    this.results[i] = result;
    this.#changed();
  }

  /**
   * Reads which pages are the first ones of their document.
   * @param {{id: string, pageCount: number}} file File.
   * @returns {Promise<Set<number>>} Page numbers; page 1 if the documents cannot be read.
   */
  async #firstPages(file) {
    try {
      return firstPages(await this.request('getDocumentOutline', [file.id], false));
    } catch {
      return new Set([1]);
    }
  }

  /**
   * Fetches a page of a side.
   * @param {'left'|'right'} side Side.
   * @param {number} page Page number, 0 for none.
   * @param {boolean} [high] Whether the user waits for it.
   * @returns {Promise<{model: object, words: object[]}|null>} Page, or null.
   */
  async #page(side, page, high = false) {
    return page ? this.request('getComparePage', [this[side].id, page], high) : null;
  }

  /**
   * Compares the two pages of a pair.
   * @param {{left: number, right: number}} pair Pair with two pages.
   * @returns {Promise<PairResult>} Result.
   */
  async #comparePair(pair) {
    const [a, b] = await Promise.all([this.#page('left', pair.left), this.#page('right', pair.right)]);
    const size = (p) => [p.model.widthUnits, p.model.heightUnits];
    const sizes = { left: size(a), right: size(b) };
    const frame = { width: Math.max(sizes.left[0], sizes.right[0]), height: Math.max(sizes.left[1], sizes.right[1]) };
    const areas = this.areasOf(pair);
    const wordOptions = { frame, tolerance: this.tolerance * UNITS_PER_MM };
    const words = compareWords(wordsOutside(a.words, areas), wordsOutside(b.words, areas), wordOptions);
    const radius = toleranceRadius(this.tolerance);
    const image = await this.compare(await this.raster(a.model, COMPARE_DPI), await this.raster(b.model, COMPARE_DPI), { radius, skip: areaPixels(areas, COMPARE_DPI) });
    const reasons = [];
    if (sizes.left.some((v, i) => Math.abs(v - sizes.right[i]) > SAME_SIZE)) reasons.push('pageSize');
    if (image.changed) reasons.push('image');
    if (words.length) reasons.push('words');
    const substituted = [a, b].some((p) => p.model.items.some((item) => item.type === 'placeholder' || item.font?.kind === 'substitute'));
    const [left, right] = [a, b].map((p) => p.model.items.some((item) => item.testPrint));
    return { state: reasons.length ? 'different' : 'same', reasons, boxes: image.boxes, words, sizes, identical: image.identical && sameWords(a.words, b.words), substituted, testPrint: { left, right } };
  }

  /**
   * Draws the overlay of a pair.
   * @param {number} i Position of the pair.
   * @returns {Promise<{width: number, height: number, overlay: Uint8ClampedArray}>} Image.
   */
  async overlay(i) {
    const pair = this.pairs[i];
    const [a, b] = await Promise.all([this.#page('left', pair.left, true), this.#page('right', pair.right, true)]);
    const draw = (p) => (p ? this.raster(p.model, COMPARE_DPI) : null);
    return this.compare(await draw(a), await draw(b), { radius: toleranceRadius(this.tolerance), overlay: true, skip: areaPixels(this.areasOf(pair), COMPARE_DPI) });
  }

  /**
   * Reads the pages of both files and pairs them by content. The page on screen stays on screen.
   * @param {number} mine Generation this work belongs to.
   * @returns {Promise<void>} Resolves when the pairs are known or the work was stopped.
   */
  async #match(mine) {
    this.pagesRead = 0;
    const signatures = [];
    const missing = [];
    const read = (side, page) => this.#signature(this[side].id, page, areasOfPage(this.areas, this.firstPages[side].has(page)));
    for (const side of ['left', 'right']) {
      const list = [];
      for (let page = 1; page <= this[side].pageCount; page++) {
        const signature = await read(side, page);
        if (mine !== this.generation) return;
        if (!signature) missing.push({ side, page, list });
        // An empty signature matches no page.
        list.push(signature ?? {});
        this.pagesRead++;
        this.#changed();
      }
      signatures.push(list);
    }
    // What failed for a moment only is read by now.
    let unread = 0;
    for (const { side, page, list } of missing) {
      const signature = await read(side, page);
      if (mine !== this.generation) return;
      if (signature) list[page - 1] = signature;
      else unread++;
    }
    this.unread = unread;
    // Pages with the same words are told apart by their look.
    for (const [side, positions] of Object.entries(alikePages(...signatures))) {
      const list = signatures[side === 'left' ? 0 : 1];
      for (const i of positions) {
        const ink = await this.#ink(this[side].id, i + 1, areasOfPage(this.areas, this.firstPages[side].has(i + 1))).catch(() => null);
        if (mine !== this.generation) return;
        if (ink) list[i] = { ...list[i], ...ink };
      }
    }
    const before = this.pairs[this.shown];
    // Compared before the pages were paired again: what is not waiting still holds.
    const known = new Map(this.pairs.map((p, i) => [`${p.left}-${p.right}`, this.results[i]]).filter(([, r]) => r.state !== 'waiting'));
    this.unaligned = false;
    this.pairs = matchPages(...signatures, () => { this.unaligned = true; });
    this.matched = true;
    this.pairedOnce = true;
    this.shown = Math.max(0, this.pairs.findIndex((p) => (before?.left ? p.left === before.left : p.right === before?.right)));
    this.results = this.pairs.map((p) => known.get(`${p.left}-${p.right}`) ?? this.#blank(p));
    this.#changed();
  }

  /**
   * The signature of a page.
   * @param {string} id File id.
   * @param {number} page Page number.
   * @param {import('../../lib/compare/areas.js').Area[]} areas Areas of this page.
   * @returns {Promise<object|null>} Signature, or null if the page cannot be read.
   */
  async #signature(id, page, areas) {
    try {
      return await this.request('getCompareSignature', [id, page, { areas }], false) ?? await this.#ink(id, page, areas);
    } catch {
      return null;
    }
  }

  /**
   * The signature of a page by its look, without the areas that do not count.
   * @param {string} id File id.
   * @param {number} page Page number.
   * @param {import('../../lib/compare/areas.js').Area[]} areas Areas of this page.
   * @returns {Promise<import('../../lib/compare/page-match.js').PageSignature>} Signature.
   */
  async #ink(id, page, areas) {
    const model = await this.request('getRenderModel', [id, page], false);
    return { ...inkSignature(whiten(await this.raster(model, INK_DPI), areaPixels(areas, INK_DPI))), size: [model.widthUnits, model.heightUnits] };
  }

  /**
   * Finds the next pair with a difference.
   * @param {1|-1} direction Direction.
   * @returns {number} Position, or −1 if there is none.
   */
  nextDifference(direction) {
    for (let i = this.shown + direction; i >= 0 && i < this.results.length; i += direction) {
      if (['different', 'onlyLeft', 'onlyRight'].includes(this.results[i].state)) return i;
    }
    return -1;
  }

  /**
   * Counts the pairs by state.
   * @returns {{total: number, done: number, different: number, failed: number}} Numbers; `different`
   *   includes pages of one file only, but not failed pairs. Nothing is done before the pages are
   *   paired: results kept from other settings may belong to pairs that will not stay.
   */
  counts() {
    const n = { total: this.results.length, done: 0, different: 0, failed: 0 };
    if (!this.matched) return n;
    for (const { state } of this.results) {
      if (state !== 'waiting') n.done++;
      if (state === 'failed') n.failed++;
      else if (state !== 'waiting' && state !== 'same') n.different++;
    }
    return n;
  }
}
