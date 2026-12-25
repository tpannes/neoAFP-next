/**
 * Page matching (AFP compare, FR-010): decides which page of the left file belongs to which page
 * of the right one, so that a page added to or removed from one file does not make all later
 * pages differ. Taken over from neoPCL (same author and license) with bounded memory.
 *
 * Every page gets a signature: its words, or for a page without text (a scanned page) the ink in
 * a coarse grid. The page lists are aligned in order (pages never cross) so that the sum of the
 * similarities is largest. Pages without a counterpart between two matches are paired one by one
 * as far as they go (a page whose text changed completely); the rest is in one file only. Lists too
 * long for one table are first divided at pages that are unique and equal in both.
 */

/** Similarity from which two pages can be the same page, in thousandths. */
const MIN_SIMILAR = 400;
/** Extra room beside the diagonal of the alignment: pages may shift by this much and back. */
const BAND = 64;
/** Table cells at most (six bytes each). */
const MAX_CELLS = 4e6;
/** Block size of the ink grid in pixels. */
const INK_BLOCK = 4;
/** Resolution for drawing pages without text for their signature. */
export const INK_DPI = 10;

/**
 * @typedef {{words: Uint32Array, order: number}|{ink: Uint8Array, columns: number}} PageSignature
 *   The sorted hashes of the words of a page and a hash of the words in their order, or the mean ink per block (0–255), row by row.
 */

/**
 * Signature of a page with text.
 * @param {string[]} words Words of the page.
 * @returns {{words: Uint32Array, order: number}} Signature.
 */
export function wordSignature(words) {
  const hashes = Uint32Array.from(words, hashText);
  let order = 0x811c9dc5;
  for (const h of hashes) order = Math.imul(order ^ h, 0x01000193) ^ (order >>> 15);
  return { words: hashes.sort(), order: order >>> 0 };
}

/**
 * Hash of a text (FNV-1a, 32 bits).
 * @param {string} text Text.
 * @returns {number} Hash.
 */
function hashText(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/**
 * Signature of a page without text: mean ink per block of the page drawn small.
 * @param {{width: number, height: number, pixels: Uint8ClampedArray}} img Page (RGBA).
 * @returns {{ink: Uint8Array, columns: number}} Signature.
 */
export function inkSignature(img) {
  const columns = Math.ceil(img.width / INK_BLOCK);
  const rows = Math.ceil(img.height / INK_BLOCK);
  const sum = new Float64Array(columns * rows);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const p = (y * img.width + x) * 4;
      sum[Math.floor(y / INK_BLOCK) * columns + Math.floor(x / INK_BLOCK)] += 255 - (img.pixels[p] * 0.3 + img.pixels[p + 1] * 0.59 + img.pixels[p + 2] * 0.11);
    }
  }
  return { ink: Uint8Array.from(sum, (v) => Math.round(v / (INK_BLOCK * INK_BLOCK))), columns };
}

/**
 * How similar two pages are.
 * @param {PageSignature} a Left page.
 * @param {PageSignature} b Right page.
 * @returns {number} 0 (nothing in common) to 1000 (same words in the same order, or same ink).
 */
export function similarity(a, b) {
  if (a.words && b.words) {
    const all = a.words.length + b.words.length;
    if (!all) return 1000;
    let common = 0;
    for (let i = 0, j = 0; i < a.words.length && j < b.words.length;) {
      if (a.words[i] === b.words[j]) {
        common++;
        i++;
        j++;
      } else if (a.words[i] < b.words[j]) i++;
      else j++;
    }
    return a.order === b.order && 2 * common === all ? 1000 : Math.min(999, Math.round((2000 * common) / all));
  }
  if (!a.ink || !b.ink || a.columns !== b.columns || a.ink.length !== b.ink.length) return 0;
  let differ = 0;
  let all = 0;
  for (let i = 0; i < a.ink.length; i++) {
    differ += Math.abs(a.ink[i] - b.ink[i]);
    all += Math.max(a.ink[i], b.ink[i]);
  }
  return differ ? Math.min(999, Math.round(1000 * (1 - differ / all))) : 1000;
}

/**
 * Order of two page lists of the same length by their content, so that swapped files are matched
 * the same way when several solutions are equally good.
 * @param {PageSignature[]} a Pages.
 * @param {PageSignature[]} b Pages.
 * @returns {number} Below 0: a first; above 0: b first; 0: no difference.
 */
function compareLists(a, b) {
  const parts = (s) => (s.words ? [1, s.order, ...s.words] : s.ink ? [2, s.columns, ...s.ink] : [3]);
  for (let i = 0; i < a.length; i++) {
    const [p, q] = [parts(a[i]), parts(b[i])];
    if (p.length !== q.length) return p.length - q.length;
    const k = p.findIndex((v, n) => v !== q[n]);
    if (k >= 0) return p[k] - q[k];
  }
  return 0;
}

/**
 * Matches the pages of two files by their signatures.
 * @param {PageSignature[]} a Pages of the left file.
 * @param {PageSignature[]} b Pages of the right file.
 * @param {() => void} [onUnaligned] Called when a part is too long and too different to be aligned:
 *   its pages are paired in order.
 * @returns {{left: number, right: number}[]} Page pairs in order; page number 0: the page is
 *   only in the other file. Swapped files give mirrored pairs.
 */
