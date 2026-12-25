/**
 * A comparison of two files (specs/003-afp-compare): pairs the pages, compares every pair in the
 * background, the shown one first, and keeps the results. Has no user interface: the compare
 * screen listens to `change` events. Drawing and comparing are handed in, so that tests can run it
 * without a browser.
 */

import { matchPages, inkSignature, INK_DPI } from '../../lib/compare/page-match.js';
import { compareWords } from '../../lib/compare/text-compare.js';
import { COMPARE_DPI, toleranceRadius } from '../../lib/compare/image-compare.js';

/** Page units per millimeter. */
const UNITS_PER_MM = 1440 / 25.4;
/** Pairs worked on at the same time: one is drawn while another one is compared. */
const LANES = 2;
/** Page sizes closer than this (page units, about 0.02 mm) are equal: rounding of the units of measure. */
const SAME_SIZE = 1;

/**
 * @typedef {object} PairResult
 * @property {'waiting'|'same'|'different'|'onlyLeft'|'onlyRight'|'failed'} state State.
 * @property {('image'|'words'|'pageSize')[]} reasons What differs.
 * @property {object[]} boxes Changed areas (fractions of the frame).
 * @property {object[]} words Changed words (compareWords).
 * @property {{left: number[], right: number[]}|null} sizes Page sizes in page units.
 * @property {boolean} identical Not a single pixel differs: the result holds at every tolerance.
 * @property {boolean} substituted Drawn with a substitute font or without a missing resource.
 */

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
    this.hideTestPrint = false;
    /** @type {{left: number, right: number}[]} Page numbers; 0: no such page. */
    this.pairs = [];
    /** @type {PairResult[]} */
    this.results = [];
    /** Whether the pairs come from the content; until then pages are paired by number. */
    this.matched = false;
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
    this.pause();
    this.left = left;
    this.right = right;
    this.pagesRead = 0;
    const n = left && right ? left.pageCount : 0;
    const m = left && right ? right.pageCount : 0;
    this.pairs = Array.from({ length: Math.max(n, m) }, (_, i) => ({ left: i < n ? i + 1 : 0, right: i < m ? i + 1 : 0 }));
    this.matched = left?.id === right?.id;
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
    this.pause();
    this.results = this.results.map((r, i) => (r.state !== 'same' && r.state !== 'different' ? r : r.identical || this.left.id === this.right.id ? r : this.#blank(this.pairs[i])));
    this.#changed();
    if (again) this.start();
  }

  /** Stops the work; start() goes on where it stopped. */
  pause() {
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
    if (!this.matched) await this.#match(mine);
    if (mine !== this.generation) return;
    const taken = new Set();
    await Promise.all(Array.from({ length: LANES }, () => this.#lane(mine, taken)));
    if (mine !== this.generation) return;
    this.running = false;
    this.#changed();
  }

  /**
   * Compares a failed pair again.
   * @param {number} i Position of the pair.
   * @returns {Promise<void>} Resolves when done.
   */
  retry(i) {
    this.results[i] = this.#blank(this.pairs[i]);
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
      let result;
      try {
        result = await this.#comparePair(this.pairs[i]);
      } catch {
        result = { ...this.#blank(this.pairs[i]), state: 'failed' };
      }
      taken.delete(i);
      if (mine !== this.generation) return;
      this.results[i] = result;
      this.#changed();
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
    return page ? this.request('getComparePage', [this[side].id, page, { hideTestPrint: this.hideTestPrint }], high) : null;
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
    const words = compareWords(a.words, b.words, { frame, tolerance: this.tolerance * UNITS_PER_MM });
    const radius = toleranceRadius(this.tolerance);
    const image = await this.compare(await this.raster(a.model, COMPARE_DPI), await this.raster(b.model, COMPARE_DPI), { radius });
    const reasons = [];
    if (sizes.left.some((v, i) => Math.abs(v - sizes.right[i]) > SAME_SIZE)) reasons.push('pageSize');
    if (image.changed) reasons.push('image');
    if (words.length) reasons.push('words');
    const substituted = [a, b].some((p) => p.model.items.some((item) => item.type === 'placeholder' || item.font?.kind === 'substitute'));
    return { state: reasons.length ? 'different' : 'same', reasons, boxes: image.boxes, words, sizes, identical: image.identical && !words.length, substituted };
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
    return this.compare(await draw(a), await draw(b), { radius: toleranceRadius(this.tolerance), overlay: true });
  }

  /**
   * Reads the pages of both files and pairs them by content. The page on screen stays on screen.
   * @param {number} mine Generation this work belongs to.
   * @returns {Promise<void>} Resolves when the pairs are known or the work was stopped.
   */
  async #match(mine) {
    this.pagesRead = 0;
    const signatures = [];
    for (const { id, pageCount } of [this.left, this.right]) {
      const list = [];
      for (let page = 1; page <= pageCount; page++) {
        list.push(await this.#signature(id, page));
        if (mine !== this.generation) return;
        this.pagesRead++;
        this.#changed();
      }
      signatures.push(list);
    }
    const before = this.pairs[this.shown];
    this.pairs = matchPages(...signatures);
    this.matched = true;
    this.shown = Math.max(0, this.pairs.findIndex((p) => (before?.left ? p.left === before.left : p.right === before?.right)));
    this.results = this.pairs.map((p) => this.#blank(p));
    this.#changed();
  }

  /**
   * The signature of a page.
   * @param {string} id File id.
   * @param {number} page Page number.
   * @returns {Promise<object>} Signature; an empty one, which matches no page, if the page cannot be read.
   */
  async #signature(id, page) {
    try {
      const words = await this.request('getCompareSignature', [id, page, { hideTestPrint: this.hideTestPrint }], false);
      if (words) return words;
      return inkSignature(await this.raster(await this.request('getRenderModel', [id, page], false), INK_DPI));
    } catch {
      return {};
    }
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
   *   includes pages of one file only, but not failed pairs.
   */
  counts() {
    const n = { total: this.results.length, done: 0, different: 0, failed: 0 };
    for (const { state } of this.results) {
      if (state !== 'waiting') n.done++;
      if (state === 'failed') n.failed++;
      else if (state !== 'waiting' && state !== 'same') n.different++;
    }
    return n;
  }
}
