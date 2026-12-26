/**
 * Page text search index (FR-060–FR-063, research R10, data-model "SearchIndex"): the text of
 * each page split into normalized words; a vocabulary of all words with the pages containing them.
 *
 * Built for mass output (T230: 880,000 pages, 2 GB): a page is a number (its unit id) with its
 * file and page number in typed arrays, and each word keeps a plain list of unit ids. Neither the
 * page text nor its words are kept: a result's excerpt and the position of the matched word are
 * found by reading the page again (`describeHit`), only for the results shown. The index counts
 * its word entries (`entries`) so the workspace can stop indexing before memory runs out.
 *
 * A query matches a page when every query word is contained in one of its words (see
 * vocabulary.js); the page's distance is that of its worst-matching query word (0: the word
 * itself, 1: a longer word containing it). Results are ordered by distance, then file order and page.
 */

import { tokenize, foldWords, unfoldWord, countParts, locatePart, locateParts } from './normalize.js';
import { Vocabulary } from './vocabulary.js';

const EXCERPT = 40;

export class SearchIndex {
  /** Creates an empty index. */
  constructor() {
    this.clear();
  }

  /** Removes everything. */
  clear() {
    /** @type {Map<string, number[]>} word → unit ids (ascending) */
    this.postings = new Map();
    /**
     * @type {Map<string, number[]>} word → how often it occurs on each unit of its postings (same
     *   order); only for words that occur more than once on some page, else every count is 1
     */
    this.repeats = new Map();
    this.vocabulary = new Vocabulary();
    this.count = 0;
    this.unitFile = new Int32Array(1024);
    this.unitPage = new Int32Array(1024);
    /** @type {string[]} file order number → file id */
    this.fileIds = [];
    this.fileOrder = new Map();
    /** Number of (word, page) entries in all postings. */
    this.entries = 0;
  }

  /**
   * Adds the text of a page (each page once; clear() or removePages() before indexing it again).
   * @param {string} fileId Document file id.
   * @param {number} pageNumber Page number.
   * @param {string} text Page text.
   * @returns {void}
   */
  putPage(fileId, pageNumber, text) {
    const words = new Map();
    for (const word of foldWords(text)) words.set(word, (words.get(word) ?? 0) + 1);
    if (!words.size) return;
    if (!this.fileOrder.has(fileId)) {
      this.fileOrder.set(fileId, this.fileIds.length);
      this.fileIds.push(fileId);
    }
    if (this.count === this.unitFile.length) {
      const grow = (a) => { const n = new Int32Array(a.length * 2); n.set(a); return n; };
      this.unitFile = grow(this.unitFile);
      this.unitPage = grow(this.unitPage);
    }
    const id = this.count++;
    this.unitFile[id] = this.fileOrder.get(fileId);
    this.unitPage[id] = pageNumber;
    for (const [word, n] of words) {
      let list = this.postings.get(word);
      if (!list) {
        list = [];
        this.postings.set(word, list);
        this.vocabulary.add(word);
      }
      let counts = this.repeats.get(word);
      if (!counts && n > 1) {
        counts = new Array(list.length).fill(1);
        this.repeats.set(word, counts);
      }
      list.push(id);
      counts?.push(n);
    }
    this.entries += words.size;
  }

  /**
   * Takes pages out of the index (their text changed). Their word entries stay in the postings and
   * are skipped.
   * @param {string} fileId Document file id.
   * @param {Set<number>} pageNumbers Pages.
   * @returns {void}
   */
  removePages(fileId, pageNumbers) {
    const file = this.fileOrder.get(fileId);
    if (file === undefined || !pageNumbers.size) return;
    for (let id = 0; id < this.count; id++) {
      if (this.unitFile[id] === file && pageNumbers.has(this.unitPage[id])) this.unitPage[id] = 0;
    }
  }

  /**
   * Searches.
   * @param {{text: string, fileId?: string}} query Query; `fileId` keeps one document's pages and
   *   orders them by page.
   * @param {number} [limit] Most results returned.
   * @returns {{fileId: string, pageNumber: number, distance: number, word: string, term: string,
   *   terms: string[], occurrences: number}[]} Matching pages, best first (by page with fileId),
   *   with the page word the first query word matched, that query word, all query words
   *   (normalized) and how often the query words occur on the page (as describeHit marks them).
   */
  search(query, limit = Infinity) {
    return this.find(query).results(limit);
  }

