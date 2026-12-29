/**
 * How the characters of a glyph run are placed where the font does not say it itself. The canvas and
 * the PDF export use the same rules, so both show the same.
 */

/**
 * Where a turned character's origin goes, in its own (turned) frame, so that at 90° and 270° its
 * em box follows the position along the inline direction and it is centered on the baseline
 * (MO:DCA "Simulating Vertical Metrics": baseline offset = black box start + width − escapement/2; em
 * box centered on the font's ascender and descender), and at 180° it stands on its head.
 * @param {{size: number, charRotation: number, ascender?: number, descender?: number}} font Font
 *   descriptor (em size and metrics in page units).
 * @param {number} e Horizontal escapement of the character (page units).
 * @returns {[number, number]} Offset of the character origin.
 */
export function rotatedOrigin(font, e) {
  const em = font.size;
  const asc = font.ascender ?? em * 0.8;
  const desc = font.descender ?? -em * 0.2;
  const top = (em - (asc - desc)) / 2 + asc; // top of the em box above the baseline
  if (font.charRotation === 270) return [-e / 2, top];
  if (font.charRotation === 90) return [-e / 2, top - em];
  return [-e, 0];
}

/**
 * Lays out text in a substitute font word by word. The library knows no character widths for a
 * missing font and lays characters out with a fixed advance; drawing each character there makes
 * proportional fonts look torn apart. Each word therefore starts where the document puts its first
 * character, with the substitute font's own spacing, and is narrowed only when it would run into the
 * next word (or past the end of the run).
 * @param {string[]} chars Characters.
 * @param {number[]} dx Their positions in the document.
 * @param {number} size Font size in page units.
 * @param {(from: number, to: number) => number} measure Width of the characters [from, to) in the
 *   substitute font.
 * @returns {{from: number, to: number, x: number, scale: number}[]} Words: characters, start, and
 *   horizontal scale.
 */
export function layOutWords(chars, dx, size, measure) {
  const words = [];
  let start = -1;
  chars.forEach((ch, i) => {
    const blank = !ch || ch === ' ';
    if (!blank && start < 0) start = i;
    if (blank && start >= 0) { words.push([start, i]); start = -1; }
  });
  if (start >= 0) words.push([start, chars.length]);
  const end = (dx[chars.length - 1] ?? 0) + size * 0.5;
  return words.map(([from, to], w) => {
    const x = dx[from];
    const room = (w + 1 < words.length ? dx[words[w + 1][0]] - size * 0.25 : end) - x;
    const width = measure(from, to);
    return { from, to, x, scale: width > room && room > 0 ? room / width : 1 };
  });
}
