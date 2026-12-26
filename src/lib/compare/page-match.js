/**
 * Page matching (AFP compare, FR-010): decides which page of the left file belongs to which page
 * of the right one, so that a page added to or removed from one file does not make all later
 * pages differ. Taken over from neoPCL (same author and license) with bounded memory.
 *
 * Every page gets a signature: its words, or for a page without text (a scanned page) the ink in
 * a coarse grid; pages whose words cannot tell them apart (only a letterhead that is the same
 * everywhere) get both. The page lists are aligned in order (pages never cross) so that the sum of the
 * similarities is largest. Pages of a form letter are all much alike; so pages that are unique and
 * equal in both files, or that have words in common which no other page has, count more. Pages
 * without a counterpart between two matches are paired one by one
 * as far as they go (a page whose text changed completely); the rest is in one file only. Lists too
 * long for one table, or whose pages shifted far, are first divided at such pages.
 */

/** Similarity from which two pages can be the same page, in thousandths. */
const MIN_SIMILAR = 400;
/** What pages with the same words have in common at least, whatever they look like. */
const SAME_WORDS = 900;
/** Extra room beside the diagonal of the alignment: pages may shift by this much and back. */
const BAND = 64;
/** Table cells at most (six bytes each). */
const MAX_CELLS = 4e6;
/** Up to this many cells every shift is looked at, not only those in the band. */
const FULL_CELLS = 4e4;
/** Pages with the same content looked at as anchors: at most this many combinations. */
const MAX_ALIKE = 1000;
/** Words looked at for pages that have words of their own in common. */
const MAX_WORDS = 1e5;
/** What pages count more for each word of their own that they have in common, and at most. */
const OWN_WORD = 1000;
const MAX_OWN = 10000;
/** Page sizes closer than this (page units) are equal: rounding errors of the conversion only. */
export const SAME_SIZE = 0.01;
/** Block size of the ink grid in pixels. */
const INK_BLOCK = 4;
/** Resolution for drawing pages without text for their signature. */
export const INK_DPI = 10;

/**
 * @typedef {{words?: Uint32Array, order?: number, ink?: Uint8Array, columns?: number, size?: number[]}} PageSignature
 *   The sorted hashes of the words of a page and a hash of the words in their order, or the mean ink per block (0–255), row by row,
 *   or both; `size`: width and height of the page in page units.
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
 * Finds the pages whose words do not tell which page of the other file is theirs: among pages that
 * follow each other the same words come up again, and no page with words of its own stands between
 * them (GPT 4.0.0-beta.9, 10).
 * @param {PageSignature[]} a Pages of the left file.
 * @param {PageSignature[]} b Pages of the right file.
 * @returns {{left: number[], right: number[]}} Positions of the pages with such words, if both files
 *   have them.
 */
export function alikePages(a, b) {
  const [keysA, keysB] = [a, b].map((list) => list.map(keyOf));
  const alike = new Set();
  for (const keys of [keysA, keysB]) {
    const times = new Map();
    for (const k of keys) times.set(k, (times.get(k) ?? 0) + 1);
    let run = new Set();
    for (const k of keys) {
      if (k === null || times.get(k) === 1) run = new Set();
      else if (run.has(k)) for (const other of run) alike.add(other);
      else run.add(k);
    }
  }
  const [inA, inB] = [new Set(keysA), new Set(keysB)];
  const positions = (list, keys) => keys.flatMap((k, i) => (list[i].words && alike.has(k) && inA.has(k) && inB.has(k) ? [i] : []));
  return { left: positions(a, keysA), right: positions(b, keysB) };
}

/**
 * How similar the content of two pages is.
 * @param {PageSignature} a Left page.
 * @param {PageSignature} b Right page.
 * @returns {number} 0 (nothing in common) to 1000 (same words in the same order, or same ink).
 */
