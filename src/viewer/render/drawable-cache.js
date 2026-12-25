/**
 * Keeps drawn or decoded images for the next use, up to a number of pixels. The comparison goes
 * through every page of two files: without a limit, files with a scan on each page would fill the
 * memory (an A4 page at 300 dpi takes 35 MB).
 */

/** Pixels kept at most: 400 MB at four bytes each. */
const MAX_PIXELS = 1e8;

/**
 * Images by key; the ones not used for the longest time go first.
 */
export class DrawableCache {
  /**
   * Creates an empty cache.
   * @param {number} [maxPixels] Pixels kept at most.
   */
  constructor(maxPixels = MAX_PIXELS) {
    this.maxPixels = maxPixels;
    /** @type {Map<string, {promise: Promise<any>, pixels: number}>} In the order of their last use. */
    this.entries = new Map();
    this.pixels = 0;
  }

  /**
   * Gives an image, made on first use.
   * @param {string} key Key.
   * @param {() => Promise<{width: number, height: number}|null>} make Makes the image.
   * @returns {Promise<any>} The image. It stays usable when the cache lets go of it.
   */
  get(key, make) {
    let entry = this.entries.get(key);
    if (entry) this.entries.delete(key);
    else {
      entry = { promise: make(), pixels: 0 };
      const made = entry;
      made.promise.then((image) => {
        if (this.entries.get(key) !== made) return;
        made.pixels = (image?.width ?? 0) * (image?.height ?? 0);
        this.pixels += made.pixels;
        this.#shrink(key);
      }, () => {
        // Not kept: the next use tries again.
        if (this.entries.get(key) === made) this.entries.delete(key);
      });
    }
    this.entries.set(key, entry);
    return entry.promise;
  }

  /**
   * Lets go of the oldest images until the rest fits.
   * @param {string} newest Key of the image that stays in any case.
   */
  #shrink(newest) {
    for (const [key, { pixels }] of this.entries) {
      if (this.pixels <= this.maxPixels) return;
      if (key === newest || !pixels) continue;
      this.entries.delete(key);
      this.pixels -= pixels;
    }
  }

  /**
   * Forgets everything.
   * @returns {void}
   */
  clear() {
    this.entries.clear();
    this.pixels = 0;
  }
}