  /**
   * Finds the matching pages without building a result for each (a word can be on hundreds of
   * thousands of pages).
   * @param {{text: string, fileId?: string}} query Query, as for search().
   * @returns {{terms: string[], pages: () => Int32Array, occurrences: () => Uint32Array,
   *   results: (limit?: number) => object[]}} Query words; page numbers and occurrences of all
   *   hits, and the first results, all in the order of search().
   */
  find(query) {
    const terms = [...new Set(tokenize(query.text ?? '').map((t) => t.word))];
    const onlyFile = query.fileId === undefined ? -1 : this.fileOrder.get(query.fileId) ?? -2;
    const none = { terms, pages: () => new Int32Array(0), occurrences: () => new Uint32Array(0), results: () => [] };
    if (!terms.length || !this.count || onlyFile === -2) return none;
    // Per unit: worst distance so far (255 = not matched) and the first word's match.
    let distance = null;
    let firstHit = null;
    /** @type {Map<string, string[]>} page word → the query words in it */
    const termsIn = new Map();
    for (const [i, term] of terms.entries()) {
      const best = new Uint8Array(this.count).fill(255);
      const hit = i === 0 ? new Int32Array(this.count) : null;
      const { matches } = this.vocabulary.lookup(term);
      matches.forEach(({ word, distance: d }, m) => {
        if (termsIn.has(word)) termsIn.get(word).push(term);
        else termsIn.set(word, [term]);
        for (const id of this.postings.get(word) ?? []) {
          if (distance && distance[id] === 255) continue;
          if (d < best[id]) {
            best[id] = d;
            if (hit) hit[id] = m;
          }
        }
      });
      if (distance) for (let id = 0; id < this.count; id++) best[id] = best[id] === 255 ? 255 : Math.max(best[id], distance[id]);
      distance = best;
      if (hit) firstHit = { hit, words: matches.map((x) => x.word) };
    }
    const occurrences = new Uint32Array(this.count);
    for (const [word, parts] of termsIn) {
      const list = this.postings.get(word) ?? [];
      const counts = this.repeats.get(word);
      const inWord = countParts(word, parts);
      for (let j = 0; j < list.length; j++) occurrences[list[j]] += (counts ? counts[j] : 1) * inWord;
    }
    const ids = [];
    for (let id = 0; id < this.count; id++) {
      if (distance[id] === 255 || !this.unitPage[id] || (onlyFile >= 0 && this.unitFile[id] !== onlyFile)) continue;
      ids.push(id);
    }
    if (onlyFile >= 0) ids.sort((a, b) => this.unitPage[a] - this.unitPage[b]);
    else ids.sort((a, b) => distance[a] - distance[b] || this.unitFile[a] - this.unitFile[b] || this.unitPage[a] - this.unitPage[b]);
    return {
      terms,
      pages: () => Int32Array.from(ids, (id) => this.unitPage[id]),
      occurrences: () => Uint32Array.from(ids, (id) => occurrences[id]),
      results: (limit = Infinity) => ids.slice(0, limit).map((id) => ({
        fileId: this.fileIds[this.unitFile[id]], pageNumber: this.unitPage[id], distance: distance[id], word: unfoldWord(firstHit.words[firstHit.hit[id]]), term: terms[0], terms,
        occurrences: occurrences[id],
      })),
    };
  }
}

/**
 * Describes a hit on a page: the excerpt around the matched word and where it lies.
 * @param {string} text Page text (the texts of its glyph runs; a blank between runs that do not
 *   touch).
 * @param {{start: number, end: number, itemIndex: number, sourceField: number}[]} runs Where each
 *   glyph run's text lies in `text`.
 * @param {string|null} word Normalized page word that matched; null: the first with `term` in it.
 * @param {string} [term] Normalized query word: only the part of the page word that it matches is
 *   marked (the whole word without it).
 * @param {string[]} [terms] Normalized query words whose every occurrence on the page is listed in
 *   `marks` (default: `term`).
 * @returns {{excerpt: string, highlight: {start: number, end: number}, match: string,
 *   run: {itemIndex: number, sourceField: number, charStart: number, charEnd: number}|null,
 *   marks: Mark[]}|null}
 *   Hit details, or null when the word is not (any longer) on the page.
 */
export function describeHit(text, runs, word, term, terms = term ? [term] : []) {
  const tokens = tokenize(text);
  const found = tokens.find((t) => (word === null ? t.word.includes(term) : t.word === word)) ?? tokens[0];
  if (!found) return null;
  const part = term && locatePart(text.slice(found.start, found.end), term);
  const token = part ? { start: found.start + part.start, end: found.start + part.end } : found;
  const from = Math.max(0, token.start - EXCERPT);
  const to = Math.min(text.length, token.end + EXCERPT);
  const excerpt = `${from > 0 ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`;
  const shift = from > 0 ? 1 : 0;
  const run = runs.find((r) => token.start >= r.start && token.start < r.end) ?? runs[0] ?? null;
  return {
    excerpt,
    highlight: { start: token.start - from + shift, end: token.end - from + shift },
    match: text.slice(token.start, token.end),
    run: run && { itemIndex: run.itemIndex, sourceField: run.sourceField, charStart: token.start - run.start, charEnd: Math.min(token.end, run.end) - run.start },
    marks: pageMarks(text, runs, tokens, terms),
  };
}

/**
 * @typedef {object} Mark An occurrence as a character range of a glyph run.
 * @property {number} itemIndex Glyph run.
 * @property {number} charStart First character.
 * @property {number} charEnd Character after the last.
 * @property {{itemIndex: number, charStart: number, charEnd: number}[]} [more] The rest of an
 *   occurrence that goes on in the next glyph runs.
 */

/**
 * Every occurrence of the query words on a page, as character ranges of its glyph runs.
 * @param {string} text Page text.
 * @param {{start: number, end: number, itemIndex: number}[]} runs Glyph runs in `text`.
 * @param {{word: string, start: number, end: number}[]} tokens Words of `text`.
 * @param {string[]} terms Normalized query words.
 * @returns {Mark[]} Occurrences in text order.
 */
function pageMarks(text, runs, tokens, terms) {
  const marks = [];
  for (const t of tokens) {
    const parts = terms.filter((term) => t.word.includes(term));
    if (!parts.length) continue;
    for (const p of locateParts(text.slice(t.start, t.end), parts)) {
      const start = t.start + p.start, end = t.start + p.end;
      const [first, ...more] = runs.filter((r) => r.start < end && r.end > start)
        .map((r) => ({ itemIndex: r.itemIndex, charStart: Math.max(start, r.start) - r.start, charEnd: Math.min(end, r.end) - r.start }));
      if (first) marks.push(more.length ? { ...first, more } : first);
    }
  }
  return marks;
}
