/**
 * Automatic column widths for tables of values (TLE browser): from a sample of a column's values
 * (the first rows of the file).
 *
 * - Values of a fixed format (at least 80 % share one shape: digits, letters and other characters
 *   at the same places, e.g. UUIDs, dates, customer numbers, file names; values with spaces at
 *   most FIXED_LENGTH characters, longer ones with spaces are free text such as addresses) get
 *   the width of the longest value, so none is cut off (up to FIXED_MAX).
 * - Free text (names, addresses) gets the width that shows 90 % of the values in full (up to
 *   FREE_MAX), so a few long values do not make the column huge.
 * - The title always fits.
 */

/** Widest column for values of a fixed format. */
export const FIXED_MAX = 560;
/** Widest automatic column for free text. */
export const FREE_MAX = 360;
/** Narrowest automatic column. */
export const MIN_WIDTH = 72;
/** Share of the values that must have the same shape for a fixed format. */
const SAME_SHAPE = 0.8;
/** Longest value with spaces that can be of a fixed format; longer ones with spaces are free text. */
export const FIXED_LENGTH = 48;

/**
 * The shape of a value: every digit becomes "9", every letter "A", other characters stay.
 * @param {string} text Value.
 * @returns {string} Shape, e.g. "AA-999999" for "KD-567388".
 */
export function shapeOf(text) {
  return text.replace(/\p{Nd}/gu, '9').replace(/\p{L}/gu, 'A');
}

/**
 * Whether the values have a fixed format: enough of them, most of one shape.
 * @param {string[]} values Non-empty values.
 * @returns {boolean} True for a fixed format.
 */
export function isFixedFormat(values) {
  if (values.length < 3) return false;
  const counts = new Map();
  for (const v of values) {
    const s = shapeOf(v);
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  const [shape, n] = [...counts].reduce((a, b) => (b[1] > a[1] ? b : a));
  return n / values.length >= SAME_SHAPE && (shape.length <= FIXED_LENGTH || !/\s/.test(shape));
}

/**
 * The automatic width of a column.
 * @param {(string|number|null|undefined)[]} sample Values of the first rows (empty ones are ignored).
 * @param {number} titleWidth Width the title needs (text and its padding).
 * @param {(texts: string[]) => number[]} measure Text widths in CSS pixels.
 * @param {number} padding Space of a cell besides its text.
 * @returns {number} Width in CSS pixels.
 */
export function autoColumnWidth(sample, titleWidth, measure, padding) {
  const values = sample.filter((v) => v !== null && v !== undefined && v !== '').map(String);
  if (!values.length) return Math.ceil(Math.min(FREE_MAX, Math.max(MIN_WIDTH, titleWidth)));
  const widths = measure(values).sort((a, b) => a - b);
  let content;
  if (isFixedFormat(values)) {
    content = Math.min(FIXED_MAX, widths[widths.length - 1] + padding);
  } else {
    content = Math.min(FREE_MAX, widths[Math.floor(0.9 * (widths.length - 1))] + padding);
  }
  return Math.ceil(Math.max(MIN_WIDTH, titleWidth, content));
}