export function matchPages(a, b, onUnaligned = () => {}) {
  if (a.length > b.length || (a.length === b.length && compareLists(a, b) > 0)) return matchPages(b, a, onUnaligned).map(({ left, right }) => ({ left: right, right: left }));
  // Equal pages at both ends need no table.
  let start = 0;
  while (start < a.length && similarity(a[start], b[start]) === 1000) start++;
  let tail = 0;
  while (tail < a.length - start && similarity(a[a.length - 1 - tail], b[b.length - 1 - tail]) === 1000) tail++;
  const matches = alignPages(a.slice(start, a.length - tail), b.slice(start, b.length - tail), onUnaligned);
  const pairs = [];
  let i = 0;
  let j = 0;
  /**
   * Adds the pages up to a match: one by one as far as they go, then those of one file only.
   * @param {number} endA Index of the next matched page on the left.
   * @param {number} endB Index of the next matched page on the right.
   * @returns {void}
   */
  const fill = (endA, endB) => {
    while (i < endA || j < endB) pairs.push({ left: i < endA ? ++i : 0, right: j < endB ? ++j : 0 });
  };
  fill(start, start);
  for (const [p, q] of matches) {
    fill(start + p, start + q);
    pairs.push({ left: ++i, right: ++j });
  }
  fill(a.length - tail, b.length - tail);
  fill(a.length, b.length);
  return pairs;
}

/**
 * What equal pages have in common, as text.
 * @param {PageSignature} s Signature.
 * @returns {string|null} Key; null for a page that could not be read.
 */
function keyOf(s) {
  if (s.words) return `${s.order}.${s.words.length}`;
  return s.ink ? `ink ${s.columns}.${hashText(s.ink.join())}` : null;
}

/**
 * Aligns lists that are too long for one table: pages that occur once in each list and are equal
 * divide them (the most that are in the same order), the parts between them are aligned each.
 * @param {PageSignature[]} a Left pages.
 * @param {PageSignature[]} b Right pages.
 * @param {() => void} onUnaligned Called for a part without such pages that is still too long.
 * @returns {[number, number][]} Matching positions in order.
 */
function alignParts(a, b, onUnaligned) {
  const once = (list) => {
    const at = new Map();
    list.forEach((s, i) => {
      const key = keyOf(s);
      if (key !== null) at.set(key, at.has(key) ? -1 : i);
    });
    return at;
  };
  const inB = once(b);
  const equal = [];
  for (const [key, i] of once(a)) {
    const j = inB.get(key) ?? -1;
    if (i >= 0 && j >= 0 && similarity(a[i], b[j]) === 1000) equal.push([i, j]);
  }
  equal.sort((p, q) => p[0] - q[0]);
  // Longest increasing run of the positions on the right: ends[k] ends the best one of length k + 1.
  const ends = [];
  const before = new Int32Array(equal.length).fill(-1);
  equal.forEach(([, j], at) => {
    let lo = 0;
    let hi = ends.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (equal[ends[mid]][1] < j) lo = mid + 1;
      else hi = mid;
    }
    if (lo) before[at] = ends[lo - 1];
    ends[lo] = at;
  });
  if (!ends.length) {
    onUnaligned();
    return [];
  }
  const anchors = [];
  for (let at = ends.at(-1); at >= 0; at = before[at]) anchors.push(equal[at]);
  const out = [];
  let [i, j] = [0, 0];
  for (const [p, q] of [...anchors.reverse(), [a.length, b.length]]) {
    const [left, right] = [a.slice(i, p), b.slice(j, q)];
    const part = left.length <= right.length ? alignPages(left, right, onUnaligned) : alignPages(right, left, onUnaligned).map(([x, y]) => [y, x]);
    for (const [x, y] of part) out.push([i + x, j + y]);
    if (p < a.length) out.push([p, q]);
    [i, j] = [p + 1, q + 1];
  }
  return out;
}

/**
 * Aligns two page lists, the left one not longer than the right one.
 * @param {PageSignature[]} a Left pages.
 * @param {PageSignature[]} b Right pages.
 * @param {() => void} onUnaligned Called for a part that is too long and too different.
 * @returns {[number, number][]} Matching positions in order; none for such a part.
 */
function alignPages(a, b, onUnaligned) {
  const n = a.length;
  const m = b.length;
  // Offsets q − p that can be reached: from the first pages to the last ones, with some room.
  const low = -BAND;
  const w = m - n + 2 * BAND + 1;
  if (!n) return [];
  if ((n + 1) * w > MAX_CELLS) return alignParts(a, b, onUnaligned);
  // Best sums of similarities of the page tails; −1: outside the band.
  const best = new Int32Array((n + 1) * w).fill(-1);
  const similar = new Int16Array((n + 1) * w);
  const get = (p, q) => (q - p < low || q - p >= low + w ? -1 : best[p * w + q - p - low]);
  for (let p = n; p >= 0; p--) {
    for (let q = Math.min(m, p + low + w - 1); q >= Math.max(0, p + low); q--) {
      const k = p * w + q - p - low;
      let v = p === n || q === m ? 0 : Math.max(get(p + 1, q), get(p, q + 1));
      if (p < n && q < m) {
        const s = similarity(a[p], b[q]);
        similar[k] = s;
        if (s >= MIN_SIMILAR) v = Math.max(v, s + get(p + 1, q + 1));
      }
      best[k] = v;
    }
  }
  const out = [];
  for (let p = 0, q = 0; p < n && q < m;) {
    const k = p * w + q - p - low;
    // Equal sums (pages that look the same): pair now, the surplus page comes last.
    if (similar[k] >= MIN_SIMILAR && best[k] === similar[k] + get(p + 1, q + 1)) out.push([p++, q++]);
    else if (get(p + 1, q) >= get(p, q + 1)) p++;
    else q++;
  }
  return out;
}
