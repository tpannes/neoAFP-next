/**
 * Character and name rules of XML 1.0 (fifth edition), shared by the XML reader (meta/xmp.js) and
 * the EXI decoder (meta/exi.js): what may stand in a document (2.2 Char) and in names (2.3 Name;
 * Namespaces in XML: NCName, a Name without a colon).
 */

const START = 'A-Z_a-z\\u{C0}-\\u{D6}\\u{D8}-\\u{F6}\\u{F8}-\\u{2FF}\\u{370}-\\u{37D}\\u{37F}-\\u{1FFF}\\u{200C}\\u{200D}\\u{2070}-\\u{218F}'
  + '\\u{2C00}-\\u{2FEF}\\u{3001}-\\u{D7FF}\\u{F900}-\\u{FDCF}\\u{FDF0}-\\u{FFFD}\\u{10000}-\\u{EFFFF}';
const REST = `${START}\\-.0-9\\u{B7}\\u{300}-\\u{36F}\\u{203F}\\u{2040}`;

const NAME = new RegExp(`^[:${START}][:${REST}]*$`, 'u');
const NC_NAME = new RegExp(`^[${START}][${REST}]*$`, 'u');
const NOT_CHAR = /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/u;

/**
 * Tells whether a text is an XML Name.
 * @param {string} s Text.
 * @returns {boolean} True for an XML Name.
 */
export const isName = (s) => NAME.test(s);

/**
 * Tells whether a text is a name without a colon (NCName).
 * @param {string} s Text.
 * @returns {boolean} True for a name without a colon.
 */
export const isNcName = (s) => NC_NAME.test(s);

/**
 * Tells whether a code point may stand in an XML document.
 * @param {number} c Code point.
 * @returns {boolean} True if allowed.
 */
export const isXmlChar = (c) => (c >= 0x20 && c <= 0xd7ff) || c === 9 || c === 10 || c === 13
  || (c >= 0xe000 && c <= 0xfffd) || (c >= 0x10000 && c <= 0x10ffff);

/**
 * Names a code point as in "U+0000".
 * @param {number} c Code point.
 * @returns {string} Name.
 */
export const charName = (c) => `U+${c.toString(16).toUpperCase().padStart(4, '0')}`;

/**
 * Finds the first character that must not stand in an XML document.
 * @param {string} s Text.
 * @returns {{char: string, at: number}|null} Its name ("U+0000") and position, or null.
 */
export function forbiddenChar(s) {
  const m = NOT_CHAR.exec(s);
  return m ? { char: charName(m[0].codePointAt(0)), at: m.index } : null;
}
