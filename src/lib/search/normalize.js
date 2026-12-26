/**
 * Search normalization and tokenization (FR-061, research R10): text is compared after Unicode
 * NFKD decomposition with diacritics removed, in lower case, with ß as "ss" and a final ς as σ.
 * Words are runs of letters and digits with the combining marks on them, so "ü" is the same letter
 * whether it is one character or a "u" with a combining diaeresis. Text without blanks between
 * words (Chinese, Japanese) gives one word per run; a query finds any part of it. Kana keep their
 * voicing marks (が is not か) and Hangul its syllables. Every token keeps its position in the
 * original text for excerpts and highlighting.
 *
 * One character can normalize to several (ß, the ligature ﬁ). Occurrences are therefore counted
 * by the characters of the original text: "s" occurs once in "ß". The search index knows only the
 * normalized word, so `foldWord` adds to such a word which of its characters belong together.
 */

const WORD = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;
const ASCII = /^[\x00-\x7f]*$/;
/** Scripts whose marks and syllables are letters of their own (kana, Hangul), and Han with them. */
const CJK = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/u;
/** A character with its combining marks (halfwidth voicing marks included), or a Hangul syllable
 * written as single letters. */
const CLUSTER = /[\u1100-\u115f][\u1160-\u11a7][\u11a8-\u11ff]?|[^][\p{M}\uff9e\uff9f]*/gu;
/** Ends the normalized word in a folded word; what follows lists characters (private use area). */
const FOLD = '\0';
const FOLD_BASE = 0xe000;
const MAX_FOLD = 0x18ff;

/**
 * Normalizes a word for comparison.
 * @param {string} text Text.
 * @returns {string} Normalized text.
 */
export function normalizeWord(text) {
  if (ASCII.test(text)) return text.toLowerCase();
  if (!CJK.test(text)) return normalizeLetters(text);
  let out = '';
  for (const [cluster] of text.matchAll(CLUSTER)) out += normalizeCluster(cluster);
  return out;
}

/**
 * Normalizes letters whose marks do not count.
 * @param {string} text Text without CJK characters.
 * @returns {string} Normalized text.
 */
function normalizeLetters(text) {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/g, 'ss').replace(/ς/g, 'σ');
}

/**
 * Normalizes one character with its marks.
 * @param {string} cluster Character and marks.
 * @returns {string} Normalized text.
 */
function normalizeCluster(cluster) {
  return CJK.test(cluster) ? cluster.normalize('NFKC').toLowerCase() : normalizeLetters(cluster);
}

/**
 * Splits text into normalized tokens.
 * @param {string} text Text.
 * @returns {{word: string, start: number, end: number}[]} Tokens with start and end offsets
 *   (UTF-16 code units) in the original text.
 */
export function tokenize(text) {
  const out = [];
  for (const m of text.matchAll(WORD)) {
    const word = normalizeWord(m[0]);
    if (word) out.push({ word, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/**
 * Where the characters of a normalized word come from.
 * @param {string} text Original text.
 * @returns {{word: string, starts: number[], ends: number[]}} Normalized word and, for each of its
 *   UTF-16 code units, the range of the original character.
 */
function mapWord(text) {
  let word = '';
  const starts = [];
  const ends = [];
  for (const m of text.matchAll(CLUSTER)) {
    const n = normalizeCluster(m[0]);
    for (let i = 0; i < n.length; i++) { starts.push(m.index); ends.push(m.index + m[0].length); }
    word += n;
  }
  return { word, starts, ends };
}

/**
 * The words of a text as the search index keeps them: the normalized word, and for a word in which
 * one original character became several, which of them belong to the one before.
 * @param {string} text Text.
 * @returns {string[]} Folded words (see unfoldWord, countParts).
 */
export function foldWords(text) {
  const out = [];
  for (const [original] of text.matchAll(WORD)) {
    const word = normalizeWord(original);
    if (!word) continue;
    // Only a word that grew can hold such a character (marks make the original longer, so it is
    // looked at whenever it is not plain ASCII).
    out.push(ASCII.test(original) ? word : word + foldSuffix(original));
  }
  return out;
}

/**
 * The characters of a normalized word that belong to the original character before them.
 * @param {string} original Original word.
 * @returns {string} Suffix for the folded word, '' when there are none.
 */
function foldSuffix(original) {
  const { starts } = mapWord(original);
  let out = '';
  for (let i = 1; i < starts.length && i <= MAX_FOLD; i++) if (starts[i] === starts[i - 1]) out += String.fromCharCode(FOLD_BASE + i);
  return out && FOLD + out;
}

/**
 * The normalized word of a folded word.
 * @param {string} folded Folded word.
 * @returns {string} Normalized word.
 */
export function unfoldWord(folded) {
  const at = folded.indexOf(FOLD);
  return at < 0 ? folded : folded.slice(0, at);
}

/**
 * Counts how often normalized parts occur in a folded word, as locateParts finds them.
 * @param {string} folded Folded word (foldWords).
 * @param {string[]} parts Normalized parts.
 * @returns {number} Occurrences.
 */
export function countParts(folded, parts) {
  const word = unfoldWord(folded);
  if (word.length === folded.length && parts.length === 1) return ranges(word, parts, null, null).length;
  const starts = Array.from({ length: word.length }, (_, i) => i);
  for (let i = word.length + 1; i < folded.length; i++) {
    const at = folded.charCodeAt(i) - FOLD_BASE;
    starts[at] = starts[at - 1];
  }
  return ranges(word, parts, starts, starts).length;
}

/**
 * Finds a normalized part in a piece of original text (a word), for marking only the part of a
 * word that matched: "strasse" in "Straße", "kunstler" in "Künstlerin".
 * @param {string} text Original text.
 * @param {string} part Normalized part.
 * @returns {{start: number, end: number}|null} Offsets (UTF-16 code units) in `text`, or null.
 */
export function locatePart(text, part) {
  return locateParts(text, [part])[0] ?? null;
}

/**
 * Finds every occurrence of normalized parts in a piece of original text (see locatePart).
 * @param {string} text Original text.
 * @param {string[]} parts Normalized parts.
 * @returns {{start: number, end: number}[]} Offsets (UTF-16 code units) in `text`, in order; each
 *   place once.
 */
export function locateParts(text, parts) {
  const { word, starts, ends } = mapWord(text);
  return ranges(word, parts, starts, ends);
}

/**
 * The places of parts in a word. Occurrences of one part do not overlap; a place that several
 * parts give ("s" and "ss" in "ß") counts once.
 * @param {string} word Normalized word.
 * @param {string[]} parts Normalized parts.
 * @param {number[]|null} starts Start of the original character per code unit; null: its own place.
 * @param {number[]|null} ends End of the original character per code unit.
 * @returns {{start: number, end: number}[]} Places in order.
 */
function ranges(word, parts, starts, ends) {
  const out = [];
  for (const part of parts) {
    let last = -1;
    for (let at = part ? word.indexOf(part) : -1; at >= 0; at = word.indexOf(part, at + part.length)) {
      const to = at + part.length - 1;
      const start = starts ? starts[at] : at;
      // Begins in the character the one before ended in: the same place.
      if (last >= 0 && start === (starts ? starts[last] : last)) continue;
      last = to;
      out.push({ start, end: ends ? ends[to] : to });
    }
  }
  if (parts.length < 2) return out;
  out.sort((a, b) => a.start - b.start || a.end - b.end);
  return out.filter((r, i) => !i || r.start !== out[i - 1].start || r.end !== out[i - 1].end);
}
