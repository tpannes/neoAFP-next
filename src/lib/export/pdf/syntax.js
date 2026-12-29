/**
 * Syntax of PDF objects (ISO 32000-1, 7.3): numbers, names, and the colors of render items.
 */

/**
 * Writes a number (7.3.3): no exponent, no superfluous digits.
 * @param {number} value Number; what is not finite becomes 0.
 * @param {number} [decimals] Decimals at most.
 * @returns {string} E.g. "12.5".
 */
export function num(value, decimals = 2) {
  if (!Number.isFinite(value)) return '0';
  const text = Math.max(-1e9, Math.min(1e9, value)).toFixed(decimals);
  const short = text.includes('.') ? text.replace(/\.?0+$/, '') : text;
  return short === '-0' ? '0' : short;
}

/**
 * Writes several numbers.
 * @param {number[]} values Numbers.
 * @param {number} [decimals] Decimals at most.
 * @returns {string} Numbers separated by blanks.
 */
export function nums(values, decimals = 2) {
  return values.map((v) => num(v, decimals)).join(' ');
}

/**
 * Makes a font name (9.6.4): the tag of a font with only some of its glyphs, and the letters,
 * digits and hyphens of the source font's name.
 * @param {number} number Object number of the font, which gives the tag.
 * @param {string} name Name of the source font.
 * @returns {string} E.g. "AAAABC+Arial-Bold".
 */
export function subsetName(number, name) {
  let tag = '';
  for (let i = 0, n = number; i < 6; i++, n = Math.floor(n / 26)) tag = String.fromCharCode(65 + (n % 26)) + tag;
  return `${tag}+${String(name ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 60) || 'Font'}`;
}

/**
 * Reads the color of a render item.
 * @param {string|null|undefined} color "#rrggbb"; anything else counts as black.
 * @returns {[number, number, number]} Components 0–1.
 */
export function rgbOf(color) {
  if (!/^#[0-9a-f]{6}$/i.test(color ?? '')) return [0, 0, 0];
  return [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16) / 255);
}

/**
 * Writes the operator that sets a color (8.6.8): gray tones in DeviceGray, so that black text is
 * printed with black only, others in DeviceRGB.
 * @param {string} color "#rrggbb".
 * @param {boolean} [stroke] For lines instead of areas.
 * @returns {string} E.g. "1 0 0 rg".
 */
export function colorOperator(color, stroke = false) {
  const rgb = rgbOf(color);
  if (rgb[0] === rgb[1] && rgb[1] === rgb[2]) return `${num(rgb[0], 4)} ${stroke ? 'G' : 'g'}`;
  return `${nums(rgb, 4)} ${stroke ? 'RG' : 'rg'}`;
}

/**
 * Writes a text for the reader (7.9.2.2): UTF-16 with byte order mark, as hexadecimal digits.
 * @param {string} text Text.
 * @returns {string} E.g. "<FEFF0041>".
 */
export function textString(text) {
  let out = '<FEFF';
  for (let i = 0; i < text.length; i++) out += text.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0');
  return `${out}>`;
}

/**
 * Turns text into bytes (UTF-8; all PDF syntax written here is ASCII, one byte per character).
 * @param {string} text Text.
 * @returns {Uint8Array} Bytes.
 */
export function ascii(text) {
  return new TextEncoder().encode(text);
}
