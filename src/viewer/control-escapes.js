/**
 * Control characters in a one-line text field (NOP editing, feature 002-afp-editor, FR-020;
 * maintainer decision 2026-12-15). A NOP is edited as it is, so its control characters must
 * survive the field: ISIS Papyrus separates the fields of its $ISIS_TAG records with X'00'. They
 * are shown as escapes: X'00' as "\0", other C0 and C1 controls and DEL as "\xNN", a backslash
 * as "\\". All other characters stay as they are.
 */

const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g;

/**
 * Writes the control characters of a text as escapes.
 * @param {string} text Text as it is.
 * @returns {string} Text for the field.
 */
export const escapeControls = (text) => text.replace(/[\\\u0000-\u001f\u007f-\u009f]/g,
  (c) => (c === '\\' ? '\\\\' : c === '\u0000' ? '\\0' : `\\x${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`));

/**
 * The reverse of escapeControls. A backslash that starts no escape stays as it is.
 * @param {string} text Text of the field.
 * @returns {string} Text.
 */
export const unescapeControls = (text) => text.replace(/\\(\\|0|x[0-9A-Fa-f]{2})/g,
  (_, e) => (e === '\\' ? '\\' : e === '0' ? '\u0000' : String.fromCharCode(parseInt(e.slice(1), 16))));

/**
 * Tells whether a text has control characters.
 * @param {string} text Text.
 * @returns {boolean} True if it has one.
 */
export const hasControls = (text) => new RegExp(CONTROLS.source).test(text);

/**
 * A text for the change list: control characters as "·".
 * @param {string} text Text.
 * @returns {string} Label text.
 */
export const printableLabel = (text) => text.replace(CONTROLS, '·');