function contentSimilarity(a, b) {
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
    if (a.order !== b.order || 2 * common !== all) return Math.min(999, Math.round((2000 * common) / all));
    // The same words: with another look (a drawing, a picture) not quite the same page.
    return a.ink && b.ink ? SAME_WORDS + Math.floor((inkSimilarity(a, b) * (1000 - SAME_WORDS)) / 1000) : 1000;
  }
  return inkSimilarity(a, b);
}

/**
 * How similar two pages look.
 * @param {PageSignature} a Left page.
 * @param {PageSignature} b Right page.
 * @returns {number} 0 (nothing in common, or not comparable) to 1000 (same ink).
 */
function inkSimilarity(a, b) {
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
 * How similar two pages are. The same content on another paper size is not quite the same page.
 * @param {PageSignature} a Left page.
 * @param {PageSignature} b Right page.
 * @returns {number} 0 (nothing in common) to 1000 (same content and size).
 */
export function similarity(a, b) {
  const s = contentSimilarity(a, b);
  return s === 1000 && a.size && b.size && a.size.some((v, i) => Math.abs(v - b.size[i]) > SAME_SIZE) ? 999 : s;
}

/**
 * Order of two page lists of the same length by their content, so that swapped files are matched
 * the same way when several solutions are equally good.
 * @param {PageSignature[]} a Pages.
 * @param {PageSignature[]} b Pages.
 * @returns {number} Below 0: a first; above 0: b first; 0: no difference.
 */
function compareLists(a, b) {
  const parts = (s) => [...(s.words ? [1, s.order, ...s.words] : s.ink ? [2] : [3]), ...(s.ink ? [s.columns, ...s.ink] : []), ...(s.size ?? [])];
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
 * @param {() => void} [onUnaligned] Called when a part is too long and too different to be aligned
 *   for sure: its pages may be paired in order only.
 * @returns {{left: number, right: number}[]} Page pairs in order; page number 0: the page is
 *   only in the other file. Swapped files give mirrored pairs.
 */
export function matchPages(a, b, onUnaligned = () => {}) {
  if (a.length > b.length || (a.length === b.length && compareLists(a, b) > 0)) return matchPages(b, a, onUnaligned).map(({ left, right }) => ({ left: right, right: left }));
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
  for (const [p, q] of alignPages(a, b, onUnaligned)) {
    fill(p, q);
    pairs.push({ left: ++i, right: ++j });
  }
  fill(a.length, b.length);
  return pairs;
}

/**
 * What pages with the same content have in common, as text.
 * @param {PageSignature} s Signature.
 * @returns {string|null} Key; null for a page that could not be read.
 */
function keyOf(s) {
  const ink = s.ink ? `ink ${s.columns}.${hashText(s.ink.join())}` : null;
  return s.words ? `${s.order}.${s.words.length}${ink ?? ''}` : ink;
}

/**
 * Pages that occur once in each list and are equal: the most that are in the same order.
 * @param {PageSignature[]} a Left pages.
 * @param {PageSignature[]} b Right pages.
 * @returns {[number, number][]} Positions in order. Only if no such pages have the same size too,
 *   those of another size (a file printed on other paper).
 */
function findAnchors(a, b) {
  const byContent = (list) => {
    const at = new Map();
    list.forEach((s, i) => {
      const key = keyOf(s);
      if (key === null) return;
      if (!at.has(key)) at.set(key, []);
      at.get(key).push(i);
    });
    return at;
  };
  const inB = byContent(b);
  const alike = [...byContent(a)].map(([key, left]) => [left, inB.get(key) ?? []]).filter(([p, q]) => q.length && p.length * q.length <= MAX_ALIKE);
  for (const compare of [similarity, contentSimilarity]) {
    const equal = [];
    for (const [left, right] of alike) {
      for (const i of left) {
        const found = right.filter((j) => compare(a[i], b[j]) === 1000);
        if (found.length === 1 && left.filter((k) => compare(a[k], b[found[0]]) === 1000).length === 1) equal.push([i, found[0]]);
      }
    }
    if (equal.length) return increasing(equal.sort((p, q) => p[0] - q[0]));
  }
  return [];
}

/**
 * Pages that belong together by words that no other page of their file has (a customer number, an
 * amount), though each page changed a little: the most that are in the same order.
 * @param {PageSignature[]} a Left pages.
 * @param {PageSignature[]} b Right pages.
 * @returns {[number, number, number][]} Positions in order, and what the pair counts more.
 */
function findRareAnchors(a, b) {
  const all = [a, b].reduce((n, list) => n + list.reduce((k, s) => k + (s.words?.length ?? 0), 0), 0);
  // Of long lists some words are enough, the same ones on both sides.
  const nth = Math.ceil(all / MAX_WORDS);
  const pageOf = (list) => {
    const at = new Map();
    list.forEach((s, i) => {
      let last = -1;
      for (const w of s.words ?? []) {
        if (w === last || w % nth) continue;
        last = w;
        at.set(w, at.has(w) ? -1 : i);
      }
    });
    return at;
  };
  const inB = pageOf(b);
  const common = new Map();
  for (const [w, i] of pageOf(a)) {
    const j = inB.get(w) ?? -1;
    if (i < 0 || j < 0) continue;
    const key = i * b.length + j;
    common.set(key, (common.get(key) ?? 0) + 1);
  }
  // Every page with the one it has the most of these words in common with, if that is mutual.
  const [bestA, bestB] = [new Map(), new Map()];
  for (const [key, n] of common) {
    const [i, j] = [Math.floor(key / b.length), key % b.length];
    for (const [best, from, to] of [[bestA, i, j], [bestB, j, i]]) {
      const known = best.get(from);
      if (!known || n > known.n) best.set(from, { n, to, tie: false });
      else if (n === known.n) known.tie = true;
    }
  }
  const pairs = [];
  for (const [i, { to: j, tie, n }] of bestA) {
    const back = bestB.get(j);
    if (!tie && !back.tie && back.to === i && similarity(a[i], b[j]) >= MIN_SIMILAR) pairs.push([i, j, Math.min(MAX_OWN, n * OWN_WORD)]);
  }
  return increasing(pairs.sort((p, q) => p[0] - q[0]));
}

/**
 * Adds the pairs that fit between the equal pages.
 * @param {[number, number][]} anchors Positions of equal pages, in order.
 * @param {[number, number, number][]} rare Positions of pages with words of their own in common, in
 *   order, and what they count more.
 * @returns {[number, number, number][]} All in order, and what they count more.
 */
function joinAnchors(anchors, rare) {
  const out = [];
  let k = 0;
  for (const pair of rare) {
    for (; k < anchors.length && anchors[k][0] < pair[0]; k++) out.push([...anchors[k], MAX_OWN]);
    const next = anchors[k];
    if ((!k || anchors[k - 1][1] < pair[1]) && (!next || (next[0] > pair[0] && next[1] > pair[1]))) out.push(pair);
  }
  return [...out, ...anchors.slice(k).map((pair) => [...pair, MAX_OWN])];
}

/**
 * The longest run of pairs whose right positions increase.
 * @param {[number, number][]} equal Pairs, by the left position.
 * @returns {[number, number][]} Pairs in order.
 */
function increasing(equal) {
  // ends[k] ends the best run of length k + 1.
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
  const out = [];
  for (let at = ends.at(-1); at >= 0; at = before[at]) out.push(equal[at]);
  return out.reverse();
}

/**
 * Aligns the parts between anchors, each on its own.
 * @param {PageSignature[]} a Left pages.
 * @param {PageSignature[]} b Right pages.
 * @param {[number, number][]} anchors Matching positions that divide the lists.
 * @param {() => void} onUnaligned Called for a part that cannot be aligned for sure.
 * @returns {[number, number][]} Matching positions in order.
 */
function alignParts(a, b, anchors, onUnaligned) {
  const out = [];
  let [i, j] = [0, 0];
  for (const [p, q] of [...anchors, [a.length, b.length]]) {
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
 * @param {() => void} onUnaligned Called for a part that cannot be aligned for sure: too long, or
 *   too different while pages may have shifted further than was looked at.
 * @returns {[number, number][]} Matching positions in order.
 */
function alignPages(a, b, onUnaligned) {
  // Equal pages at both ends need no table.
  let start = 0;
  while (start < a.length && similarity(a[start], b[start]) === 1000) start++;
  let tail = 0;
  while (tail < a.length - start && similarity(a[a.length - 1 - tail], b[b.length - 1 - tail]) === 1000) tail++;
  const [endA, endB] = [a.length - tail, b.length - tail];
  return [
    ...Array.from({ length: start }, (_, i) => [i, i]),
    ...alignMiddle(a.slice(start, endA), b.slice(start, endB), onUnaligned).map(([p, q]) => [start + p, start + q]),
    ...Array.from({ length: tail }, (_, i) => [endA + i, endB + i]),
  ];
}

/**
 * Aligns what is left between the equal pages at both ends, see alignPages.
 * @param {PageSignature[]} a Left pages.
 * @param {PageSignature[]} b Right pages.
 * @param {() => void} onUnaligned Called for a part that cannot be aligned for sure.
 * @returns {[number, number][]} Matching positions in order; none for a part that is too long.
 */
function alignMiddle(a, b, onUnaligned) {
  const n = a.length;
  const m = b.length;
  if (!n) return [];
  // Offsets q − p that can be reached: all, or from the first pages to the last ones with some room.
  const full = (n + 1) * (n + m + 1) <= FULL_CELLS;
  const low = full ? -n : -BAND;
  const w = full ? n + m + 1 : m - n + 2 * BAND + 1;
  const tooLong = (n + 1) * w > MAX_CELLS;
  const anchors = findAnchors(a, b);
  const sure = joinAnchors(anchors, findRareAnchors(a, b));
  const outside = ([p, q]) => q - p < low || q - p >= low + w;
  if (tooLong || anchors.some(outside) || sure.filter(outside).length > n / 2) {
    if (sure.length) return alignParts(a, b, sure, onUnaligned);
    onUnaligned();
    return [];
  }
  // Best sums of similarities of the page tails; −1: outside the band.
  const best = new Int32Array((n + 1) * w).fill(-1);
  const similar = new Int16Array((n + 1) * w);
  /** What a pair counts: its similarity, and more for one that is sure. */
  const partner = new Int32Array(n).fill(-1);
  const more = new Int16Array(n);
  for (const [p, q, extra] of sure) [partner[p], more[p]] = [q, extra];
  const value = (p, q) => {
    const s = similarity(a[p], b[q]);
    return s >= MIN_SIMILAR && partner[p] === q ? s + more[p] : s;
  };
  const get = (p, q) => (q - p < low || q - p >= low + w ? -1 : best[p * w + q - p - low]);
  for (let p = n; p >= 0; p--) {
    for (let q = Math.min(m, p + low + w - 1); q >= Math.max(0, p + low); q--) {
      const k = p * w + q - p - low;
      let v = p === n || q === m ? 0 : Math.max(get(p + 1, q), get(p, q + 1));
      if (p < n && q < m) {
        const s = value(p, q);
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
  // Similar pages (form letters) match in the band too, though their own ones shifted beyond it:
  // the better of both.
  if (sure.some(outside)) {
    let unsure = false;
    const parts = alignParts(a, b, sure, () => { unsure = true; });
    const sum = (pairs) => pairs.reduce((v, [p, q]) => v + value(p, q), 0);
    if (sum(parts) > sum(out)) {
      if (unsure) onUnaligned();
      return parts;
    }
  }
  // A shift beyond the band leaves more than its width without a match on both sides.
  if (!full && n - out.length > BAND) {
    if (anchors.length) return alignParts(a, b, sure, onUnaligned);
    onUnaligned();
  }
  return out;
}
