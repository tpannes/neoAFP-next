/**
 * The structure comparison of two files (specs/003-afp-compare): asks the parser worker step by
 * step — the resources, then what lies before every page pair and the pair itself — so that the
 * screen shows the first differences soon and the work can stop between two steps. Has no user
 * interface; listeners get `change` events.
 */

/** Differences kept at most; the others are only counted. */
const MAX_KEPT = 20000;

/**
 * @typedef {object} Section
 * @property {'resources'|'before'|'page'|'after'|'file'} place Where: the inline resources, the
 *   fields before a page pair, inside it, after the last pair, or in files without a pair.
 * @property {{left: number, right: number}|null} pair Page numbers the place refers to.
 * @property {object[]} differences Differences (structure-compare.js).
 * @property {number} more Differences left out.
 */

/** The comparison. */
export class StructureRun extends EventTarget {
  /**
   * Creates a comparison without files.
   * @param {(method: string, args: any[]) => Promise<any>} request Calls the parser worker.
   */
  constructor(request) {
    super();
    this.request = request;
    this.setFiles(null, null);
  }

  /**
   * Chooses the two files; nothing is compared until the page pairs are known.
   * @param {string|null} leftId Left file.
   * @param {string|null} rightId Right file.
   * @returns {void}
   */
  setFiles(leftId, rightId) {
    this.pause();
    this.leftId = leftId;
    this.rightId = rightId;
    this.#reset(null);
  }

  /**
   * Sets the page pairs; other pairs than before are compared from the start.
   * @param {{left: number, right: number}[]} pairs Pairs in order; page number 0: only one file has the page.
   * @returns {void}
   */
  setPairs(pairs) {
    if (pairs === this.pairs) return;
    const both = pairs.filter((p) => p.left && p.right);
    const same = this.steps && both.length === this.both.length && both.every((p, i) => p.left === this.both[i].left && p.right === this.both[i].right);
    if (!same) {
      this.pause();
      this.#reset(both);
    }
    this.pairs = pairs;
  }

  /**
   * Forgets the results.
   * @param {{left: number, right: number}[]|null} both Pairs with two pages, null if not known.
   * @returns {void}
   */
  #reset(both) {
    this.pairs = null;
    this.both = both ?? [];
    const none = { left: 0, right: 0 };
    /** @type {object[]|null} Steps (compareStructureStep), null before the pages are paired. */
    this.steps = both && [{ resources: true }, ...[...both, none].map((to, i) => ({ from: both[i - 1] ?? none, to }))];
    this.done = 0;
    this.failed = 0;
    this.kept = 0;
    /** Begin fields whose End fields are still to come, from step to step (compareStructureStep). */
    this.open = [];
    /** @type {Section[]} Places with differences, in the order of the files. */
    this.sections = [];
    this.dispatchEvent(new Event('change'));
  }

  /** Stops after the step at work; start() goes on where it stopped. */
  pause() {
    this.generation = (this.generation ?? 0) + 1;
    const stopped = this.running;
    this.running = false;
    if (stopped) this.dispatchEvent(new Event('change'));
  }

  /**
   * Compares the structure to the end, for a report.
   * @param {{left: number, right: number}[]} pairs Page pairs.
   * @param {() => void} onStep Called after every step.
   * @param {() => boolean} cancelled Whether the result is no longer wanted: work that began here is
   *   then stopped after the step at work, work that ran before goes on.
   * @returns {Promise<void>} Resolves when finished, stopped or cancelled (see `finished`).
   */
  finish(pairs, onStep, cancelled) {
    this.setPairs(pairs);
    if (this.finished) return Promise.resolve();
    const mine = !this.running;
    return new Promise((resolve) => {
      const step = () => {
        if (!this.finished && this.running && !cancelled()) {
          onStep();
          return;
        }
        this.removeEventListener('change', step);
        if (mine && this.running && !this.finished) this.pause();
        resolve();
      };
      this.addEventListener('change', step);
      this.start();
      // Without files nothing starts and no event would come.
      if (!this.running) step();
    });
  }

  /** Whether everything is compared. */
  get finished() {
    return Boolean(this.steps) && this.done === this.steps.length;
  }

  /**
   * Compares the steps that are left.
   * @returns {Promise<void>} Resolves when done or stopped.
   */
  async start() {
    if (this.running || !this.steps || this.finished || !this.leftId || !this.rightId) return;
    this.running = true;
    const mine = this.generation;
    while (this.done < this.steps.length) {
      const step = this.steps[this.done];
      let result = null;
      try {
        result = await this.request('compareStructure', [this.leftId, this.rightId, this.open.length ? { ...step, open: this.open } : step]);
      } catch {
        // Counted below; the other steps go on.
      }
      if (mine !== this.generation) return;
      this.done++;
      if (!result) this.failed++;
      else {
        const { to, from } = step;
        this.open = result.open ?? [];
        const place = step.resources ? 'resources' : to.left ? 'before' : from.left ? 'after' : 'file';
        this.#keep({ place, pair: step.resources ? null : to.left ? to : from }, result);
        if (result.page) this.#keep({ place: 'page', pair: to }, result.page);
      }
      this.dispatchEvent(new Event('change'));
    }
    this.running = false;
  }

  /**
   * Keeps the differences of a place.
   * @param {{place: string, pair: object|null}} where Place.
   * @param {{differences: object[], more: number}} found Differences.
   * @returns {void}
   */
  #keep(where, { differences, more }) {
    if (!differences.length && !more) return;
    const kept = differences.slice(0, MAX_KEPT - this.kept);
    this.kept += kept.length;
    this.sections.push({ ...where, differences: kept, more: more + differences.length - kept.length });
  }
}
