/**
 * Texts for the results of a comparison, the same on the screen and in the report (SC-007). The
 * library holds no language: every function gets the translator `t(key, values)`.
 */

/** @typedef {(key: string, values?: Record<string, string|number>) => string} Translator */

/** Kinds of structure differences in the order of the lists; pages belong to the documents. */
export const KINDS = ['content', 'tle', 'nop', 'resource', 'document', 'name', 'encoding'];

/**
 * The kind in the list of kinds.
 * @param {object} d Structure difference.
 * @returns {string} Kind.
 */
export const kindOf = (d) => (d.kind === 'page' ? 'document' : d.kind);

/**
 * Counts the structure differences by kind.
 * @param {{differences: object[], more: number}[]} sections Places with differences.
 * @returns {{counts: Record<string, number>, more: number}} Numbers per kind, and those only counted.
 */
export function countKinds(sections) {
  const counts = Object.fromEntries(KINDS.map((k) => [k, 0]));
  let more = 0;
  for (const s of sections) {
    more += s.more;
    for (const d of s.differences) counts[kindOf(d)]++;
  }
  return { counts, more };
}

/**
 * Name of a page pair: the page number, or both when they differ.
 * @param {Translator} t Translator.
 * @param {{left: number, right: number}} pair Pair; 0: no such page.
 * @returns {string} Text.
 */
export function pairName(t, { left, right }) {
  return left && right && left !== right ? t('compare.pagePair', { left, right }) : t('compare.page', { page: left || right });
}

/**
 * Name of a place in the structure.
 * @param {Translator} t Translator.
 * @param {{place: string, pair: {left: number, right: number}|null}} section Place.
 * @returns {string} Text.
 */
export function placeName(t, { place, pair }) {
  if (!pair || place === 'file') return t(`compare.structure.place.${place}`);
  return place === 'page' ? pairName(t, pair) : t(`compare.structure.place.${place}`, { page: pairName(t, pair) });
}

/**
 * Short name of a field.
 * @param {object} d Structure difference.
 * @returns {string} Short name, or the identifier of unknown fields.
 */
export const fieldName = (d) => d.shortName ?? `X'${d.idHex}'`;

/**
 * What a difference is.
 * @param {Translator} t Translator.
 * @param {object} d Structure difference.
 * @returns {string} Sentence.
 */
export const changeName = (t, d) => t(`compare.structure.change.${d.kind === 'encoding' ? 'encoding' : d.change}`);

/**
 * Name of a differing part.
 * @param {Translator} t Translator.
 * @param {import('./field-compare.js').Part} p Part.
 * @returns {string} Text.
 */
export function partName(t, p) {
  return [p.name, p.key && t(`compare.structure.part.${p.key}`, { at: p.at })].filter(Boolean).join(' · ');
}

/**
 * A value of a differing part.
 * @param {Translator} t Translator.
 * @param {import('./field-compare.js').Part} part Part.
 * @param {string|true|null} value Value.
 * @returns {string} Text.
 */
export function valueText(t, part, value) {
  if (value === null) return t('compare.structure.missing');
  if (value === true) return t('compare.structure.present');
  return part.key === 'content' ? t('compare.structure.size', { count: Number(value) }) : value;
}

/**
 * Notes on files that could not be read to their end.
 * @param {Translator} t Translator.
 * @param {string} language Language tag.
 * @param {{left: object, right: object}} files Files (listDocuments).
 * @returns {{name: string, before: string, after: string}[]} One sentence per such file, divided
 *   at the file name, which is text from outside.
 */
export function truncatedNotes(t, language, { left, right }) {
  return [left, right].filter((f, i, all) => typeof f?.truncatedAt === 'number' && all.findIndex((x) => x?.id === f.id && x?.name === f.name) === i)
    .map((f) => {
      const [before, after] = t('compare.truncated', { name: '\ue000', offset: new Intl.NumberFormat(language).format(f.truncatedAt) }).split('\ue000');
      return { name: f.name, before, after };
    });
}

/**
 * The word changes to frame on the pages beside the changed areas of the image: those no such area
 * touches.
 * @param {object} result Result of a pair (CompareRun).
 * @param {('left'|'right')[]} sides Sides whose words are wanted.
 * @returns {{x: number, y: number, w: number, h: number}[][]} Boxes per word change (fractions of the frame).
 */
export function wordMarks(result, sides) {
  const free = (w) => !result.boxes.some((b) => b.x < w.x + w.w && w.x < b.x + b.w && b.y < w.y + w.h && w.y < b.y + b.h);
  return result.words.map((change) => sides.flatMap((s) => change[s]).filter(free));
}

/**
 * A length in millimeters.
 * @param {string} language Language tag.
 * @param {number} units Length in 1/1440 inch.
 * @returns {string} Number with at most two decimals.
 */
export function mmText(language, units) {
  return new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format((units / 1440) * 25.4);
}

/**
 * A page size.
 * @param {string} language Language tag.
 * @param {number[]} size Width and height in 1/1440 inch.
 * @returns {string} E.g. "210 × 297 mm".
 */
export function sizeText(language, [w, h]) {
  return `${mmText(language, w)} × ${mmText(language, h)} mm`;
}
