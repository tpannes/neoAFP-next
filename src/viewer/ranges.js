/**
 * Number ranges as users type them ("1-3, 7, 10-12", also with "–" or ";"), for choosing
 * documents and pages in the editors.
 */

/**
 * Reads a list of numbers and ranges.
 * @param {string} text E.g. "1-3, 7, 12-". An open end means up to `max`, an open start from 1.
 * @param {number} max Highest number.
 * @returns {number[]|null} The numbers in order without repeats, or null when the text is not a
 *   list of numbers and ranges (or names a number outside 1…max).
 */
export function parseRanges(text, max) {
  const out = new Set();
  // Spaces around a dash belong to the range: "5 - 10" and "5- 10" are 5 to 10 (test report on
  // 3.0.0-beta.18 F-08), "5 -3" is refused.
  const parts = String(text).replace(/\s*([-–])\s*/g, '$1').split(/[,;\s]+/).filter(Boolean);
  if (!parts.length) return null;
  for (const part of parts) {
    const m = /^(\d*)\s*[-–]\s*(\d*)$/.exec(part) ?? /^(\d+)$/.exec(part);
    if (!m) return null;
    const single = m.length === 2;
    const from = single ? Number(m[1]) : m[1] === '' ? 1 : Number(m[1]);
    const to = single ? from : m[2] === '' ? max : Number(m[2]);
    if (!single && m[1] === '' && m[2] === '') return null;
    if (from < 1 || to > max || from > to) return null;
    for (let n = from; n <= to; n++) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * Writes numbers as ranges.
 * @param {number[]} numbers Numbers in order.
 * @returns {string} E.g. "1–3, 7".
 */
export function rangeText(numbers) {
  const out = [];
  for (let i = 0; i < numbers.length; i++) {
    let j = i;
    while (j + 1 < numbers.length && numbers[j + 1] === numbers[j] + 1) j++;
    out.push(j > i ? `${numbers[i]}–${numbers[j]}` : String(numbers[i]));
    i = j;
  }
  return out.join(', ');
}
